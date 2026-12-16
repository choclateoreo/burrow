import { runAgent, compact, EFFORT, MODES } from './core.js';
import { runWorkflow } from './workflow.js';
import { stripThinking } from './protocol.js';
import { memoryWorkspace, folderWorkspace, desktopWorkspace, normalizePath } from './workspace.js';
import { el, entryNode, markdown, steps } from './render.js';
import { filesPanel } from './files.js';
import { load, save, confirmTool, settingsDialog, skillsDialog, workspaceSkills, allSkills } from './dialogs.js';
import { commandMenu } from './menu.js';
import { modelPicker } from './models.js';
import { RELEASE_URL, CLOUD_URL } from './config.js';

const $ = id => document.getElementById(id);
const setStatus = text => { $('status').textContent = text; };

let workspace = memoryWorkspace();
let messages = load('messages', []); // what the model sees
let log = load('log', []);           // what the person sees
let projectSkills = [];
let controller = null;               // set while the agent is working
let undoable = new Map();            // path -> { before, after } for the latest turn

const picker = modelPicker(setStatus);
const files = filesPanel(() => workspace);

// ---- Conversation ----

const atBottom = () => $('scroll').scrollHeight - $('scroll').scrollTop - $('scroll').clientHeight < 80;
function append(node) {
  const follow = atBottom();
  $('log').append(node);
  if (follow) $('scroll').scrollTop = $('scroll').scrollHeight;
  return node;
}
function addEntry(entry) {
  log.push(entry);
  $('empty').hidden = true;
  return append(entryNode(entry));
}
const notice = (text, bad = false) => addEntry({ kind: 'notice', text, bad });

function persist() {
  try {
    save('messages', messages);
    // Long outputs are only needed by the model, so the visible copy is shortened.
    save('log', log.slice(-300).map(e => e.output?.length > 2000 ? { ...e, output: `${e.output.slice(0, 2000)}\n[shortened]` } : e));
  } catch { setStatus('Browser storage is full, so this conversation will not be remembered. Use /compact or /clear.'); }
}

function clear() {
  messages = []; log = []; undoable = new Map();
  $('log').replaceChildren();
  $('plan').replaceChildren(); $('todo').replaceChildren();
  $('progress').hidden = true;
  $('empty').hidden = false;
  persist();
}

// Shows streamed text right away. Half-written tool calls are announced instead of shown.
function liveReply() {
  let raw = '', node = null, queued = false;
  const draw = () => {
    queued = false;
    if (!raw) return;
    const seen = stripThinking(raw);
    const call = seen.lastIndexOf('<tool name="');
    setStatus(!seen ? 'Thinking' : call >= 0 ? `Preparing ${/<tool name="(\w*)/.exec(seen.slice(call))[1].replace('_', ' ')}` : 'Answering');
    const text = seen.split('<tool name="')[0].trim();
    if (!text) return;
    const follow = atBottom();
    node ??= append(el('div', { className: 'reply live' }));
    node.replaceChildren(markdown(text));
    if (follow) $('scroll').scrollTop = $('scroll').scrollHeight;
  };
  return {
    add(text) { raw += text; if (!queued) { queued = true; requestAnimationFrame(draw); } },
    end() { raw = ''; node?.remove(); node = null; },
  };
}

function eventHandler(live) {
  const open = new Map();
  return e => {
    if (e.type === 'delta') live.add(e.text);
    else if (e.type === 'message') { live.end(); if (e.text) addEntry({ kind: 'text', text: e.text, agent: e.agent }); }
    else if (e.type === 'notice') notice(e.text);
    else if (e.type === 'tool') {
      const entry = { kind: 'tool', name: e.name, args: e.args, agent: e.agent, state: 'running' };
      open.set(e.id, { entry, node: addEntry(entry) });
      setStatus('Working');
    } else if (e.type === 'result') {
      const { entry, node } = open.get(e.id);
      Object.assign(entry, { state: e.ok ? 'ok' : 'failed', output: e.text });
      node.replaceWith(entryNode(entry));
      if (['write_file', 'edit_file', 'delete_file', 'run_command'].includes(entry.name) && !$('files').hidden) files.refresh();
      setStatus('Waiting for the model');
    } else if (e.type === 'plan' || (e.type === 'todo' && !e.agent)) {
      $('progress').hidden = false;
      $(e.type).replaceChildren(...steps(e.type === 'plan' ? 'Workflow' : 'To do', e.type === 'plan' ? e.steps : e.items));
    }
  };
}

