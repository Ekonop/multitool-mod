import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

// Read the local build without installing the loader or running Electron.
const root = path.resolve(import.meta.dirname, "../..");
const electron = [
  "export const app = { on() {}, whenReady: () => new Promise(() => {}) };",
  "export const BrowserWindow = {}, desktopCapturer = {}, screen = {}, shell = {}, dialog = {};"
].join("\n");
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "electron") {
      return { url: "data:text/javascript," + encodeURIComponent(electron), shortCircuit: true };
    }
    return next(specifier, context);
  }
});

async function collectPatches(asarPath, assets, t) {
  const patches = [];
  const protocol = { addChunkPatch: (p) => patches.push(p), addModRoute() {} };
  const ipc = { handleMod() {} };
  const readDir = fs.readdirSync;
  // Node has no Electron ASAR filesystem for findProviderSprite().
  const mock = t.mock.method(fs, "readdirSync", (dir, ...args) =>
    dir === path.join(asarPath, "out/renderer/assets") ? Object.keys(assets) : readDir(dir, ...args)
  );
  try {
    const registry = fs.readFileSync(new URL("../main/index.mjs", import.meta.url), "utf8");
    for (const [, factory] of registry.matchAll(/plugins\.register\((create\w+Plugin)\(\)\)/g)) {
      const file = registry.match(new RegExp('import \\{ ' + factory + ' \\} from "([^"]+)"'))[1];
      const source = fs.readFileSync(new URL("../main/" + file, import.meta.url), "utf8");
      if (!source.includes("protocol.addChunkPatch(")) continue;
      const plugin = await import("../main/" + file);
      if (factory === "createNetworkSharingPlugin") {
        // Use the real transforms without starting a server or probing peers.
        protocol.addChunkPatch({
          id: "index-multishef-server-bridge", match: /^\/assets\/index-/,
          transform: (code) => plugin.transformIndexServerBridge(code, {})
        });
        protocol.addChunkPatch({
          id: "home-multishef-remote-dir", match: /^\/assets\/home-/,
          transform: plugin.transformHomeRemoteDir
        });
      } else {
        plugin[factory]().setup({ protocol, ipc, asarPath });
      }
    }
  } finally {
    mock.mock.restore();
  }
  return patches;
}

async function checkChatTransport(code) {
  const binding = code.match(/createPlatform\(windowConfig, (.*)\);/)[1];
  const start = code.indexOf("function isChatRoute(");
  const end = code.indexOf("\n}", code.indexOf("function createChatFetch(")) + 2;
  assert.ok(start >= 0 && end > start);
  const origin = "http://127.0.0.1:31123";
  const sidecar = { latest: { url: origin } };
  const transport = vm.runInNewContext(code.slice(start, end) + "\ncreateChatFetch(" + binding + ", api, network)", {
    Request, Response, URL, crypto, sidecar,
    api: { chatRequest: async () => ({ status: 200, body: "IPC" }) },
    network: async () => new Response("HTTP")
  }, { timeout: 1000 });
  for (const [method, route] of [
    ["GET", "/session"], ["POST", "/session"], ["GET", "/session/ses_test/message"],
    ["POST", "/session/ses_test/prompt_async"], ["GET", "/global/event"]
  ]) {
    for (const enabled of [false, true]) {
      sidecar.latest.mtmMultiplexed = enabled;
      const reply = await transport(new Request(origin + route, { method }));
      assert.equal(await reply.text(), enabled ? "HTTP" : "IPC", method + " " + route);
    }
  }
}

