// Wires the chats, the runner and the screen together.
import { imageInput, takeImages, hasImages } from './images.js';
import { EFFORT, MODES } from './core.js';
import { memoryWorkspace, folderWorkspace, desktopWorkspace } from './workspace.js';
import { el } from './render.js';
import { load, save, settingsDialog, skillsDialog, workspaceSkills, allSkills, applyMotion } from './dialogs.js';
applyMotion();
import { commandMenu } from './menu.js';
import { modelPicker } from './models.js';
import { newSession, loadSessions, indexedBackend } from './sessions.js';
import { createRunner } from './run.js';
import { chatView, drawSessions } from './view.js';
import { sidePanes, TABS } from './panes.js';
import { unlockSound, ping } from './sound.js';
import { RELEASE_URL, CLOUD_URL } from './config.js';

const $ = id => document.getElementById(id);
const setStatus = text => { $('status').textContent = text; };

let workspace = memoryWorkspace();
let projectSkills = [];
let sessions = [];
let current = newSession();
let backend = indexedBackend();
const drafts = new Map(); // chat id -> text typed but not sent

const picker = modelPicker(setStatus);
imageInput(setStatus);
const panes = sidePanes(() => workspace, () => current);
const runner = createRunner({
  getFs: () => workspace,
  getSkills: async fs => allSkills(projectSkills = await workspaceSkills(fs)),
  makeLLM: (session, signal, report) => picker.ensure(session.model, signal, report),
  save: async session => { if (sessions.includes(session) && session.log.length) await backend.put(session); },
  notify,
});
const view = chatView({ answer: runner.answer, getRun: runner.state });

const listSessions = () => drawSessions(sessions, {
  current, getRun: runner.state, select, remove,
  rename: (session, title) => {
    session.title = title;
    $('sessions').replaceChildren();
    listSessions();
    if (session === current) $('title').textContent = title || 'New chat';
    if (session.log.length) backend.put(session).catch(() => setStatus('The name could not be saved.'));
  },
});

function notify(session, event) {
  const visible = session === current;
  if (event.type === 'end') {
    session.unread = !visible;
    if (!event.stopped && load('sound', true)) ping(event.ok);
  }
  if (['start', 'end', 'approval', 'add'].includes(event.type)) listSessions();
  if (!visible) return;
  if (event.type === 'add') view.add(event.entry);
  else if (event.type === 'change') {
    view.change(event.entry);
    if (event.entry.state === 'ok') panes.refresh();
  } else if (event.type === 'stream') view.stream();
  else if (event.type === 'status') view.status();
  else if (event.type === 'progress') { view.progress(); panes.refresh(); }
  else if (event.type === 'approval') view.controls();
  else if (event.type === 'start') view.controls();
  else if (event.type === 'end') { view.end(); panes.refresh(); }
}

// ---- Chats ----

function select(session) {
  drafts.set(current.id, $('input').value);
  current = session;
  current.unread = false;
  $('input').value = drafts.get(current.id) ?? '';
  grow();
  $('mode').value = current.mode;
  $('effort').value = current.effort;
  paintMode();
  picker.choose(current.model);
  view.show(current);
  listSessions();
  panes.refresh();
  closeDrawer();
}

function create() {
  let session = sessions.find(s => !s.log.length && !runner.state(s.id));
  if (!session) {
    session = newSession({ model: $('model').value, mode: load('mode', 'ask'), effort: load('effort', 'medium') });
    sessions.unshift(session);
  }
  select(session);
  $('input').focus();
}

async function remove(session) {
  runner.stop(session.id);
  sessions.splice(sessions.indexOf(session), 1);
  drafts.delete(session.id);
  await backend.delete(session.id).catch(() => setStatus('The chat could not be deleted from storage.'));
  if (session !== current) return listSessions();
  if (sessions.length) select(sessions[0]); else create();
}

// ---- Sending and commands ----

const note = (text, bad) => { runner.notice(current, text, bad); backend.put(current).catch(() => {}); };

function work(prompt, shown, workflow) {
  if (hasImages() && workflow) return setStatus('Pictures work in normal chats. Turn Workflow off, or remove them.');
  if (hasImages() && !picker.sees()) return setStatus('This model cannot see pictures. Pick one marked "sees pictures", or remove them.');
  current.model = $('model').value;
  $('input').value = '';
  grow();
  return runner.send(current, { prompt, shown, workflow, persist: current.persist, images: takeImages() });
}

