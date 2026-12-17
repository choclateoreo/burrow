// The Plugins and Usage pages, and chat search.
import { el } from './render.js';
import { allSkills } from './dialogs.js';
import { usageRows, clearUsage } from './usage.js';

const $ = id => document.getElementById(id);
const page = $('plugins'), query = $('plugin-search');
// name, what it is, and how to tell from the model list that it is ready
const CONNECTORS = [
  ['Burrow cloud', 'Free shared models, nothing to set up', o => o.value.startsWith('cloud:')],
  ['Ollama', 'Models on this computer', o => o.value.startsWith('ollama:')],
  ['In this browser', 'Runs on your graphics chip', o => o.value.startsWith('browser:')],
  ...['OpenRouter', 'Groq', 'Gemini', 'Cerebras', 'Hugging Face'].map(name => [name, 'Your own API key', o => o.textContent.startsWith(`${name}:`)]),
];
let tab = 'all';

const item = (name, about, action, onclick) => el('li', {},
  el('span', { className: 'logo', 'aria-hidden': 'true' }, name[0].toUpperCase()),
  el('div', { className: 'grow' }, el('strong', {}, name), el('p', { className: 'note' }, about)),
  onclick ? el('button', { type: 'button', onclick }, action) : el('span', { className: 'note' }, action));

function draw() {
  const find = query.value.trim().toLowerCase();
  const section = (kind, title, rows) => {
    const found = rows.filter(([name, about]) => `${name} ${about}`.toLowerCase().includes(find));
    return (tab === 'all' || tab === kind) && found.length
      ? el('section', {}, el('h3', {}, title), el('ul', {}, ...found.map(row => item(...row)))) : null;
  };
  const options = [...$('model').options];
  const sections = [
    section('connectors', 'Connectors', CONNECTORS.map(([name, about, ready]) => options.some(ready)
      ? [name, about, 'Ready']
      : name === 'Burrow cloud' ? [name, about, 'Unreachable'] : [name, about, 'Set up', () => { page.close(); $('open-settings').click(); }])),
    section('skills', 'Skills', allSkills().map(s => [s.name, s.description, 'Use', () => {
      page.close();
      const input = $('input');
      input.value = `/${s.name} `;
      input.dispatchEvent(new Event('input'));
      input.focus();
    }])),
  ].filter(Boolean);
  $('plugin-list').replaceChildren(...(sections.length ? sections : [el('p', { className: 'note' }, 'Nothing matches.')]));
}

$('open-plugins').onclick = () => { query.value = ''; draw(); page.showModal(); };
$('plugins-close').onclick = () => page.close();
query.oninput = draw;
for (const button of page.querySelectorAll('[data-tab]')) button.onclick = () => {
  tab = button.dataset.tab;
  for (const other of page.querySelectorAll('[data-tab]')) other.setAttribute('aria-pressed', String(other === button));
  draw();
};
$('open-skills').addEventListener('click', () => page.close());

const drawUsage = () => $('usage-rows').replaceChildren(...usageRows().map(row => el('tr', {}, el('th', { scope: 'row' }, row.name),
  ...['input', 'output', 'today', 'total'].map(key => el('td', {}, (row.estimated && row[key] ? '~' : '') + row[key].toLocaleString())))));
$('open-usage').onclick = () => { drawUsage(); $('usage').showModal(); };
$('usage-close').onclick = () => $('usage').close();
$('usage-reset').onclick = () => { if (confirm('Set all token counts back to zero?')) { clearUsage(); drawUsage(); } };

// Search filters the chat list; the list is redrawn often, so filter again after each redraw.
const search = $('chat-search'), list = $('sessions');
const filter = () => {
  const find = search.hidden ? '' : search.value.trim().toLowerCase();
  for (const row of list.children) row.hidden = !row.textContent.toLowerCase().includes(find);
};
$('open-search').onclick = () => { search.hidden = !search.hidden; if (!search.hidden) search.focus(); filter(); };
search.oninput = filter;
new MutationObserver(filter).observe(list, { childList: true, subtree: true });

$('open-library').onclick = () => {
  if ($('side').hidden) $('toggle-side').click();
  $('tab-files').click();
};