async function checkNewProjectChat(code) {
  const project = code.match(/async function openProject\(directory, options\) \{[\s\S]*?async function finishOpeningProject\([\s\S]*?\n  \}/);
  const handler = code.match(/openNewChatInProject: (\(directory\) => \{[\s\S]*?\n      \})/);
  assert.ok(project && handler, "project navigation and inbox handler");
  const routes = [];
  const directory = "C:/Project";
  const sandbox = vm.createContext({
    layout2: { projects: { list: () => [{ worktree: directory }], open: () => {} } },
    server: { projects: { touch: () => {} } }, globalSync: { child: () => {} },
    platform2: {}, globalSDK: {}, language: {}, confirmClaudeInstructions() {},
    maybeConfigureClaudeInstructions: async () => {},
    foldedPathKey: (value) => value.toLowerCase(), levelKeptByApp: () => true,
    __mtmNewDraftQuery: () => "?draft=fresh", __mtmFocusComposerSoon() {},
    base64Encode: (value) => Buffer.from(value).toString("base64url"),
    navigateWithSidebarReset: (route) => routes.push(route),
    navigateToProject: () => routes.push("previous session")
  });
  // The bridge starts openProject without awaiting it. Catch a late redirect.
  const openProject = vm.runInContext(project[0] + "\nopenProject", sandbox);
  let pending;
  sandbox.openProject = (...args) => (pending = openProject(...args));
  vm.runInContext(`(${handler[1]})`, sandbox)(directory);
  await pending;
  assert.deepEqual(routes, [`/${sandbox.base64Encode(directory)}/session?draft=fresh`]);
}

function checkAgentsToggle(code) {
  const start = code.indexOf("function AgentsPanelToggle()");
  const end = code.indexOf("\n}", start) + 2;
  assert.ok(start >= 0 && end > start);
  let unified = true;
  let children = [{}];
  let fetchEnabled;
  const toggle = vm.runInNewContext(code.slice(start, end) + "\nAgentsPanelToggle()", {
    window: { __mtmUnifiedPanel: { isEnabled: () => unified } },
    useLanguage() {}, useSync() {}, useGlobalSync() {}, useSessionLayout: () => ({}),
    useSessionChildren: () => () => children,
    useFetchSessionChildren: (enabled) => { fetchEnabled = enabled; },
    createMemo: (fn) => fn, Show: {}, createComponent: (_, props) => props
  });
  assert.equal(fetchEnabled(), true);
  assert.equal(toggle.when, false, "agents belong in the unified panel");
  unified = false;
  assert.equal(toggle.when, true);
  children = [];
  assert.equal(toggle.when, false);
}

const asarPath = ["_app.asar", "app.asar"].map((file) => path.join(root, "app", "resources", file)).find(fs.existsSync);
test("renderer patch chain in app", { skip: !asarPath && "Local build unavailable" }, async (t) => {
  const archive = fs.readFileSync(asarPath);
  const header = JSON.parse(archive.toString("utf8", 16, 16 + archive.readUInt32LE(12)));
  const assets = header.files.out.files.renderer.files.assets.files;
  const start = 8 + archive.readUInt32LE(4);
  const patches = await collectPatches(asarPath, assets, t);
  const applied = new Set();
  const shared = Object.keys(assets).some((name) => name.startsWith("side-panel-") && name.endsWith(".js"));
  for (const [name, entry] of Object.entries(assets)) {
    const pathname = "/assets/" + name;
    const matches = patches.filter((patch) => patch.match.test(pathname));
    if (!matches.length) continue;
    const offset = start + Number(entry.offset);
    let code = archive.toString("utf8", offset, offset + entry.size);
    let changed = false;
    for (const patch of matches) {
      const result = patch.transform(code, { pathname });
      if (result.skipped) continue;
      assert.ok(result.applied, patch.id + " in " + name + " / " + result.note);
      assert.ok(result.code !== code, patch.id);
      applied.add(patch.id);
      changed = true;
      code = result.code;
    }
    if (!changed) continue;
    execFileSync(process.execPath, ["--check", "--input-type=module"], { input: code, stdio: "pipe" });
    if (name.startsWith("index-")) {
      for (const marker of ["__mtmSidebarArchive", "__mtmDraftToken", "__mtmOnVis", "window.__multitoolModOnSessionCreated?.(created", "__mtmUnifiedRightPanel", "window.__mtmMeetings ="]) {
        assert.ok(code.includes(marker), marker);
      }
      if (shared) {
        assert.ok(code.includes("const [browserNote, requestBrowserNote]"));
        assert.ok(code.includes("requestBrowserNote(void 0)"));
        assert.ok(code.includes("insert$1(barRight, createComponent(MementoHeader"));
        await checkChatTransport(code);
        await checkNewProjectChat(code);
      }
    }
    if (shared && name.startsWith("session-")) {
      checkAgentsToggle(code);
      for (const marker of ["AnswerAddon.Provider", "setAnswerNode(container)", "mtmSession: {", "stage().compaction?.id", "queueDraft(setFollowup, { createdAt:"]) {
        assert.ok(code.includes(marker), marker);
      }
    }
  }
  const expected = patches.filter((p) => shared || p.id !== "desktop-home-folder-store");
  assert.equal(expected.length, shared ? 26 : 25);
  assert.deepEqual(expected.filter((p) => !applied.has(p.id)).map((p) => p.id), []);
});
