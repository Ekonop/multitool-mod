import test from "node:test";
import assert from "node:assert/strict";
import { cropRect, shiftChord, patchComposer } from "../main/plugins/area-utils.mjs";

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
