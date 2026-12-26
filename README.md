# PolyStrata effort discovery

This local OpenCode V2 server plugin supplies variants to OpenChamber for the
`polystrata` provider. The global plugin list loads `./local/polystrata-efforts`
after `opencode-models-discovery`. Keep the folder in place. There are no model
IDs to maintain and no separate service to run.

The plugin reads the configured provider's public model list when the catalog
opens and every 30 seconds while the location is active. It uses metadata GETs
only, without sending chat credentials or following redirects. If the provider
requires authentication for metadata in the future, this reader will need to be
updated. It never requests a model switch.

OpenCode builds the provider inventory before applying model transforms. This
plugin keeps the discovery plugin's display names and applies the gateway's
limits, modalities and effort choices at the model stage. It uses, in order:

1. The model's advertised efforts. A loaded model can supply additional
   information through `/props` when the list omits its levels. Named efforts
   map to `settings.reasoningEffort`, including `none`.
2. For an unloaded preset, its last advertised list in OpenCode's plugin
   storage, keyed by gateway URL and model ID. Explicit empty lists clear the
   choices. A successful inventory that drops an ID removes its stored levels.
3. For a model with no declared levels, a matching OpenCode source model with
   a confirmed `none`/`thinking` toggle. Known packaging suffixes are stripped
   for this lookup only. The two choices set `chat_template_kwargs.enable_thinking`.
   Matching another provider never copies its request settings or headers.

A completely unknown model may need to be loaded once before it reports its
controls. Failed requests retain the previous inventory. The original model
ID and the provider's default effort stay unchanged.

## Verification and removal

Run `npm test`, `npm run lint` and `npm run build` here with Node, Deno and Bun
installed. The tests use fixtures and a loopback HTTP server. The code has no
external runtime dependencies. Verified with OpenCode 2.6.7 and
opencode-models-discovery 2.7.0.

Removing the `./local/polystrata-efforts` entry from the global plugin list
disables this companion. Provider definitions and the discovery plugin are
independent of that entry.
