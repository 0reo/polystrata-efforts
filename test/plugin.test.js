import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import plugin from "../index.js";

test("starts after discovery, shares one public feed and scopes /props to the current model", {
  timeout: 5000,
}, async (t) => {
  const requests = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    requests.push([request.method, url.pathname, request.headers.authorization]);
    response.setHeader("Content-Type", "application/json");
    if (url.pathname === "/proxy/v1/models") {
      const card = {
        id: "active",
        status: { value: "loaded" },
        architecture: { output_modalities: ["text"] },
      };
      response.end(JSON.stringify({ data: [card, { id: "sleeping", status: "unloaded" }] }));
    } else {
      assert.equal(url.searchParams.get("autoload"), "false");
      assert.equal(url.searchParams.get("model"), "active");
      response.end(
        JSON.stringify({ model_alias: "active", reasoning_effort: { supported_efforts: ["none", "max"] } }),
      );
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const baseURL = `http://127.0.0.1:${server.address().port}/proxy/v1`;
  const provider = {
    id: "polystrata",
    activation: "enabled",
    settings: { baseURL },
    headers: { authorization: "do not forward" },
  };
  const source = { provider, models: new Map() };
  const editor = {
    provider: { get: (id) => id === provider.id ? source : undefined, list: () => [source] },
    list: () => [],
    update: (_provider, _id, callback) => callback({ capabilities: {}, limit: {} }),
  };
  const locations = await Promise.all([1, 2].map(async () => {
    let transform;
    let writes = 0;
    const ready = Promise.withResolvers();
    const dispose = await plugin.setup({
      storage: {
        get: () => Promise.resolve(undefined),
        set: (key, data) => {
          assert.ok(key.endsWith("/proxy/v1/models"));
          writes++;
          ready.resolve(data);
          return Promise.resolve();
        },
      },
      provider: { transform: (fn) => fn(editor.provider) },
      model: {
        transform: (fn) => {
          transform = fn;
        },
        reload: () => transform(editor),
      },
    });
    t.after(dispose);
    transform(editor);
    transform(editor);
    return { ready: ready.promise, writes: () => writes };
  }));
  for (const location of locations) {
    assert.deepEqual(await location.ready, [["active", ["none", "max"]]]);
    assert.equal(location.writes(), 1);
  }
  assert.deepEqual(requests, [
    ["GET", "/proxy/v1/models", undefined],
    ["GET", "/proxy/props", undefined],
  ]);
});

test("a failed initial cache reload still discovers new models and retains unloaded levels", {
  timeout: 5000,
}, async (t) => {
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://localhost");
    if (pathname === "/v1/models") {
      response.end(JSON.stringify({
        data: [
          { id: "previous", status: "unloaded" },
          { id: "new", status: "loaded" },
        ],
      }));
    } else {
      assert.equal(pathname, "/props");
      assert.equal(searchParams.get("model"), "new");
      assert.equal(searchParams.get("autoload"), "false");
      response.end(JSON.stringify({ model_alias: "new", reasoning_effort: { supported_efforts: ["max"] } }));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
  const provider = { id: "polystrata", activation: "enabled", settings: { baseURL } };
  const source = { provider, models: new Map() };
  const applied = new Map();
  const editor = {
    provider: { get: (id) => id === provider.id ? source : undefined, list: () => [source] },
    list: () => [],
    update: (_provider, id, callback) => {
      const draft = { capabilities: {}, limit: {} };
      callback(draft);
      applied.set(id, draft.variants.map((v) => v.id));
    },
  };
  const ready = Promise.withResolvers();
  let reloads = 0;
  let transform;
  const dispose = await plugin.setup({
    storage: {
      get: () => Promise.resolve([["previous", ["low"]]]),
      set: (_key, values) => {
        ready.resolve(values);
        return Promise.resolve();
      },
    },
    provider: { transform: (fn) => fn(editor.provider) },
    model: {
      transform: (fn) => {
        transform = fn;
      },
      reload: () => {
        if (++reloads === 1) throw new Error("catalog still starting");
        transform(editor);
      },
    },
  });
  t.after(dispose);
  transform(editor);
  const expected = [["previous", ["low"]], ["new", ["max"]]];
  assert.deepEqual(await ready.promise, expected);
  assert.deepEqual([...applied], expected);
  assert.equal(reloads, 2);
});

test("targets the llama-swap provider id as well", { timeout: 5000 }, async (t) => {
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({
      data: [{ id: "served", status: { value: "loaded" }, reasoning: { supported_efforts: ["low"] } }],
    }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const provider = {
    id: "llama-swap",
    activation: "enabled",
    settings: { baseURL: `http://127.0.0.1:${server.address().port}/v1` },
  };
  const source = { provider, models: new Map() };
  const applied = new Map();
  const editor = {
    provider: { get: (id) => id === provider.id ? source : undefined, list: () => [source] },
    list: () => [],
    update: (_provider, id, callback) => {
      const draft = { capabilities: {}, limit: {} };
      callback(draft);
      applied.set(id, draft.variants.map((v) => v.id));
    },
  };
  const ready = Promise.withResolvers();
  let transform;
  const dispose = await plugin.setup({
    storage: {
      get: () => Promise.resolve(undefined),
      set: (_key, values) => {
        ready.resolve(values);
        return Promise.resolve();
      },
    },
    provider: { transform: (fn) => fn(editor.provider) },
    model: {
      transform: (fn) => {
        transform = fn;
      },
      reload: () => transform(editor),
    },
  });
  t.after(dispose);
  transform(editor);
  assert.deepEqual(await ready.promise, [["served", ["low"]]]);
  assert.deepEqual([...applied], [["served", ["low"]]]);
});
