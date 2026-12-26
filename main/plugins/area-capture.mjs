import { app, BrowserWindow, desktopCapturer, screen } from "electron";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { cropRect, patchComposer, shiftChord } from "./area-utils.mjs";

function isChat(win) {
  return win && !win.isDestroyed() && /^oc:\/\/renderer\/(?:index\.html)?(?:[?#]|$)/.test(win.webContents.getURL());
}

// A renderer can acknowledge a physical shortcut, never initiate a capture.
function hasComposer(contents, id) {
  return new Promise(resolve => {
    const channel = "mod:area-ready:" + id;
    const ipc = contents.ipc;
    const finish = ready => {
      clearTimeout(timer);
      ipc.removeListener(channel, receive);
      resolve(ready);
    };
    const receive = event => finish(event.senderFrame === contents.mainFrame);
    const timer = setTimeout(() => finish(false), 1500);
    ipc.once(channel, receive);
    contents.send("mod:area", id);
  });
}

async function selectArea(target, modRoot, signal) {
  const displays = screen.getAllDisplays();
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: {
      width: Math.max(...displays.map(d => Math.ceil(d.size.width * d.scaleFactor))),
      height: Math.max(...displays.map(d => Math.ceil(d.size.height * d.scaleFactor)))
    }
  });
  if (signal.aborted || !isChat(target)) return;
  const windows = [];
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  const cancel = () => finish(null);
  const timeout = setTimeout(cancel, 90000);
  signal.addEventListener("abort", cancel);
  target.once("closed", cancel);
  screen.once("display-removed", cancel);
  try {
    const mouse = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    let active;
    const loads = [];
    for (const display of displays) {
      const source = sources.find(s => s.display_id === String(display.id)) ??
        (displays.length === 1 ? sources[0] : null);
      const image = source?.thumbnail;
      if (!image || image.isEmpty()) continue;
      const overlay = new BrowserWindow({
        ...display.bounds, frame: false, show: false, skipTaskbar: true,
        // On Windows a fixed-size window can stay clamped to the work area even in fullscreen.
        fullscreen: process.platform === "win32", resizable: process.platform === "win32",
        movable: false, hasShadow: false, enableLargerThanScreen: true,
        webPreferences: {
          partition: "mtm-area", sandbox: true, contextIsolation: true, nodeIntegration: false,
          preload: path.join(modRoot, "preload", "area.cjs")
        }
      });
      windows.push(overlay);
      if (display.id === mouse.id) active = overlay;
      overlay.setAlwaysOnTop(true, "screen-saver");
      overlay.once("closed", cancel);
      const wc = overlay.webContents;
      wc.once("render-process-gone", cancel);
      wc.ipc.once("area:done", (_, coords) => {
        const rect = cropRect(coords, image.getSize());
        finish(rect ? image.crop(rect).toPNG() : null);
      });
      // Wait for the screenshot to decode before covering the desktop.
      loads.push(overlay.loadFile(path.join(modRoot, "preload", "area.html")).then(async () => {
        if (overlay.isDestroyed() || signal.aborted) return;
        const ready = new Promise(resolve => wc.ipc.once("area:ready", resolve));
        wc.send("area:show", image.toDataURL());
        await ready;
      }));
    }
    if (!windows.length) throw new Error("No display available for screenshot");
    if (!await Promise.race([Promise.all(loads), result])) return;
    if (signal.aborted || windows.some(w => w.isDestroyed()) || !isChat(target)) return;
    for (const w of windows) w.showInactive();
    (active ?? windows[0]).focus();
    return await result;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
    screen.removeListener("display-removed", cancel);
    target.removeListener("closed", cancel);
    for (const w of windows) if (!w.isDestroyed()) w.destroy();
  }
}

function listenForShifts(asarPath, chord, signal) {
  if (process.platform === "win32") {
    try {
      const require = createRequire(import.meta.url);
      const koffi = require(path.join(asarPath + ".unpacked", "node_modules/@koromix/koffi-win32-x64"));
      const key = koffi.load("user32.dll").func("short __stdcall GetAsyncKeyState(int)");
      // VK_LSHIFT / VK_RSHIFT only. No keyboard hook or text collection.
      const timer = setInterval(() => chord(key(0xa0) < 0, key(0xa1) < 0), 30);
      timer.unref();
      signal.addEventListener("abort", () => clearInterval(timer), { once: true });
      return;
    } catch (error) {
      console.warn("[area-capture] Falling back to focused window", error);
    }
  }
  const cleanups = new Set();
  const attach = (_, win) => {
    const keys = new Set();
    const contents = win.webContents;
    const reset = () => { keys.clear(); chord(false, false); };
    const onInput = (_, input) => {
      if (!isChat(win) || !["ShiftLeft", "ShiftRight"].includes(input.code) || input.isAutoRepeat) return;
      if (input.type === "keyDown") keys.add(input.code);
      else keys.delete(input.code);
      chord(keys.has("ShiftLeft"), keys.has("ShiftRight"));
    };
    const detach = () => {
      cleanups.delete(detach);
      win.removeListener("closed", detach);
      win.removeListener("blur", reset);
      contents.removeListener("before-input-event", onInput);
    };
    cleanups.add(detach);
    win.on("blur", reset);
    contents.on("before-input-event", onInput);
    win.once("closed", detach);
  };
  app.on("browser-window-created", attach);
  signal.addEventListener("abort", () => {
    app.removeListener("browser-window-created", attach);
    for (const detach of cleanups) detach();
  }, { once: true });
  for (const win of BrowserWindow.getAllWindows()) attach(null, win);
}

export function createAreaCapturePlugin() {
  return {
    id: "area-capture", name: "Area screenshot",
    setup({ protocol, asarPath, modRoot, config }) {
      protocol.addChunkPatch({ id: "area-composer", match: /^\/assets\/index-[^/]+\.js$/, transform: patchComposer });
      let lastChat;
      let busy = false;
      app.on("browser-window-focus", (_, win) => { if (isChat(win)) lastChat = win; });
      const capture = async (signal) => {
        const focused = BrowserWindow.getFocusedWindow();
        const target = isChat(focused) ? focused : isChat(lastChat) ? lastChat : BrowserWindow.getAllWindows().find(isChat);
        if (!target || busy) return;
        busy = true;
        try {
          const id = randomUUID();
          if (!await hasComposer(target.webContents, id) || signal.aborted) return;
          const png = await selectArea(target, modRoot, signal);
          if (signal.aborted || !png || !isChat(target)) return;
          if (target.isMinimized()) target.restore();
          target.show();
          target.focus();
          target.webContents.send("mod:area", id, png);
        } catch (error) {
          console.error("[area-capture]", error);
        } finally {
          busy = false;
        }
      };
      app.whenReady().then(() => {
        let controller;
        const sync = ({ behavior }) => {
          const enabled = behavior?.areaCapture !== false;
          if (enabled === Boolean(controller)) return;
          if (!enabled) {
            controller.abort();
            controller = undefined;
            return;
          }
          controller = new AbortController();
          const { signal } = controller;
          listenForShifts(asarPath, shiftChord(() => capture(signal)), signal);
        };
        sync(config.get());
        const unsubscribe = config.onChange(sync);
        app.once("will-quit", () => {
          unsubscribe();
          controller?.abort();
        });
      });
    }
  };
}
