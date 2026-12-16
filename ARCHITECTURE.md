# Burrow

A free coding agent for open-source models. One static web app (`web/`, no build step, no account),
the same files wrapped in Electron (`desktop/`) with real file and shell access, and a small
serverless relay (`relay/`, served from `api/`) that gives visitors free cloud models without
exposing the owner's key. Plain ES modules, no framework, no runtime dependencies.

## Layout

| Path | Holds |
|---|---|
| `web/protocol.js` | Tool table, plain-text tool-call parser, `<think>` stripping, skill parser. No DOM. |
| `web/tools.js` | Permission modes, runs one tool call, edit preview, search, output clipping. No DOM. |
| `web/core.js` | Agent loop (`runAgent`), effort levels, context fitting, `compact`. No DOM. |
| `web/skills.js` | Built-in skills (`review`, `debug`, `test`, `explain`, `refactor`, `init`). |
| `web/workflow.js` | Planner, workers, reviewer and fix rounds (`runWorkflow`). No DOM. |
| `web/providers.js` | Model backends: cloud relay, WebLLM, Ollama, OpenAI-compatible API. No DOM. |
| `web/models.js` | Model picker: lists models, remembers the choice, loads browser models on demand. |
| `web/workspace.js` | File backends (IndexedDB, folder handle, desktop bridge) and the sandboxed JS runner. |
| `web/files.js` | Files side panel: tree, viewer, save, HTML preview with inlined assets. |
| `web/render.js` | DOM helpers, safe markdown, diff view, tool entry and step rendering. |
| `web/dialogs.js` | Confirm dialog, settings dialog, skills dialog, workspace skill loading. |
| `web/menu.js` | The `/` autocomplete above the message box. |
| `web/app.js` | Wiring: chat log, commands, submit, undo, workspace switching, start-up. |
| `web/index.html`, `style.css`, `sandbox.html` | Markup, styles, and the opaque-origin page that runs JavaScript. |
| `web/config.js` | `RELEASE_URL` and `CLOUD_URL`. Empty values hide the matching feature. |
| `web/sw.js` | Service worker: network first, cached copy only when offline. Skips `/api/`. |
| `web/manifest.webmanifest` | Install metadata (standalone display). |
| `web/vendor/web-llm.js` | Vendored `@mlc-ai/web-llm` (never load scripts from a CDN). |
| `relay/relay.js` | Relay logic: origin check, rate limit, request cleaning, OpenRouter proxy. |
| `api/chat/completions.js`, `api/models.js` | Vercel function entry points that re-export `relay/relay.js`. |
| `desktop/main.js`, `preload.cjs`, `files.js` | Electron shell, IPC bridge, and the folder-confined file and shell functions. |
| `desktop/files.test.js` | `node --test` for the desktop file functions. |
| `.github/workflows/` | `pages.yml` (website), `release.yml` (tag `v*` builds Windows, macOS and Linux installers). |

Tests: `npm test` in `desktop/` covers the desktop file functions. There are no tests yet for `web/`.

## Contract: protocol.js

```js
TOOLS = { name: { kind:'read'|'edit'|'run', params:[...], help } }
parseToolCalls(text) -> {calls:[{name,args}], error?: string, prose: string}
stripThinking(text), cutInventedResults(text)
parseSkill(markdown) -> {name, description, body}   // throws on bad input
```

Tool calls are plain text, so every open model can use them, with or without native tool calling:

```
<tool name="write_file">
<path>src/a.js</path>
<content>
...raw, unescaped...
</content>
</tool>
```

The last parameter ends at the block's final closing tag, so file content may contain tag-like text.
The exception is `</tool>` followed by a line that starts a known tool: that is reported as a forgotten closing tag.
A block with a missing or unclosed parameter is reported back to the model as an error.

## Tools

| Tool | Kind | Notes |
|---|---|---|
| `list_files` | read | |
| `read_file(path)` | read | |
| `search(pattern)` | read | Case-insensitive regex across files, at most 100 matches. |
| `todo(items)` | read | Lines `[ ]` open, `[~]` doing, `[x]` done. |
| `skill(name)` | read | Loads a skill body. Only when skills exist. |
| `agent(task)` | read | Subagent with fresh context. Not available to subagents. |
| `write_file(path, content)` | edit | Creates or replaces a file. |
| `edit_file(path, old, new)` | edit | `old` must match exactly one place. CRLF files are handled. |
| `delete_file(path)` | edit | |
| `run_command(command)` | run | Only when the workspace has `run` (desktop). |
| `run_js(code)` | run | Only when the workspace has `runJs`. Sandboxed, no network, 10 s. |

