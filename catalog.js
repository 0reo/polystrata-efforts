// Config provider IDs this plugin decorates: the direct PolyStrata gateway and
// a llama-swap proxy serving the same models. Adjust to your opencode config.
export const providerIDs = ["polystrata", "llama-swap"];

// The models endpoint is public. Never forward chat credentials or URL parameters.
export function modelsURL(baseURL) {
  if (typeof baseURL !== "string" || !URL.canParse(baseURL)) return;
  const url = new URL(baseURL);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
  url.search = url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "") + "/models";
  return url.href;
}

function efforts(card, previous) {
  if (
    card.supports_reasoning === false || card.reasoning === false || card.reasoning?.supported === false ||
    card.capabilities?.reasoning === false
  ) return [];
  const values = card.supported_reasoning_efforts ?? card.reasoning?.supported_efforts ??
    card.reasoning_effort?.supported_efforts;
  if (Array.isArray(values)) {
    // Preserve the gateway's ordering, including future tiers. "default" means no variant.
    const names = values.filter((v) => typeof v === "string").map((v) => v.trim());
    return [...new Set(names.filter((v) => /^[a-z\d][a-z\d._-]{0,63}$/i.test(v) && v !== "default"))];
  }
  const status = card.status?.value ?? card.status;
  if (["unloaded", "loading", "unloading", "sleeping"].includes(status)) return previous;
}

function modalities(values) {
  if (!Array.isArray(values)) return;
  const allowed = values.filter((v) => ["text", "image", "audio", "video", "pdf"].includes(v));
  if (allowed.length) return [...new Set(allowed)];
}

function limit(...values) {
  return values.find((value) => Number.isSafeInteger(value) && value > 0);
}

// A partial or malformed response must never evict a working inventory.
export function inventory(payload, remembered) {
  if (!Array.isArray(payload?.data) || payload.has_more) throw new Error("Incomplete model list");
  const result = new Map();
  for (const row of payload.data) {
    const id = row?.id;
    if (typeof id !== "string" || !id.trim() || result.has(id) || id.includes("#")) {
      throw new Error("Invalid model list");
    }
    const output = modalities(row.architecture?.output_modalities);
    if (output && !output.includes("text")) continue;
    result.set(id, {
      efforts: efforts(row, remembered.get(id) ?? remembered.get(row.alias_of)),
      base: typeof row.alias_of === "string" && row.alias_of ? row.alias_of : id,
      input: modalities(row.architecture?.input_modalities),
      output,
      context: limit(row.context_length, row.max_model_len, row.max_context_length, row.meta?.n_ctx),
      completion: limit(row.max_completion_tokens, row.max_output_tokens),
    });
  }
  return result;
}

// Only store the tiers, keyed by the exact served ID. A removed model loses its history.
export function remember(models) {
  const known = new Map();
  for (const [id, card] of models) {
    if (card.efforts !== undefined) known.set(id, card.efforts);
  }
  return known;
}

export function restore(value) {
  const known = new Map();
  if (!Array.isArray(value)) return known;
  for (const pair of value) {
    if (!Array.isArray(pair) || typeof pair[0] !== "string" || !Array.isArray(pair[1])) continue;
    const clean = efforts({ supported_reasoning_efforts: pair[1] });
    if (clean.length === pair[1].length) known.set(pair[0], clean);
  }
  return known;
}

// Match complete base IDs, never arbitrary prefixes or shared parameter counts.
// Keep editions and fine-tunes distinct; only drop known packaging suffixes.
function baseID(id) {
  return id.split("/").pop().toLowerCase()
    .replace(/:[\w.-]+$/, "")
    .replace(/\.gguf$/, "")
    .replace(/(?:-(?:qat|ud|gsq|rco|imatrix))*(?:-|\.)((?:iq|q)[1-8](?:_[a-z0-9]+)*|bf16|fp16|f16|f32)$/, "")
    .replace(/-it$/, "");
}

function toggleModels(editor) {
  const result = new Set();
  for (const { provider, models } of editor.provider.list()) {
    if (providerIDs.includes(provider.id)) continue;
    for (const model of models.values()) {
      const variants = model.variants;
      if (variants?.length !== 2) continue;
      const hasToggle = (id, enabled) =>
        variants.some((v) =>
          v.id === id && (v.body?.chat_template_kwargs?.enable_thinking === enabled ||
            v.settings?.reasoning?.enabled === enabled || v.settings?.enableThinking === enabled)
        );
      if (hasToggle("none", false) && hasToggle("thinking", true)) result.add(baseID(model.id));
    }
  }
  return result;
}

function thinkingToggle() {
  return [false, true].map((enabled) => ({
    id: enabled ? "thinking" : "none",
    body: { chat_template_kwargs: { enable_thinking: enabled } },
  }));
}

export function applyCatalog(editor, pid, { models, known, seen }, names) {
  const source = editor.provider.get(pid);
  if (!source || source.provider.activation === "disabled") return;
  let toggles;
  const existing = new Map(editor.list(pid).map((model) => [model.id, model]));
  if (models) {
    for (const [id, model] of existing) {
      if (models.has(id) || model.modelID !== id || !model.enabled) continue;
      // On a hot reload native discovery may still hold a raw ID absent from
      // both our current snapshot and the discovery plugin's older cache.
      const raw = model.name === id && model.time?.released === 0 && !model.variants?.length &&
        model.capabilities.input.length === 1 && model.capabilities.input[0] === "text";
      if (raw || seen.has(id) || names.has(id)) editor.remove(pid, id);
    }
  }
  // During an outage only decorate existing entries. New models can appear between
  // native refreshes; OpenCode creates their normal defaults through editor.update.
  for (const id of (models ?? existing).keys()) {
    const current = existing.get(id);
    if (current && (!current.enabled || current.modelID !== id)) continue;
    if (!current && (source.models.has(id) || (!existing.size && source.provider.activation !== "enabled"))) {
      continue;
    }
    const card = models?.get(id);
    const tiers = card ? card.efforts : known.get(id);
    if (!card && !tiers) continue;
    if (!tiers) toggles ??= toggleModels(editor);
    editor.update(pid, id, (draft) => {
      if (names.get(id) && draft.name === id) draft.name = names.get(id);
      if (card?.input) draft.capabilities.input = [...card.input];
      if (card?.output) draft.capabilities.output = [...card.output];
      if (card?.context) draft.limit.context = card.context;
      if (card?.completion || card?.context) {
        draft.limit.output = Math.min(card.completion ?? draft.limit.output, draft.limit.context);
      }
      if (tiers) {
        draft.variants = tiers.map((id) => ({ id, settings: { reasoningEffort: id } }));
      } else if (toggles.has(baseID(card.base))) {
        // PolyStrata accepts a template toggle, not the literal effort "thinking".
        draft.variants = thinkingToggle();
      }
    });
  }
}