// Remembers what each file held before this turn, so /undo can restore it.
function recording(fs) {
  const change = async (path, after, action) => {
    path = normalizePath(path); // ./a and a are the same file
    const before = undoable.has(path) ? undoable.get(path).before : await fs.read(path).catch(() => null);
    await action();
    undoable.set(path, { before, after });
  };
  return { ...fs, // methods that use `this` keep working because they are called on fs
    list: () => fs.list(), read: path => fs.read(path),
    write: (path, text) => change(path, text, () => fs.write(path, text)),
    remove: path => change(path, null, () => fs.remove(path)) };
}

async function undo() {
  if (!undoable.size) return notice('There is nothing to undo.');
  const restored = [], skipped = [];
  for (const [path, { before, after }] of undoable) {
    const now = await workspace.read(path).catch(() => null);
    if (now !== after) { skipped.push(path); continue; } // someone else changed it since
    if (before === null) { if (now !== null) await workspace.remove(path); } else await workspace.write(path, before);
    restored.push(path);
  }
  undoable = new Map();
  notice(`Restored: ${restored.join(', ') || 'nothing'}.${skipped.length ? ` Left alone because they changed since: ${skipped.join(', ')}.` : ''} Effects of commands are not undone.`);
  if (restored.length) messages.push({ role: 'user', content: `I undid your last changes to: ${restored.join(', ')}. Read them again before editing.` }, { role: 'assistant', content: 'Understood.' });
  files.refresh();
}

// Runs one job with the stop button active. Whatever happens, the page ends up usable again.
async function busy(job) {
  if (controller) return;
  controller = new AbortController();
  $('stop').hidden = false; $('send').hidden = true;
  const live = liveReply();
  try {
    const llm = await picker.ensure(controller.signal);
    setStatus('Waiting for the model');
    await job(llm, controller.signal, eventHandler(live));
    setStatus('');
  } catch (e) {
    setStatus('');
    if (controller.signal.aborted) notice('Stopped.');
    else notice(e.message || String(e), true);
  } finally {
    live.end();
    for (const entry of log) if (entry.state === 'running') entry.state = 'stopped';
    controller = null;
    $('stop').hidden = true; $('send').hidden = false;
    persist();
  }
}

function work(prompt, shown, workflow) {
  return busy(async (llm, signal, onEvent) => {
    addEntry({ kind: 'user', text: shown });
    $('input').value = '';
    $('progress').hidden = true; $('plan').replaceChildren(); $('todo').replaceChildren();
    undoable = new Map();
    projectSkills = await workspaceSkills(workspace);
    const options = {
      llm, signal, onEvent, messages, fs: recording(workspace), skills: allSkills(projectSkills),
      effort: $('effort').value, mode: $('mode').value, confirm: request => confirmTool(request, signal),
    };
    messages.push({ role: 'user', content: prompt });
    if (!workflow) return void await runAgent(options);
    const context = messages.length > 1 ? (await compact({ llm, messages: messages.slice(0, -1), signal }))[0].content : '';
    const { text } = await runWorkflow({ ...options, task: context ? `${prompt}\n\n${context}` : prompt });
    messages.push({ role: 'assistant', content: text });
    addEntry({ kind: 'text', text });
  });
}

// ---- Commands ----

const COMMANDS = {
  help: ['Show what you can type', () => notice(`${menuItems().map(i => `/${i.name}  ${i.description}`).join('\n')}`)],
  workflow: ['Split a big task between several agents', task => task ? work(task, `/workflow ${task}`, true) : notice('Describe the task after /workflow.')],
  clear: ['Start a new conversation; files stay', () => clear()],
  compact: ['Shorten the conversation the model has to remember', () => messages.length
    ? busy(async (llm, signal) => { messages = await compact({ llm, messages, signal }); notice('The conversation was summarised.'); })
    : notice('There is nothing to shorten yet.')],
  undo: ['Restore the files changed in the last turn', undo],
  effort: [`Set the effort: ${Object.keys(EFFORT).join(', ')}`, value => choose('effort', value)],
  mode: [`Set permissions: ${MODES.join(', ')}`, value => choose('mode', value)],
  skills: ['See, add and edit skills', () => openSkills()],
};

const menuItems = () => [
  ...Object.entries(COMMANDS).map(([name, [description]]) => ({ name, description })),
  ...allSkills(projectSkills).filter(s => !Object.hasOwn(COMMANDS, s.name)),
];