Results return as a user message: `<result tool="read_file">...</result>`. Output over 12000
characters is cut and the model is told to search instead.

## Permission modes (tools.js)

| Mode | Reads | Edits | Commands and run_js |
|---|---|---|---|
| `ask` | free | asks | asks |
| `edits` | free | free | asks |
| `auto` | free | free | free |
| `plan` | free | blocked | blocked |

`reviewOnly` (used by the workflow reviewer) also blocks edits. Edits show a diff before approval.

## Contract: core.js

```js
EFFORT = { low:{steps:8,maxTokens:4096,verify:0,fixRounds:0},
           medium:{steps:20,maxTokens:8192,verify:0,fixRounds:1},
           high:{steps:40,maxTokens:8192,verify:1,fixRounds:2},
           max:{steps:80,maxTokens:8192,verify:2,fixRounds:3} }
runAgent({llm, fs, messages, effort, mode, skills, signal, confirm, onEvent, role?, isSubagent?, reviewOnly?})
  -> {text, changed:string[], incomplete?}
compact({llm, messages, signal}) -> messages
fitContext(messages, budget, task) -> messages   // copy; stored conversation is never changed
```

- `llm = { contextTokens, stream({messages, maxTokens, effort, signal, onDelta, onFinish}) -> Promise<string> }`.
  `onFinish(reason)` gets `length` when the reply was cut off; the agent then asks the model to continue.
  Abort rejects with an AbortError. `runAgent` mutates `messages` (without the system prompt) so the caller can persist them.
- `fs = { list(), read(path), write(path,text), remove(path), blob(path), run?(command, signal), runJs?(code), runLabel }`.
  Paths are relative with `/`. `read` throws "no such file" if missing, and refuses files that are not UTF-8.
- `confirm({tool, args, before?, after?}) -> Promise<boolean>`.
- `onEvent(e)`: `delta{text}`, `message{text}`, `tool{id,name,args}`, `result{id,ok,text}`,
  `todo{items}`, `plan{steps}`, `notice{text}`. Subagent events carry `agent`.
- Context: the system prompt includes the tool list, rules, skill names, and the first 4000 characters of
  `AGENTS.md` or `CLAUDE.md`. Old tool results are dropped first when the budget is exceeded.
- Loop ends when the model answers without a tool call. If files changed, it runs `verify` self-check
  rounds first. Six failed steps in a row stop the run. Hitting the step limit stops it with `incomplete`.

## Workflow (workflow.js)

`/workflow <task>` (or the Workflow toggle) runs `runWorkflow`:

1. Planner subagent in plan mode returns 2 to 8 numbered steps (`parsePlan`, at most 12 kept).
   If no steps parse, the whole task runs as one step.
2. One fresh-context worker per step, in order, because steps share files and local models answer one request at a time.
   Each worker gets the overall task, the full plan, and short reports from earlier steps.
3. Reviewer subagent (review-only) answers `APPROVED` or `PROBLEMS:`.
4. Fix rounds, up to `fixRounds` for the effort level. Each round is a worker that fixes what the reviewer listed.

The workflow reports progress as `plan{steps}` events. It reports `incomplete` if any step or the final review fails.

## Providers (providers.js)

```js
listModels(settings) -> Promise<[{id, label, provider, size?, contextTokens?}]> // .errors = {cloud?, ollama?, api?}
createLLM(model, settings, onProgress) -> Promise<llm>
settings = { ollamaUrl, apiUrl, apiKey }
```

| provider | Source | Notes |
|---|---|---|
| `cloud` | `CLOUD_URL` (the relay) | Listed only when `CLOUD_URL` is set. Gets its own settings with no key. Only `:free` models are listed. |
| `browser` | WebLLM in this browser | Qwen2.5-Coder 0.5B, 1.5B and 7B (q4f16 build, q4f32 fallback). Needs WebGPU. Weights cached by the browser. |
| `ollama` | `<ollamaUrl>/api/tags` and `/api/chat` | Context is `min(model context, 16384)`, passed as `num_ctx`. |
| `api` | Any OpenAI-compatible URL with the user's key | Default OpenRouter. With OpenRouter only `:free` models are listed, and the key is not sent unless set. |

Settings live in `localStorage` under `burrow.settings`. Stored settings are never sent to the relay.

## Models (models.js)