const COMMANDS = {
  help: ['Show what you can type', () => note(menuItems().map(i => `/${i.name}  ${i.description}`).join('\n'))],
  workflow: ['Split a big task between several agents', task => task ? work(task, `/workflow ${task}`, true) : note('Describe the task after /workflow.')],
  new: ['Start another chat; this one keeps going', () => create()],
  clear: ['Empty this chat; files stay', () => {
    if (runner.state(current.id)) return note('Stop this chat before clearing it.');
    Object.assign(current, newSession(), { id: current.id, model: current.model, mode: current.mode, effort: current.effort });
    backend.delete(current.id).catch(() => {});
    view.show(current); listSessions(); panes.refresh();
  }],
  compact: ['Shorten the conversation the model has to remember', () => {
    if (!current.messages.length) return note('There is nothing to shorten yet.');
    current.model = $('model').value;
    return runner.shorten(current);
  }],
  undo: ['Restore the files this chat changed in its last turn', async () => { await runner.undo(current); panes.refresh(); }],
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
  if (!option) return note(`Choose one of: ${[...$(id).options].map(o => o.value).join(', ')}.`);
  $(id).value = value;
  $(id).dispatchEvent(new Event('change'));
  note(`${id === 'mode' ? 'Permissions' : 'Effort'}: ${option.textContent}.`);
}

async function submit() {
  const text = $('input').value.trim() || (hasImages() ? 'Look at this picture.' : '');
  if (!text) return;
  unlockSound();
  const [, name, rest] = /^\/([\w-]+)\s*([\s\S]*)$/.exec(text) ?? [];
  const busy = runner.state(current.id);
  if (name && Object.hasOwn(COMMANDS, name)) {
    if (busy && ['workflow', 'compact'].includes(name)) return setStatus('This chat is still working.');
    if (name !== 'workflow') { $('input').value = ''; grow(); }
    return COMMANDS[name][1](rest.trim());
  }
  if (busy) return setStatus('This chat is still working. Press Esc to stop it, or start a new chat.');
  if (!name) return work(text, text, current.workflow);
  const skill = allSkills(projectSkills).find(s => s.name === name);
  if (!skill) return note(`There is no command or skill called /${name}. Type / to see them all.`);
  return work(`Follow this skill.\n\n${skill.body}\n\nRequest: ${rest || 'apply it to this workspace'}`, text, current.workflow);
}

// ---- Page ----

const narrow = matchMedia('(max-width: 799.98px)');

function sidebar(open) {
  $('app').classList.toggle('closed', !open);
  $('shade').hidden = !(open && narrow.matches);
  $('toggle-sidebar').setAttribute('aria-expanded', open);
  // A hidden drawer must not be reachable with Tab.
  $('sidebar').inert = !open;
}
function closeDrawer() { if (narrow.matches) sidebar(false); }

function grow() {
  $('input').style.height = 'auto';
  $('input').style.height = `${$('input').scrollHeight}px`;
}

function fill(id, options) {
  $(id).replaceChildren(...options.map(([value, label]) => el('option', { value }, label)));
  $(id).addEventListener('change', () => { current[id] = $(id).value; save(id, $(id).value); });
}
fill('effort', [['low', 'Low effort'], ['medium', 'Medium effort'], ['high', 'High effort'], ['max', 'Max effort']]);
fill('mode', [['ask', 'Ask first'], ['edits', 'Allow edits'], ['plan', 'Plan only'], ['auto', 'Allow everything']]);
$('model').addEventListener('change', () => { current.model = $('model').value; });

const openSkills = skillsDialog({
  getWorkspaceSkills: () => projectSkills,
  onUse: skill => { $('input').value = `/${skill.name} `; closeDrawer(); $('input').focus(); },
});
const refreshModels = () => picker.refresh().then(() => picker.choose(current.model)).catch(e => setStatus(e.message));
settingsDialog(refreshModels);

