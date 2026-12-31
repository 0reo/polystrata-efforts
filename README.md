# PolyStrata Efforts

An OpenCode V2 server plugin that puts each PolyStrata model's reasoning
options in OpenChamber's **Thinking** menu. New models and changes to their
levels appear automatically. There are no per-model entries to maintain.

The plugin runs inside OpenCode with no external runtime dependencies.
`opencode-models-discovery` is optional. If installed, it can supply readable
model names and additional metadata.

## Install

Install on the machine running the OpenCode server. The plugin decorates the
providers whose config ID is `polystrata` or `llama-swap`; if your config uses
other IDs, list them in `providerIDs` in `catalog.js`. The server must be able
to read the provider's model list without authentication. Keep native OpenAI
discovery enabled. If the provider already exists, keep its existing settings.
A minimal example for a new installation:

```json
{
  "providers": {
    "polystrata": {
      "name": "PolyStrata",
      "package": "aisdk:@ai-sdk/openai-compatible",
      "settings": { "baseURL": "http://localhost:8696/v1" },
      "discovery": { "format": "openai" },
      "models": {}
    }
  }
}
```

Use your gateway's base URL. Choose **one** of these installation methods:

- **Automatic discovery:** Place the plugin directory, including `package.json`,
  `index.js`, and `catalog.js`, in `~/.config/opencode/plugins/polystrata-efforts/`.
  OpenCode discovers it there without a `plugins` entry.
- **Development checkout:** Keep the repository in `~/development/polystrata-efforts`.
  Link it into the config directory as shown below, then add
  `"./local/polystrata-efforts"` to the existing `plugins` array in
  `~/.config/opencode/opencode.json`. If using `opencode-models-discovery`,
  put this entry after it so the plugin can preserve its display names.

```sh
mkdir -p ~/.config/opencode/local
ln -s "$HOME/development/polystrata-efforts" ~/.config/opencode/local/polystrata-efforts
```

The example uses the default Linux config directory. Adjust it if your server
uses a different [OpenCode configuration directory](https://opencode.ai/docs/plugins).
The link points to the working tree, so edits to the checkout affect the installed plugin.

## Verify in OpenChamber

Select a PolyStrata model and open **Thinking** next to its name. For example,
a gateway advertising `none`, `low`, `medium`, `high`, and `xhigh` will show
those choices alongside **Default**. Default leaves the effort unspecified.
Selecting `none` explicitly requests that level.

The first catalog request can return before discovery finishes. If the
choices are missing immediately after startup, allow one refresh cycle and
reopen the menu.

## How discovery works

The plugin reads `<baseURL>/models` when a catalog opens and every 30 seconds
while active. It applies changes after provider discovery, preserves model IDs,
and updates input types and limits from gateway metadata. Failed refreshes
keep the last successful inventory in memory.

1. **Advertised levels:** `supported_reasoning_efforts` and equivalent nested
   fields become OpenCode variants. Each selection maps to `reasoning_effort`
   in the outgoing request. An explicit empty list clears the choices.
2. **Loaded model:** If levels are missing, the plugin can query `/props` with
   `autoload=false`. It checks the returned model identity and caches matching
   properties for five minutes.
3. **Unloaded model:** OpenCode plugin storage remembers previously advertised
   levels by gateway URL and model ID across restarts. Removing a model from
   a successful inventory clears its saved levels.
4. **Inferred toggle:** When no levels are available, the plugin looks for a
   matching base model in OpenCode's catalog after stripping known packaging
   suffixes. A matching on/off control yields `none` and `thinking`, sent as
   `chat_template_kwargs.enable_thinking`. This is an inference; the local
   template may behave differently. Gateway declarations take priority.

An unknown model may need to load once before it reports its controls.
Discovery never requests a model switch, follows redirects, or forwards chat
credentials. If choices are missing, check that the provider ID is correct
and that the OpenCode server can read the public model list.

**Through llama-swap:** discovery uses the same endpoints. llama-swap lists the
configured models with a `status` each, renders capabilities it discovered from
a running model's upstream as `reasoning.supported_efforts`, and proxies
`/props` only to running models — an `autoload=false` request for a model that
is not running is refused with 409 instead of starting it, so the loaded-model
lookup never causes a load. Levels still come only from what the server
declares; a model whose server declares none shows no choices.

## Development

`index.js` handles polling, storage, and OpenCode hooks. `catalog.js` parses
model metadata and applies variants. Tests use fixtures and a loopback server.
Run these checks from the repository root with recent Node.js, npm, Deno,
and Bun installed:

```sh
npm test       # Node.js regression tests
npm run lint   # Deno lint
npm run build  # Check that Bun can bundle the plugin
```

Tested with OpenCode 2.6.7 both standalone and with
`opencode-models-discovery` 2.7.0. The Thinking menu was verified in
OpenChamber 2.11.2.

## Uninstall

For automatic discovery, move the plugin folder outside `plugins/`.
For a development checkout, remove its `plugins` entry and unlink
`~/.config/opencode/local/polystrata-efforts`. Keep the repository and
provider configuration if you plan to use them again.
