const { ipcRenderer } = require("electron");
ipcRenderer.once("area:show", (_, url) => {
  const box = document.querySelector("div");
  const image = document.querySelector("img");
  const finish = coords => ipcRenderer.send("area:done", coords);
  image.src = url;
  image.decode().then(() => ipcRenderer.send("area:ready"), () => finish(null));
  let start;
  window.onkeydown = e => { if (e.key === "Escape") finish(null); };
  window.oncontextmenu = e => { e.preventDefault(); finish(null); };
  window.onpointercancel = () => finish(null);
  window.onpointerdown = e => {
    if (e.button !== 0 || !image.naturalWidth) return;
    document.querySelector("aside").hidden = true;
    document.body.setPointerCapture(e.pointerId);
    start = { x: e.clientX, y: e.clientY };
  };
  window.onpointermove = e => {
    if (!start) return;
    box.hidden = e.clientX === start.x || e.clientY === start.y;
    Object.assign(box.style, {
      left: Math.min(start.x, e.clientX) + "px", top: Math.min(start.y, e.clientY) + "px",
      width: Math.abs(e.clientX - start.x) + "px", height: Math.abs(e.clientY - start.y) + "px"
    });
  };
  window.onpointerup = e => {
    if (!start || e.button !== 0) return;
    finish([start.x / innerWidth, start.y / innerHeight, e.clientX / innerWidth, e.clientY / innerHeight]);
  };
});
