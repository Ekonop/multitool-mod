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

async function selectArea(target, modRoot) {
  const displays = screen.getAllDisplays();
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: {
      width: Math.max(...displays.map(d => Math.ceil(d.size.width * d.scaleFactor))),
      height: Math.max(...displays.map(d => Math.ceil(d.size.height * d.scaleFactor)))
    }
  });
  if (!isChat(target)) return;
  const windows = [];
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  const cancel = () => finish(null);
  const timeout = setTimeout(cancel, 90000);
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
        movable: false, resizable: false, hasShadow: false, enableLargerThanScreen: true,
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
      loads.push(overlay.loadFile(path.join(modRoot, "preload", "area.html")).then(() => {
        if (!overlay.isDestroyed()) wc.send("area:show", image.toDataURL());
      }));
    }
    if (!windows.length) throw new Error("No display available for screenshot");
    if (!await Promise.race([Promise.all(loads), result])) return;
    if (windows.some(w => w.isDestroyed()) || !isChat(target)) return;
    for (const w of windows) w.showInactive();
    (active ?? windows[0]).focus();
    return await result;
  } finally {
    clearTimeout(timeout);
    screen.removeListener("display-removed", cancel);
    target.removeListener("closed", cancel);
    for (const w of windows) if (!w.isDestroyed()) w.destroy();
  }
}

function listenForShifts(asarPath, chord) {
  if (process.platform === "win32") {
    try {
      const require = createRequire(import.meta.url);
      const koffi = require(path.join(asarPath + ".unpacked", "node_modules/@koromix/koffi-win32-x64"));
      const key = koffi.load("user32.dll").func("short __stdcall GetAsyncKeyState(int)");
      // VK_LSHIFT / VK_RSHIFT only. No keyboard hook or text collection.
      const timer = setInterval(() => chord(key(0xa0) < 0, key(0xa1) < 0), 30);
      timer.unref();
      app.once("before-quit", () => clearInterval(timer));
      return;
    } catch (error) {
      console.warn("[area-capture] Falling back to focused window", error);
    }
  }
  app.on("browser-window-created", (_, win) => {
    const keys = new Set();
    win.on("blur", () => { keys.clear(); chord(false, false); });
    win.webContents.on("before-input-event", (_, input) => {
      if (!isChat(win) || !["ShiftLeft", "ShiftRight"].includes(input.code) || input.isAutoRepeat) return;
      if (input.type === "keyDown") keys.add(input.code);
      else keys.delete(input.code);
      chord(keys.has("ShiftLeft"), keys.has("ShiftRight"));
    });
  });
}

export function createAreaCapturePlugin() {
  return {
    id: "area-capture", name: "Area screenshot",
    setup({ protocol, asarPath, modRoot }) {
      protocol.addChunkPatch({ id: "area-composer", match: /^\/assets\/index-[^/]+\.js$/, transform: patchComposer });
      let lastChat;
      let busy = false;
      app.on("browser-window-focus", (_, win) => { if (isChat(win)) lastChat = win; });
      const capture = async () => {
        const focused = BrowserWindow.getFocusedWindow();
        const target = isChat(focused) ? focused : isChat(lastChat) ? lastChat : BrowserWindow.getAllWindows().find(isChat);
        if (!target || busy) return;
        busy = true;
        try {
          const id = randomUUID();
          if (!await hasComposer(target.webContents, id)) return;
          const png = await selectArea(target, modRoot);
          if (!png || !isChat(target)) return;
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
      app.whenReady().then(() => listenForShifts(asarPath, shiftChord(capture)));
    }
  };
}
