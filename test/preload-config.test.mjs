import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../preload/index.cjs", import.meta.url), "utf8");
const channel = "mod:config-changed";

function loadPreload(logger = console) {
  const ipcRenderer = new EventEmitter();
  const window = {};
  const contextBridge = {
    exposeInMainWorld(name, api) { window[name] = api; }
  };
  runInNewContext(source, {
    console: logger,
    require(name) {
      assert.equal(name, "electron");
      return { contextBridge, ipcRenderer };
    }
  });
  return { ipcRenderer, onConfigChanged: window.multitoolMod.onConfigChanged };
}

test("renderer plugins and settings share one config IPC listener across dialog cycles", () => {
  const { ipcRenderer, onConfigChanged } = loadPreload();
  const received = [];
  const subscribe = (id) => onConfigChanged((config) => received.push([id, config]));
  function checkDelivery(cycle, count) {
    const config = { cycle, count };
    ipcRenderer.emit(channel, {}, config);
    assert.deepEqual(received.splice(0), Array.from({ length: count }, (_, i) => [i, config]));
  }

  const plugins = Array.from({ length: 13 }, (_, i) => subscribe(i));
  assert.equal(ipcRenderer.listenerCount(channel), 1);
  for (let cycle = 0; cycle < 3; cycle++) {
    const settings = Array.from({ length: 10 }, (_, i) => subscribe(i + 13));
    assert.equal(ipcRenderer.listenerCount(channel), 1);
    checkDelivery(cycle, 23);
    settings.forEach((off) => off());
    checkDelivery(cycle, 13);
  }
  plugins.forEach((off) => off());
  assert.equal(ipcRenderer.listenerCount(channel), 0);
});

test("one failing plugin does not prevent other plugins from receiving config", (t) => {
  const error = t.mock.fn();
  const { ipcRenderer, onConfigChanged } = loadPreload({ error });
  const failure = new Error("plugin failed");
  onConfigChanged(() => { throw failure; });
  const received = [];
  onConfigChanged((config) => received.push(config));
  ipcRenderer.emit(channel, {}, 1);
  assert.equal(error.mock.calls[0].arguments[1], failure);
  assert.deepEqual(received, [1]);
});

test("duplicate subscriptions are independent and changes apply to the next dispatch", () => {
  const { ipcRenderer, onConfigChanged } = loadPreload();
  const calls = [];
  const record = (value) => calls.push(value);
  const first = onConfigChanged(() => {
    first();
    second();
    onConfigChanged(record);
  });
  const second = onConfigChanged(record);
  const third = onConfigChanged(record);
  ipcRenderer.emit(channel, {}, 1);
  second();
  third();
  ipcRenderer.emit(channel, {}, 2);
  assert.deepEqual(calls, [1, 1, 2]);
});
