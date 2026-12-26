export function cropRect(coords, { width, height }) {
  if (!Array.isArray(coords) || coords.length !== 4 || !coords.every(Number.isFinite)) return null;
  const [x1, y1, x2, y2] = coords.map((n, i) =>
    Math.round(Math.max(0, Math.min(1, n)) * (i % 2 ? height : width)));
  if (Math.abs(x1 - x2) < 3 || Math.abs(y1 - y2) < 3) return null;
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x1 - x2), height: Math.abs(y1 - y2) };
}

export function shiftChord(trigger) {
  let held = false;
  return (left, right) => {
    if (!left && !right) held = false;
    if (held || !left || !right) return;
    held = true;
    trigger();
  };
}

export function patchComposer(code) {
  const anchor = "  const accepting = createMemo(() => {";
  const start = code.indexOf("} = createPromptAttachments({");
  if (start < 0) return { skipped: true };
  const pos = code.indexOf(anchor, start);
  if (pos < 0 || pos - start > 1500) return { applied: false, note: "Composer not found" };
  const hook = `
  let captureTarget;
  if (window.multitoolMod?.onAreaCapture) onCleanup(window.multitoolMod.onAreaCapture((id, png) => {
    if (!chat.active() || dialog.active || !editorRef?.isConnected || !editorRef.getClientRects().length) return false;
    if (!png) {
      captureTarget = { id, session: sessionKey2() };
      return true;
    }
    if (captureTarget?.id !== id || captureTarget.session !== sessionKey2()) return false;
    captureTarget = undefined;
    const file = new File([png], "screenshot-" + Date.now() + ".png", { type: "image/png" });
    void addAttachments([file], true, "paste").catch(console.error);
    editorRef.focus({ preventScroll: true });
    return true;
  }));
`;
  return { applied: true, code: code.slice(0, pos) + hook + code.slice(pos) };
}
