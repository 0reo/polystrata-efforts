import assert from "node:assert/strict";
import test from "node:test";
import { applyCatalog, inventory, modelsURL, providerIDs, remember, restore } from "../catalog.js";

const levels = ["none", "low", "medium", "high", "xhigh"];
const declared = (id, values) => ({ id, supported_reasoning_efforts: values });
const unloaded = (id) => ({ id, status: { value: "unloaded" } });
function model(id, overrides) {
  return {
    id,
    modelID: id,
    name: id,
    enabled: true,
    variants: [],
    capabilities: { input: ["text"], output: ["text"], tools: true },
    limit: { context: 200000, output: 32000 },
    ...overrides,
  };
}
function simulate(
  rows,
  { providerID = providerIDs[0], initial = [], others = [], known = new Map(), seen = new Set(), names = new Map() } = {},
) {
  const models = new Map(initial.map((m) => [m.id, m]));
  const source = { provider: { id: providerID, activation: "enabled" }, models: new Map(models) };
  const editor = {
    provider: {
      get: (id) => id === providerID ? source : undefined,
      list: () => [source, { provider: { id: "other" }, models: new Map(others.map((m) => [m.id, m])) }],
    },
    list(id) {
      assert.equal(id, providerID);
      return [...models.values()];
    },
    update(provider, id, callback) {
      assert.equal(provider, providerID);
      const draft = structuredClone(models.get(id) ?? model(id));
      callback(draft);
      models.set(id, draft);
    },
    remove(provider, id) {
      assert.equal(provider, providerID);
      models.delete(id);
    },
  };
  const cards = rows && inventory({ data: rows }, known);
  applyCatalog(editor, providerID, { models: cards, known, seen }, names);
  return models;
}

test("each model uses its own advertised tiers, including previously unknown tiers", () => {
  const source = model("one");
  const models = simulate([
    declared("one", levels),
    declared("two", ["low", "low", "max", "extra", "", 42, "z#bad", "default"]),
    { id: "three", reasoning: { supported_efforts: ["minimal"] } },
    { id: "unknown" },
  ], { initial: [source] });
  assert.deepEqual(
    models.get("one").variants,
    levels.map((id) => ({ id, settings: { reasoningEffort: id } })),
  );
  assert.deepEqual(models.get("two").variants.map((v) => v.id), ["low", "max", "extra"]);
  assert.deepEqual(models.get("three").variants.map((v) => v.id), ["minimal"]);
  assert.deepEqual(models.get("unknown").variants, []);
  assert.deepEqual(source.variants, []);
});

test("retain exact tiers for an unloaded model, clear on withdrawal or removal", () => {
  const known = remember(inventory({ data: [declared("preset", ["none", "max"])] }, new Map()));
  const models = simulate([unloaded("preset"), unloaded("other")], { known });
  assert.deepEqual(models.get("preset").variants.map((v) => v.id), ["none", "max"]);
  assert.deepEqual(models.get("other").variants, []);
  for (
    const row of [declared("preset", []), { id: "preset", supports_reasoning: false }, {
      id: "preset",
      status: "loaded",
    }]
  ) {
    assert.deepEqual(simulate([row], { known }).get("preset").variants, []);
  }
  assert.equal(remember(inventory({ data: [] }, known)).size, 0);
  assert.equal(simulate(undefined, { initial: [model("preset")], known }).get("preset").variants.length, 2);
});

test("a corrupt stored entry cannot block discovery or supply invalid variant IDs", () => {
  const valid = [["preset", ["low", "max"]], ["off", []]];
  assert.deepEqual([...restore([...valid, null, {}, ["invalid", [42]], ["unknown", ["bad#id"]]])], valid);
  assert.equal(restore(null).size, 0);
  const row = { ...unloaded("preset"), capabilities: { reasoning: false } };
  assert.deepEqual(simulate([row], { known: restore(valid) }).get("preset").variants, []);
});