The picker groups models as Cloud, Ollama, API, and In this browser. It hides browser models when the
browser has no WebGPU. It prefers the saved choice, then a local Ollama coder, then the first available
provider in the order ollama, cloud, api. A browser model loads only when chosen (the Load button).

## Workspace (workspace.js, desktop/files.js)

```js
memoryWorkspace() -> fs      // IndexedDB database 'burrow-files'; default on the website
folderWorkspace(handle) -> fs // File System Access API (Chrome and Edge)
desktopWorkspace() -> fs     // window.burrow, the Windows app's folder
runJsSandboxed(code) -> Promise<string> // opaque-origin iframe and worker, no network, 10 s limit
```

- `normalizePath` turns `./a` and `a` into the same path.
- Folder listing skips `node_modules`, `.git`, `dist`, `build` and similar, at most 5000 files; reads over 5 MB fail.
- Workspace skills are read from `.burrow/skills/<name>/SKILL.md`, at most 50.

## Desktop bridge (desktop/)

`window.burrow = { pickFolder(), list(), read(p), readBytes(p), write(p,text), remove(p), run(command), stop() }` via `preload.cjs`.
`main.js` registers each IPC handler to accept calls only from the app's own main frame. The main process
owns the chosen root and rejects any path that resolves outside it, symlinks included (`files.js`).
Pages load from `app://burrow/` through a custom protocol. Navigation elsewhere is blocked. External
https links open in the system browser. Permission requests are denied except `clipboard-sanitized-write`.
`contextIsolation` and `sandbox` stay on. Commands run in the chosen folder with a 120 s timeout and 100 KB output cap.

## Render, files, dialogs, menu (web/)

- `render.js`: `el()` builds DOM nodes. `markdown()` escapes text and never uses `innerHTML`. `diff()` shows
  before and after. `entryNode()` and `steps()` draw the chat log and plan.
- `files.js`: side panel with tree, viewer and save. HTML previews inline local assets and run in a
  `sandbox="allow-scripts"` iframe with no same-origin access.
- `dialogs.js`: confirm dialog (Escape or stop denies), settings (Ollama URL, API URL, key), and the skills
  dialog (list, import, create, edit). `load()` and `save()` wrap `localStorage`.
- `menu.js`: the `/` autocomplete. Arrow keys, Tab or Enter accept, Escape closes.

## App (app.js)

- Modes and effort are `<select>` controls filled from `EFFORT` and the mode list. Both persist.
- Commands: `/help`, `/workflow`, `/clear`, `/compact`, `/undo`, `/effort`, `/mode`, `/skills`. Any skill name also works as a command.
- Every file write or delete during a turn is recorded, so `/undo` restores them. A file changed by someone else since is left alone.
- Conversation and log persist in `localStorage`. The log keeps 300 entries, and long outputs are shortened for storage.
- Only one job runs at a time. The stop button aborts it.
- Start-up registers `sw.js` on https only. The Open folder button is hidden unless the desktop bridge or the File System Access API exists.

## Config and service worker

- `web/config.js`: `RELEASE_URL` (download link, hidden when empty or in the app) and `CLOUD_URL` (relay address, hidden when empty).
- `web/sw.js`: network first with cache fallback for same-origin GET requests. It never caches `/api/` requests.

## Cloud relay (relay/relay.js, api/)

Deployed as Vercel functions. `api/chat/completions.js` exports `POST` and `OPTIONS`; `api/models.js` exports `GET` and `OPTIONS`.

- Env: `OPENROUTER_API_KEY` (required, server only), `ALLOWED_ORIGINS` (comma-separated extra origins; `app://burrow` is always allowed).
- Origin check: requests with no Origin or the same origin pass. Other origins must be in the list, or get 403.
- `GET /models`: lists OpenRouter models ending in `:free`, cached 600 s at the edge.
- `POST /chat/completions`: body capped at 400 KB. Only `:free` models pass. Only known fields are forwarded, `max_tokens` is capped at 8192, and `reasoning.effort` is kept only for low, medium and high. Responses stream through.
- Rate limit: 15 requests per minute per IP, counted in memory per instance (a shortcut: a shared store is needed for a strict limit).
- Upstream 429 becomes a "busy or shared limit used up" message. Upstream errors are logged server-side, not returned.

## Security rules

Model output is untrusted: render with `textContent` or DOM nodes, never `innerHTML`. Strict CSP with
`script-src 'self' 'wasm-unsafe-eval'`. Previews use `sandbox="allow-scripts"` with no same-origin. The relay never
returns the owner's key or upstream error text to visitors.
