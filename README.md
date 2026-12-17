# Burrow

Burrow is a free coding agent for open-source models. You describe a change; it reads your
files, edits them, runs things, and checks the result. It runs in any browser, and as a desktop
app for Windows and macOS. There is no Burrow account and no Burrow server to sign up for.

## Works on any device

- **Phones and tablets:** open the website and use the cloud models. Nothing to download. Install it
  from the browser menu ("Add to Home screen").
- **Computers:** use the website or the desktop app. Run a model with Ollama, use a browser model on a
  graphics card, or use the cloud models. The desktop app works on any folder and runs shell commands.

## Download the desktop app

Get it from the [latest release](https://github.com/choclateoreo/burrow/releases/latest).

| Computer | File |
|---|---|
| Windows | `Burrow-Setup.exe` |
| Mac with an M-series chip | `Burrow-mac-arm64.dmg` |
| Older Mac with an Intel chip | `Burrow-mac-x64.dmg` |
| Phone, tablet, Chromebook or Linux | No file: open https://burrow-f3x.pages.dev/ or https://choclateoreo.github.io/burrow/ |

Burrow is not code-signed, so your computer warns that the publisher is unknown. Only continue if you downloaded it from this page.

- **Windows:** open the file. If "Windows protected your PC" appears, click **More info**, then **Run anyway**. It installs by itself, opens, and adds a desktop shortcut.
- **Mac:** open the `.dmg` and drag Burrow to Applications. Open it once and close the warning. Then go to **System Settings > Privacy & Security**, scroll down, and click **Open Anyway**.

## Choose a model

1. **Cloud (no setup for you).** If the owner has set up the cloud relay, free models appear
   under "Cloud". See the setup section below.
2. **In the browser.** Pick a browser model and it downloads once, then runs on your graphics card.
   It needs WebGPU and enough graphics memory. Small models are weaker.
3. **Ollama.** Install [Ollama](https://ollama.com) and run `ollama pull <model>` with a coding model
   that fits your memory. For the website, set `OLLAMA_ORIGINS` to the site's address and restart Ollama.
4. **An API.** Enter an OpenAI-compatible address and your own key in Settings. With OpenRouter,
   Burrow lists only the free models.

## Using the interface

- **Chats** on the left. Start several and they work at the same time. A dot shows which are working,
  waiting for your approval, finished or failed.
- **Side panel tabs:** Files, Changes (everything this chat changed), Preview (runs HTML) and Tasks.
- **Approvals** appear inside the chat with the diff or command.
- A short chime plays when a task finishes. Turn it off in Settings.
- **Pictures:** press +, paste or drop up to 4. Pick a model marked "sees pictures"; not in Workflow mode.
- **Links:** pages you link to (up to 3, starting with http) are opened through the relay before the model answers. Pages that need a
  login, block automatic readers or only work with JavaScript cannot be read. Private network addresses are refused.
- **Keys:** Esc stops, Ctrl+O shows all tool details, Alt+N new chat, Alt+M changes the permission mode,
  Alt+1 to Alt+4 open the side tabs.

## Effort levels

Effort sets how many steps the agent may take and how often it checks its own work.

| Level | Steps | Self-checks after edits | Good for |
|---|---|---|---|
| Low | 8 | 0 | Questions and one-line fixes |
| Medium | 20 | 0 | Most small changes |
| High | 40 | 1 | Changes across several files |
| Max | 80 | 2 | Hard problems |

## Permission modes

- **Ask first:** confirms every edit and every command.
- **Allow edits:** edits without asking, still confirms commands.
- **Allow everything:** never asks.
- **Plan only:** reads files and writes a plan. Changes nothing.

Edits show a before-and-after view before you approve them. Undo (`/undo`) restores the files the
agent changed in the last turn.

## Skills

A skill is a short set of instructions for one kind of job. Built in: `review`, `debug`, `test`,
`explain`, `refactor` and `init`. Write your own in the Skills dialog, or add a file named
`.burrow/skills/<name>/SKILL.md` to your project:

```markdown
---
name: changelog
description: Write a changelog entry for the latest change
---
Read CHANGELOG.md, then add one entry in the same style. Keep it under two lines.
```

Burrow also reads `AGENTS.md` or `CLAUDE.md` in your project for standing instructions.

## Workflow

For a bigger task, type `/workflow <task>` or turn on the Workflow button. A planner writes 2 to 8
steps. A fresh agent does each step in order, then a reviewer checks the result and sends problems
back for fixing. Each step starts with a clean memory, which helps small models.

## Persist

Persist and Workflow are separate modes: turning one on turns the other off. Each has its own glow around the prompt box, with a shooting star
crossing the chat now and then.

Turn on **Persist** to keep the AI working on a request. When it finishes, six picky reviewers, including a hacker who tries to break it and a coding expert, check
the work. The other four are grumpy, worried, disappointed and impatient. The AI fixes what they
find and they look again, until all six approve. It also stops when you press Esc, after 10 rounds, or
if two rounds in a row change no files. Use **Allow edits** to let it run without asking. It makes many
model requests, so free cloud models may hit their limits.

## Busy models

If a free cloud model is too busy, Burrow moves to the next best one and says so. If the limit is on
you rather than the model, it waits and carries on. When the free allowance for the day is used up,
every cloud model refuses until it resets.

## Commands

Type `/` above the message box to see them all: `/help`, `/workflow <task>`, `/clear` (new
conversation, files stay), `/compact` (summarise to free memory), `/undo`, `/effort <level>`,
`/mode <mode>` and `/skills`.

## Set up the cloud relay

The cloud models run through a small relay you deploy yourself. Visitors never see your key.

1. Import this repository in [Vercel](https://vercel.com).
2. In the Vercel project settings, add an environment variable named `OPENROUTER_API_KEY` (several keys: separate with commas) with your
   OpenRouter key. Put the key there only, never in the code.
3. Add an environment variable named `ALLOWED_ORIGINS` set to the origin of your website, such as
   `https://example.com`. Use a comma between several origins.
4. Deploy, then put `https://<project>.vercel.app/api` in `web/config.js` as `CLOUD_URL`, and publish
   the website again.

Limits of the shared cloud models:

- Only models whose ids end in `:free` are offered. Paid models are refused.
- The free quota belongs to your OpenRouter key and is shared by all visitors. When it runs out,
  visitors see a "busy or limit used up" message until it resets.
- The relay allows 15 requests per minute per visitor address. This count is kept in memory for each
  server instance, so it is not a strict global limit.
- Prompts and the files the agent reads are sent to the model provider, a third party, and are subject to its rules.

## Honest limits

- Open models make mistakes, small ones especially. Read the changes, and keep your project in Git.
- In the desktop app, file tools cannot leave the folder you pick, but **shell commands can**. They run
  with your user rights. Use "Allow everything" only where you accept that.
- A shell command is stopped after two minutes, so it cannot keep a dev server running.
- Browser models need WebGPU and enough graphics memory. Without them, use Ollama, an API, or the cloud.

## Development

`web/` has no build step. The desktop app is in `desktop/` (`npm install`, `npm start`, `npm run dist:win`).
Tests: `npm test` in `desktop/`. [ARCHITECTURE.md](ARCHITECTURE.md) explains how the parts fit together.

[MIT](LICENSE). The bundled WebLLM library is Apache 2.0; see `web/vendor/web-llm.LICENSE`.

## Shared Groq backup (site owner)

Add `GROQ_API_KEY` to the Vercel project and redeploy. When the free models cannot answer, the relay uses it
for short conversations. The key never reaches visitors.

## Accounts (site owner)

Add an Upstash Redis database to the Vercel project (**Storage** tab) and redeploy. Visitors can then save their
keys under a name and password. Keys are encrypted in the browser, so the server cannot read them.

## More free models with your own keys

Paste several keys into **Settings > API keys**, separated by commas. Burrow tells OpenRouter, Groq, Gemini,
Cerebras and Hugging Face keys apart by how they start, and sends each key only to its own service. When a
model reaches its limit, the next service takes over. Keys stay in your browser. Leave the API address as it
is. Each service has its own age rules (Gemini requires 18 or older), so read its terms before signing up.
