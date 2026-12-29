import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createModelsCatalogBridge, patchSidecarModelsCatalog } from "../main/plugins/models-catalog.mjs";

test("resolveVariants exposes low/high GigaChat routing for MultiTool MoA models", () => {
  const bridge = createModelsCatalogBridge();

  for (const modelId of ["GigaChat-4-MoA", "GigaChat-3.5-Ultra-Reasoning"]) {
    const variants = bridge.resolveVariants(
      {
        providerID: "gigachat",
        id: modelId,
        api: { id: modelId },
        capabilities: { reasoning: true }
      },
      { isBuiltinModel: true }
    );
    assert.deepEqual(variants, {
      low: { model: "GigaChat-4" },
      high: { model: "GigaChat-4-Reasoning" }
    });
  }

  // Matches when only api.id is the MoA model identifier
  const byApiId = bridge.resolveVariants(
    {
      providerID: "gigachat",
      id: "custom-alias",
      api: { id: "GigaChat-4-MoA" },
      capabilities: { reasoning: true }
    },
    { isBuiltinModel: true }
  );
  assert.deepEqual(byApiId, {
    low: { model: "GigaChat-4" },
    high: { model: "GigaChat-4-Reasoning" }
  });
});

test("resolveVariants leaves non-MoA built-in models untouched", () => {
  const bridge = createModelsCatalogBridge();

  assert.equal(
    bridge.resolveVariants(
      {
        providerID: "gigachat",
        id: "GigaChat-4-Reasoning",
        api: { id: "GigaChat-4-Reasoning" },
        capabilities: { reasoning: true }
      },
      { isBuiltinModel: true }
    ),
    undefined
  );

  assert.equal(
    bridge.resolveVariants(
      {
        providerID: "gigachat",
        id: "GigaChat-4-MoA",
        api: { id: "GigaChat-4-MoA" },
        capabilities: { reasoning: false }
      },
      { isBuiltinModel: true }
    ),
    undefined
  );

  assert.equal(
    bridge.resolveVariants(
      {
        providerID: "giga4-opd",
        id: "GigaChat-4-MoA",
        api: { id: "GigaChat-4-MoA" },
        capabilities: { reasoning: true }
      },
      { isBuiltinModel: true }
    ),
    undefined
  );
});

test("patchSidecarModelsCatalog wires resolveVariants into variants2", () => {
  const sample = [
    'const s = "@opencode/ModelsDev";',
    'const fetchApi = Effect.fn("ModelsDev.fetchApi")(function* () {',
    "  return yield* client.get(`${url}/api.json`).pipe(req.setHeader(\"User-Agent\", ua.USER_AGENT), x.timeout(\"10 seconds\"));",
    "});",
    "const loadSnapshot = Effect.tryPromise({ try: () => Promise.resolve().then(() => (init_models_snapshot(), exports_models_snapshot)).then((m) => m.snapshot) });",
    "const loadFromDisk = Effect.fnUntraced(function* (quarantineInvalid) {",
    "  if (!(yield* fs.existsSafe(cachePath)))",
    "    return { invalid: false };",
    "  const raw = yield* fs.readJson(cachePath).pipe(Effect.flatMap(decodeCatalog),);",
    "});",
    "function variants2(model) {",
    "  if (!model.capabilities.reasoning) return {};",
    "  return {};",
    "}"
  ].join("\n");

  const result = patchSidecarModelsCatalog(sample);
  assert.equal(result.applied, true);
  assert.match(result.code, /globalThis\.__multitoolModModelsCatalog\?\.resolveVariants\?\.\(model/);
});

test("model-picker renderer allows variants on MoA models", () => {
  const src = fs.readFileSync(new URL("../renderer/plugins/model-picker.js", import.meta.url), "utf8");
  assert.match(src, /function levelsFor\(item\)\s*\{\s*return item \? orderVariants\(Object\.keys\(item\.variants \?\? \{\}\)\) : \[\];\s*\}/);
  assert.doesNotMatch(src, /return item && !isMoa\(item\)/);
  assert.match(src, /item\.id === "GigaChat-4-MoA"/);
});
