import { applyCatalog, inventory, modelsURL, providerIDs, remember, restore } from "./catalog.js";

const feeds = new Map();
const refreshMs = 30_000;

async function getJSON(url, signal) {
  const response = await fetch(url, {
    redirect: "error",
    headers: { accept: "application/json" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// Some templates declare additional levels only on /props. This endpoint
// describes the current engine; never attach those levels to a different preset.
async function supplement(feed, payload) {
  if (!Array.isArray(payload?.data)) return;
  const current = payload.data.find((m) => {
    const output = m?.architecture?.output_modalities;
    return (m?.status?.value ?? m?.status) === "loaded" && !m.alias_of &&
      (!Array.isArray(output) || output.includes("text"));
  });
  if (
    typeof current?.id !== "string" || current.supported_reasoning_efforts != null ||
    current.reasoning?.supported_efforts != null || current.reasoning_effort?.supported_efforts != null
  ) {
    feed.extra = undefined;
    return;
  }
  if (feed.extra?.id !== current.id || Date.now() >= feed.extra.expires) {
    const url = new URL(feed.url);
    if (!url.pathname.endsWith("/v1/models")) return;
    url.pathname = url.pathname.slice(0, -"/v1/models".length) + "/props";
    url.searchParams.set("model", current.id);
    url.searchParams.set("autoload", "false");
    const props = await getJSON(url, feed.controller.signal).catch(() => undefined);
    if (props?.model_alias === current.id) {
      feed.extra = {
        id: current.id,
        values: props.reasoning_effort?.supported_efforts,
        expires: Date.now() + 300_000,
      };
    }
  }
  if (feed.extra?.id === current.id && Array.isArray(feed.extra.values)) {
    for (const row of payload.data) {
      if (row === current || row?.alias_of === current.id) {
        row.supported_reasoning_efforts ??= feed.extra.values;
      }
    }
  }
}

async function readFeed(feed) {
  const { url, controller, listeners } = feed;
  try {
    const payload = await getJSON(url, controller.signal);
    await supplement(feed, payload);
    if (controller.signal.aborted) return;
    await Promise.all([...listeners].map((receive) => receive(payload)));
    feed.latest = payload;
    feed.failed = false;
  } catch {
    if (!feed.failed && !controller.signal.aborted) {
      console.warn("[polystrata-efforts] Could not refresh model metadata; retaining the last good catalog.");
    }
    feed.failed = true;
  } finally {
    if (!controller.signal.aborted) {
      feed.timer = setTimeout(() => readFeed(feed), refreshMs);
      feed.timer.unref?.();
    }
  }
}

// Locations sharing a server and the same public endpoint can share the small GET.
export function subscribe(url, receive) {
  let feed = feeds.get(url);
  if (!feed) {
    feed = { url, controller: new AbortController(), listeners: new Set([receive]) };
    feeds.set(url, feed);
    void readFeed(feed);
  } else {
    feed.listeners.add(receive);
    if (feed.latest) void receive(feed.latest).catch(() => {});
  }
  return () => {
    feed.listeners.delete(receive);
    if (!feed.listeners.size) {
      clearTimeout(feed.timer);
      feed.controller.abort();
      feeds.delete(url);
    }
  };
}

async function connect(ctx, state, active) {
  const key = `tiers-v1:${state.url}`;
  const stored = await ctx.storage.get(key).catch(() => undefined);
  if (!active()) return;
  state.known = restore(stored);
  if (state.known.size) {
    try {
      await ctx.model.reload();
    } catch {
      // A cold location may still be building its model catalog. The first
      // live snapshot will retry the reload, including any stored tiers.
      if (active()) console.warn("[polystrata-efforts] Cached levels will be applied with live metadata.");
    }
  }
  if (!active()) return;
  state.unsubscribe = subscribe(state.url, async (payload) => {
    if (!active()) return;
    const next = inventory(payload, state.known);
    const previous = state.models;
    if (previous && JSON.stringify([...previous]) === JSON.stringify([...next])) return;
    state.models = next;
    for (const id of next.keys()) state.seen.add(id);
    try {
      await ctx.model.reload();
    } catch (error) {
      state.models = previous;
      throw error;
    }
    const tiers = remember(next);
    if (active() && JSON.stringify([...state.known]) !== JSON.stringify([...tiers])) {
      state.known = tiers;
      await ctx.storage.set(key, [...tiers]).catch(() => {
        console.warn("[polystrata-efforts] Could not persist unloaded-model effort history.");
      });
    }
  });
}

export default {
  id: "local.polystrata-efforts",
  async setup(ctx) {
    const states = new Map();
    let names = new Map(providerIDs.map((id) => [id, new Map()]));
    // Capture smart names from opencode-models-discovery before native provider
    // discovery replaces them with IDs. The final model transform runs after both.
    await ctx.provider.transform((editor) => {
      const captured = new Map();
      for (const id of providerIDs) {
        const own = new Map();
        for (const [modelID, model] of editor.get(id)?.models ?? []) {
          own.set(modelID, model.name);
        }
        captured.set(id, own);
      }
      names = captured;
    });

    // Configured providers may arrive after plugin setup. Start I/O outside the
    // synchronous transform, once per endpoint, and reject late responses.
    await ctx.model.transform((editor) => {
      for (const pid of providerIDs) {
        const provider = editor.provider.get(pid)?.provider;
        const url = provider?.activation === "disabled" ? undefined : modelsURL(provider?.settings?.baseURL);
        let current = states.get(pid);
        if (url !== current?.url) {
          current?.unsubscribe?.();
          states.delete(pid);
          if (url) {
            current = { url, known: new Map(), seen: new Set() };
            states.set(pid, current);
            queueMicrotask(() => {
              if (current !== states.get(pid)) return;
              connect(ctx, current, () => current === states.get(pid)).catch(() => {
                console.warn("[polystrata-efforts] Could not initialize effort discovery.");
              });
            });
          }
        }
        if (current) applyCatalog(editor, pid, current, names.get(pid));
      }
    });
    return () => {
      for (const current of states.values()) current.unsubscribe?.();
      states.clear();
    };
  },
};
