import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { cropRect, shiftChord, patchComposer } from "../main/plugins/area-utils.mjs";

test("area capture follows the saved setting, cancels pending capture and reattaches once", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mtm-capture-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const electron = `
    import { EventEmitter } from "node:events";
    export const app = new EventEmitter(), BrowserWindow = {}, desktopCapturer = {}, screen = {};
    app.whenReady = async () => {};
    screen.getAllDisplays = () => [];
  `;
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === "electron") return { url: "data:text/javascript," + encodeURIComponent(electron), shortCircuit: true };
      return next(name, context);
    }
  });
  t.after(() => hooks.deregister());
  const { app, BrowserWindow, desktopCapturer } = await import("electron");
  const { createConfigStore } = await import("../main/config.mjs");
  const { createAreaCapturePlugin } = await import("../main/plugins/area-capture.mjs");
  t.mock.property(process, "env", { ...process.env, MULTITOOL_MOD_CONFIG: join(dir, "config.json") });
  const store = createConfigStore();
  assert.equal(store.get().behavior.areaCapture, true);
  store.update({ behavior: { areaCapture: false } });
  const config = createConfigStore();
  const toggle = (areaCapture) => config.update({ behavior: { areaCapture } });
  // Exercise the focused-window listener without polling physical keys.
  t.mock.property(process, "platform", "linux");
  const ipc = new EventEmitter();
  const contents = Object.assign(new EventEmitter(), {
    ipc, mainFrame: {}, getURL: () => "oc://renderer/index.html", send: t.mock.fn()
  });
  const win = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false });
  BrowserWindow.getAllWindows = () => [win];
  BrowserWindow.getFocusedWindow = () => win;
  desktopCapturer.getSources = t.mock.fn();
  createAreaCapturePlugin().setup({ config, protocol: { addChunkPatch() {} } });
  await app.whenReady();
  assert.equal(contents.listenerCount("before-input-event"), 0);
  toggle(true);
  toggle(true);
  assert.equal(contents.listenerCount("before-input-event"), 1);
  for (const code of ["ShiftLeft", "ShiftRight"]) contents.emit("before-input-event", {}, { code, type: "keyDown" });
  assert.equal(contents.send.mock.callCount(), 1);
  const id = contents.send.mock.calls[0].arguments[1];
  toggle(false);
  assert.equal(contents.listenerCount("before-input-event"), 0);
  assert.equal(win.listenerCount("closed"), 0);
  toggle(true);
  ipc.emit("mod:area-ready:" + id, { senderFrame: contents.mainFrame });
  await Promise.resolve();
  assert.equal(desktopCapturer.getSources.mock.callCount(), 0);
  assert.equal(contents.listenerCount("before-input-event"), 1);
  app.emit("will-quit");
  assert.equal(contents.listenerCount("before-input-event"), 0);
});

test("both Shift keys fire once in either order and rearm after full release", () => {
  let count = 0;
  const keys = shiftChord(() => count++);
  keys(true, false);
  keys(true, false);
  keys(false, false);
  keys(false, true);
  assert.equal(count, 0);
  keys(true, true);
  keys(true, true);
  keys(true, false);
  keys(true, true);
  assert.equal(count, 1);
  keys(false, false);
  keys(true, false);
  keys(true, true);
  assert.equal(count, 2);
});

test("overlay stays clear until dragging and allows selection to the bottom of the display", async () => {
  const html = readFileSync(new URL("../preload/area.html", import.meta.url), "utf8");
  const preload = readFileSync(new URL("../preload/area.cjs", import.meta.url), "utf8");
  const box = { hidden: /<div\b[^>]*\bhidden\b/.test(html), style: {} };
  const image = { naturalWidth: 1500, decode: async () => {} };
  const ipcRenderer = new EventEmitter();
  const messages = [];
  ipcRenderer.send = (...args) => messages.push(args);
  const window = {};
  runInNewContext(preload, {
    window, innerWidth: 1000, innerHeight: 800,
    require: () => ({ ipcRenderer }),
    document: {
      body: { setPointerCapture() {} },
      querySelector: (tag) => ({ div: box, img: image, aside: {} })[tag]
    }
  });
  ipcRenderer.emit("area:show", {}, "test-image");
  await Promise.resolve();
  assert.deepEqual(messages, [["area:ready"]]);
  assert.equal(box.hidden, true);
  const start = { button: 0, clientX: 100, clientY: 720 };
  window.onpointerdown(start);
  window.onpointermove(start);
  assert.equal(box.hidden, true);
  const end = { button: 0, clientX: 400, clientY: 800 };
  window.onpointermove(end);
  assert.equal(box.hidden, false);
  assert.equal(box.style.height, "80px");
  window.onpointerup(end);
  assert.equal(messages[1][0], "area:done");
  assert.deepEqual(Array.from(messages[1][1]), [0.1, 0.9, 0.4, 1]);
});

test("capture maps reverse drag to image pixels, clamps bounds and ignores cancel or clicks", () => {
  const size = { width: 2560, height: 1440 };
  assert.deepEqual(cropRect([.75, .5, .25, .1], size), { x: 640, y: 144, width: 1280, height: 576 });
  assert.deepEqual(cropRect([-1, 0, 1.1, 1], size), { x: 0, y: 0, ...size });
  for (const rect of [null, [], [0, 0, NaN, 1], [0, 0, .0001, .2]]) assert.equal(cropRect(rect, size), null);
});

test("only the original active composer receives a PNG, once, without submitting", () => {
  const result = patchComposer(`
    const { addAttachments } = createPromptAttachments({});
    const accepting = createMemo(() => {});
  `);
  assert.ok(result.applied);
  let onCapture;
  let session = "one";
  let active = true;
  const files = [];
  const dialog = { active: false };
  const editor = { isConnected: true, getClientRects: () => [1], focus() {} };
  const mount = new Function("window", "chat", "dialog", "editorRef", "sessionKey2", "createPromptAttachments",
    "onCleanup", "createMemo", result.code);
  mount({ multitoolMod: { onAreaCapture(fn) { onCapture = fn; } } }, { active: () => active },
    dialog, editor, () => session, () => ({ async addAttachments(list) { files.push(...list); } }), () => {}, () => {});
  const png = new Uint8Array([137, 80, 78, 71]);
  active = false;
  assert.equal(onCapture("a"), false);
  active = true;
  dialog.active = true;
  assert.equal(onCapture("a"), false);
  dialog.active = false;
  assert.equal(onCapture("a"), true);
  session = "two";
  assert.equal(onCapture("a", png), false);
  assert.equal(onCapture("b"), true);
  assert.equal(onCapture("a", png), false);
  assert.equal(onCapture("b", png), true);
  assert.equal(onCapture("b", png), false);
  assert.equal(files.length, 1);
  assert.equal(files[0].type, "image/png");
  assert.equal(files[0].size, png.length);
});