const menuKey = commandMenu($('input'), $('commands'), menuItems);
$('input').addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (menuKey(event)) { event.stopPropagation(); return event.preventDefault(); } // else Enter adds a line and Tab leaves the box
  // On a touch keyboard Enter is the only way to add a line; Send is right there.
  if (event.key === 'Enter' && !event.shiftKey && !matchMedia('(pointer: coarse)').matches) { event.preventDefault(); submit(); }
});
$('input').addEventListener('input', grow);
$('composer').onsubmit = event => { event.preventDefault(); submit(); };
$('stop').onclick = () => runner.stop(current.id);
$('progress').onclick = () => panes.select('tasks');
// Workflow and Persist are two different ways to work, so turning one on turns the other off.
function setMode(name) {
  current.workflow = name === 'workflow' && !current.workflow;
  current.persist = name === 'persist' && !current.persist;
  paintMode();
  const still = !load('motion', false) && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (still && (current.workflow || current.persist)) setStatus('Animations are off on this device. Settings can turn them on.');
}
// The chosen mode shows on its button and, through data-mode, in the prompt box glow and the sky behind the chat.
function paintMode() {
  $('workflow').setAttribute('aria-pressed', !!current.workflow);
  $('persist').setAttribute('aria-pressed', !!current.persist);
  $('app').dataset.mode = current.workflow ? 'workflow' : current.persist ? 'persist' : '';
}
$('workflow').onclick = () => setMode('workflow');
$('persist').onclick = () => setMode('persist');
$('new-chat').onclick = create;
$('toggle-sidebar').onclick = () => {
  const open = $('app').classList.contains('closed');
  sidebar(open);
  if (!narrow.matches) save('sidebar', open);
};
$('shade').onclick = closeDrawer;
narrow.onchange = () => sidebar(!narrow.matches && load('sidebar', true));

addEventListener('keydown', event => {
  if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
  const altOnly = event.altKey && !event.ctrlKey && !event.metaKey; // AltGr arrives as Ctrl+Alt
  if (event.key === 'Escape') {
    if (narrow.matches && !$('app').classList.contains('closed')) closeDrawer();
    else runner.stop(current.id);
  } else if (event.ctrlKey && event.key.toLowerCase() === 'o') {
    setStatus(view.toggleExpanded() ? 'Showing all tool details' : 'Tool details folded');
  } else if (altOnly && event.code === 'KeyN') create();
  else if (altOnly && event.code === 'KeyM') {
    const next = MODES.filter(m => m !== 'auto'); // never cycle into "allow everything" by accident
    $('mode').value = next[(next.indexOf($('mode').value) + 1) % next.length];
    $('mode').dispatchEvent(new Event('change'));
    setStatus(`Permissions: ${$('mode').selectedOptions[0].textContent}`);
  } else if (altOnly && /^Digit[1-4]$/.test(event.code)) panes.select(TABS[event.code.at(-1) - 1]);
  else return;
  event.preventDefault();
});

const STARTERS = [
  'Build a tip calculator as one HTML page, with large buttons that work on a phone',
  'Write a function that parses CSV with quoted fields, and test it',
  '/workflow Build a small to-do app with HTML, CSS and JavaScript files that remembers its items',
];
$('starters').append(...STARTERS.map(text => el('li', {}, el('button', {
  type: 'button', onclick: () => { $('input').value = text; grow(); $('input').focus(); },
}, text))));

async function switchWorkspace(next, name) {
  workspace = next;
  $('ws-name').textContent = name;
  // Remembered file contents belong to the old folder.
  for (const session of sessions) { session.original = new Map(); session.undo = new Map(); }
  projectSkills = await workspaceSkills(workspace);
  panes.reset();
}
$('open-folder').hidden = !window.burrow && !window.showDirectoryPicker;
$('open-folder').onclick = async () => {
  if (runner.running()) return setStatus('Stop all chats before changing folders.');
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

addEventListener('beforeunload', event => { if (runner.running()) event.preventDefault(); });

// The single conversation of earlier versions, kept in localStorage.
const legacy = {
  read: () => ({ messages: load('messages', []), log: load('log', []) }),
  clear: () => { localStorage.removeItem('burrow.messages'); localStorage.removeItem('burrow.log'); },
};

sidebar(!narrow.matches && load('sidebar', true));
panes.toggle(panes.open);
try {
  sessions = await loadSessions(backend, legacy);
} catch {
  backend = { put: async () => {}, delete: async () => {} };
  setStatus('This browser will not store chats, so they last until the page is closed.');
}
if (sessions.length) select(sessions[0]); else create();
refreshModels();
workspaceSkills(workspace).then(found => { projectSkills = found; });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