test("recognize a quantized toggle using only a matching base ID and recreate the template flags", () => {
  const others = [model("maker/orbit-4-12b-it:free", {
    variants: [
      { id: "none", settings: { reasoning: { enabled: false } }, headers: { private: "omit" } },
      { id: "thinking", settings: { reasoning: { enabled: true } } },
    ],
  })];
  const id = "orbit-4-12b-qat-ud-q4_k_xl";
  const models = simulate([unloaded(id), unloaded("orbit-4-12b-custom-iq3_s"), unloaded("orbit-4-12b-2")], {
    others,
  });
  assert.deepEqual(models.get(id).variants, [
    { id: "none", body: { chat_template_kwargs: { enable_thinking: false } } },
    { id: "thinking", body: { chat_template_kwargs: { enable_thinking: true } } },
  ]);
  assert.deepEqual(models.get("orbit-4-12b-custom-iq3_s").variants, []);
  assert.deepEqual(models.get("orbit-4-12b-2").variants, []);
  assert.equal(simulate([declared(id, levels)], { others }).get(id).variants.length, 5);
  assert.deepEqual(simulate([declared(id, [])], { others }).get(id).variants, []);
});

test("metadata refresh preserves limits, tool support, names and disables no other provider", () => {
  const models = simulate([
    {
      ...declared("planet", ["low"]),
      context_length: 65536,
      architecture: { input_modalities: ["text", "image", "unknown"], output_modalities: ["text"] },
    },
    declared("blocked", levels),
    declared("alias", levels),
    { id: "picture", architecture: { output_modalities: ["image"] } },
  ], {
    initial: [
      model("planet", { limit: { context: 120000, output: 8192 } }),
      model("removed"),
      model("manual"),
      model("blocked", { enabled: false }),
      model("alias", { modelID: "destination" }),
    ],
    names: new Map([["planet", "Blue Planet"]]),
    seen: new Set(["removed"]),
  });
  assert.deepEqual(models.get("planet").limit, { context: 65536, output: 8192 });
  assert.equal(models.get("planet").name, "Blue Planet");
  assert.equal(models.get("planet").capabilities.tools, true);
  assert.deepEqual(models.get("planet").capabilities.input, ["text", "image"]);
  assert.equal(models.has("picture"), false);
  assert.equal(models.has("removed"), false);
  assert.equal(models.has("manual"), true);
  assert.deepEqual(models.get("blocked").variants, []);
  assert.deepEqual(models.get("alias").variants, []);
});

test("a cold rebuild drops stale raw native rows but keeps aliases and named entries", () => {
  const initial = [
    model("stale", { time: { released: 0 } }),
    model("alias", { time: { released: 0 }, modelID: "different" }),
    model("named", { time: { released: 0 }, name: "Configured name" }),
  ];
  assert.deepEqual([...simulate([], { initial }).keys()], ["alias", "named"]);
  assert.equal(simulate(undefined, { initial }).size, initial.length);
});

test("reject broken inventories and unsafe URLs", () => {
  for (
    const response of [null, {}, { data: [null] }, { data: [{}] }, { data: [{ id: "a" }, { id: "a" }] }, {
      data: [],
      has_more: true,
    }]
  ) {
    assert.throws(() => inventory(response, new Map()));
  }
  for (const url of ["file:///tmp/models", "https://user@example.org/v1", "bad", undefined]) {
    assert.equal(modelsURL(url), undefined);
  }
  assert.equal(
    modelsURL("http://localhost:1234/base/v1/?k=redacted#hidden"),
    "http://localhost:1234/base/v1/models",
  );
});

test("decorate the llama-swap provider from listing and status shapes", () => {
  const rows = [
    {
      id: "served",
      status: { value: "loaded" },
      context_length: 65536,
      meta: { llamaswap: { type: "model" }, n_ctx: 65536 },
      architecture: { output_modalities: ["text"] },
      reasoning: { mandatory: false, supported_efforts: ["low", "high"] },
    },
    { id: "cold", status: { value: "unloaded" }, meta: { llamaswap: { type: "model" } } },
  ];
  const models = simulate(rows, { providerID: "llama-swap" });
  assert.deepEqual(
    models.get("served").variants,
    ["low", "high"].map((id) => ({ id, settings: { reasoningEffort: id } })),
  );
  assert.equal(models.get("served").limit.context, 65536);
  assert.deepEqual(models.get("cold").variants, []);
});
