// Settings and skills dialogs, and what they store.
import { el } from './render.js';
import { BUILTIN_SKILLS, parseSkill } from './core.js';
import { saveAccount, loadAccount } from './sync.js';

const $ = id => document.getElementById(id);

export function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(`burrow.${key}`)) ?? fallback; } catch { return fallback; }
}
export function save(key, value) {
  localStorage.setItem(`burrow.${key}`, JSON.stringify(value));
}

// ---- Settings ----

// The stylesheet stops all motion on devices that ask for it, unless this is on.
export const applyMotion = () => document.documentElement.toggleAttribute('data-motion', load('motion', false));

const DEFAULTS = { ollamaUrl: 'http://localhost:11434', apiUrl: 'https://openrouter.ai/api/v1', apiKey: '' };
export const getSettings = () => ({ ...DEFAULTS, ...load('settings', {}) });

export function settingsDialog(onSave) {
  const dialog = $('settings');
  const keys = Object.keys(DEFAULTS);
  $('origin').textContent = location.origin;
  const open = () => {
    const now = getSettings();
    for (const key of keys) $(key).value = now[key];
    $('sound').checked = load('sound', true);
    $('motion').checked = load('motion', false);
    $('account-password').value = '';
    $('account-status').textContent = '';
    dialog.returnValue = '';
    dialog.showModal();
  };
  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'save') return;
    save('sound', $('sound').checked);
    save('motion', $('motion').checked);
    applyMotion();
    save('settings', Object.fromEntries(keys.map(key => [key, $(key).value.trim()])));
    onSave();
  });
  // Syncs what is typed in the form. Logging in only fills the form; Save keeps it on this device.
  async function account(work) {
    const buttons = [$('account-load'), $('account-save')];
    for (const b of buttons) b.disabled = true;
    $('account-status').textContent = 'Working…';
    try { $('account-status').textContent = await work($('account-name').value.trim().toLowerCase(), $('account-password').value); }
    catch (e) { $('account-status').textContent = e.message; }
    for (const b of buttons) b.disabled = false;
  }
  $('account-save').onclick = () => account(async (name, password) => {
    await saveAccount(name, password, { apiKey: $('apiKey').value.trim(), apiUrl: $('apiUrl').value.trim() });
    return 'Saved to your account.';
  });
  $('account-load').onclick = () => account(async (name, password) => {
    const found = await loadAccount(name, password);
    for (const key of ['apiKey', 'apiUrl']) if (typeof found[key] === 'string' && found[key]) $(key).value = found[key];
    return 'Keys filled in. Press Save to use them.';
  });
  $('settings-cancel').onclick = () => dialog.close();
  $('open-settings').onclick = open;
  $('open-account').onclick = () => { open(); $('account').open = true; $('account-name').focus(); };
  for (const button of document.querySelectorAll('[data-settings]')) button.onclick = open;
}

// ---- Skills ----

// Skills in the workspace come from whoever wrote the project, so they are labelled and never replace others.
export async function workspaceSkills(fs) {
  const found = [];
  const paths = (await fs.list().catch(() => [])).filter(p => /^\.burrow\/skills\/[^/]+\/SKILL\.md$/i.test(p));
  for (const path of paths.slice(0, 50)) {
    try { found.push({ ...parseSkill(await fs.read(path)), source: 'workspace' }); } catch { /* not a valid skill */ }
  }
  return found;
}

export function allSkills(fromWorkspace = []) {
  const byName = new Map();
  for (const skill of [...fromWorkspace, ...BUILTIN_SKILLS, ...load('skills', [])]) byName.set(skill.name, skill);
  return [...byName.values()];
}

export function skillsDialog({ getWorkspaceSkills, onUse }) {
  const form = $('skill-form');
  let editing = null;
  const mine = () => load('skills', []);
  const fail = message => { $('skill-error').textContent = message; };

  function edit(skill) {
    editing = skill?.name ?? null;
    $('skill-form-title').textContent = editing ? `Edit ${editing}` : 'New skill';
    $('skill-name').value = skill?.name ?? '';
    $('skill-desc').value = skill?.description ?? '';
    $('skill-body').value = skill?.body ?? '';
    form.hidden = false;
    fail('');
    $('skill-name').focus();
  }
  function store(skill) {
    save('skills', [...mine().filter(s => s.name !== skill.name && s.name !== editing), skill]);
    editing = null;
    form.hidden = true;
    render();
  }
  function render() {
    const own = new Set(mine().map(s => s.name));
    $('skill-list').replaceChildren(...allSkills(getWorkspaceSkills()).map(skill => {
      const source = own.has(skill.name) ? 'yours' : skill.source === 'workspace' ? 'from this workspace' : 'built in';
      const button = (text, onclick) => el('button', { type: 'button', className: 'link', 'aria-label': `${text} ${skill.name}`, onclick }, text);
      return el('li', {}, el('div', {}, el('strong', {}, `/${skill.name}`), ` ${skill.description} `, el('span', { className: 'note' }, `(${source})`)),
        el('div', {}, button('Use', () => { $('skills').close(); onUse(skill); }),
          button(own.has(skill.name) ? 'Edit' : 'Copy and edit', () => edit(skill)),
          own.has(skill.name) ? button('Delete', () => { save('skills', mine().filter(s => s.name !== skill.name)); render(); }) : null));
    }));
  }

  $('skill-new').onclick = () => edit(null);
  $('skill-cancel').onclick = () => { form.hidden = true; editing = null; };
  form.onsubmit = event => {
    event.preventDefault();
    store({ name: $('skill-name').value.trim(), description: $('skill-desc').value.trim(), body: $('skill-body').value.trim() });
  };
  $('skill-import').onchange = async event => {
    const [file] = event.target.files;
    event.target.value = ''; // lets the same file be chosen again
    try { editing = null; store(parseSkill(await file.text())); fail(''); } catch (e) { fail(`Could not import it: ${e.message}`); }
  };
  const open = () => { form.hidden = true; fail(''); render(); $('skills').showModal(); };
  $('open-skills').onclick = open;
  return open;
}