function choose(id, value) {
  const option = [...$(id).options].find(o => o.value === value);
  if (!option) return notice(`Choose one of: ${[...$(id).options].map(o => o.value).join(', ')}.`);
  $(id).value = value;
  save(id, value);
  notice(`${id === 'mode' ? 'Permissions' : 'Effort'}: ${option.textContent}.`);
}

async function submit() {
  const text = $('input').value.trim();
  if (!text || controller) return;
  const [, name, rest] = /^\/([\w-]+)\s*([\s\S]*)$/.exec(text) ?? [];
  const workflow = $('workflow').getAttribute('aria-pressed') === 'true';
  if (!name) return work(text, text, workflow);
  if (Object.hasOwn(COMMANDS, name)) {
    if (name !== 'workflow') $('input').value = ''; // a workflow keeps its text until the model is ready
    await COMMANDS[name][1](rest.trim());
    return persist();
  }
  const skill = allSkills(projectSkills).find(s => s.name === name);
  if (!skill) return notice(`There is no command or skill called /${name}. Type / to see them all.`);
  return work(`Follow this skill.\n\n${skill.body}\n\nRequest: ${rest || 'apply it to this workspace'}`, text, workflow);
}

// ---- Start ----

function fill(id, options, fallback) {
  $(id).replaceChildren(...options.map(([value, label]) => el('option', { value }, label)));
  const saved = load(id, fallback);
  $(id).value = options.some(([value]) => value === saved) ? saved : fallback;
  $(id).addEventListener('change', () => save(id, $(id).value));
}
fill('effort', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['max', 'Max']], 'medium');
fill('mode', [['ask', 'Ask first'], ['edits', 'Allow edits'], ['auto', 'Allow everything'], ['plan', 'Plan only']], 'ask');

const openSkills = skillsDialog({ getWorkspaceSkills: () => projectSkills, onUse: skill => { $('input').value = `/${skill.name} `; $('input').focus(); } });
settingsDialog(() => refreshModels());

const menuKey = commandMenu($('input'), $('commands'), menuItems);
$('input').addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (menuKey(event)) return event.preventDefault(); // else Enter adds a line and Tab leaves the box
  // On a touch keyboard Enter is the only way to add a line; Send is right there.
  if (event.key === 'Enter' && !event.shiftKey && !matchMedia('(pointer: coarse)').matches) { event.preventDefault(); submit(); }
});
$('composer').onsubmit = event => { event.preventDefault(); submit(); };
$('stop').onclick = () => controller?.abort();
$('workflow').onclick = () => $('workflow').setAttribute('aria-pressed', $('workflow').getAttribute('aria-pressed') !== 'true');

const STARTERS = [
  'Build a tip calculator as one HTML page, with large buttons that work on a phone',
  'Write a function that parses CSV with quoted fields, and test it',
  '/workflow Build a small to-do app with HTML, CSS and JavaScript files that remembers its items',
];
$('starters').append(...STARTERS.map(text => el('li', {}, el('button', { type: 'button', className: 'link', onclick: () => { $('input').value = text; $('input').focus(); } }, text))));

async function switchWorkspace(next, name) {
  workspace = next;
  $('ws-name').textContent = name;
  undoable = new Map();
  files.reset();
  projectSkills = await workspaceSkills(workspace);
  files.refresh();
}
$('open-folder').hidden = !window.burrow && !window.showDirectoryPicker;
$('open-folder').onclick = async () => {
  if (controller) return setStatus('Stop the current work before changing folders.');
  try {
    if (window.burrow) {
      const path = await window.burrow.pickFolder();
      if (path) await switchWorkspace(desktopWorkspace(), path);
    } else {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      await switchWorkspace(folderWorkspace(handle), handle.name);
    }
  } catch (e) { if (e.name !== 'AbortError') setStatus(e.message); }
};

for (const node of document.querySelectorAll('[data-cloud]')) node.hidden = !CLOUD_URL;
// Windows has one file, so link it directly. A Mac does not reveal its chip, so people choose on the release page.
const isPhone = /Android|iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
$('download').hidden = !RELEASE_URL || !!window.burrow || isPhone;
$('download').href = /Windows/.test(navigator.userAgent) ? `${RELEASE_URL}/download/Burrow-Setup.exe` : RELEASE_URL;

const refreshModels = () => picker.refresh().catch(e => setStatus(e.message));
addEventListener('beforeunload', event => { if (controller) event.preventDefault(); });

for (const entry of log) append(entryNode(entry));
$('empty').hidden = log.length > 0;
$('scroll').scrollTop = $('scroll').scrollHeight;
refreshModels();
workspaceSkills(workspace).then(found => { projectSkills = found; });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
