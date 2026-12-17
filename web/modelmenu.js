// One button for model and effort. The two <select>s stay the source of truth; this only draws them.
import { el } from './render.js';

const $ = id => document.getElementById(id);
const NOTES = { low: 'Quick answers', medium: 'Recommended', high: 'Checks its own changes', max: 'Most thorough, slowest' };
const model = $('model'), effort = $('effort'), button = $('pick'), menu = $('pick-menu'), sub = $('effort-menu');

const nameOf = select => select.selectedOptions[0]?.textContent.split(', ')[0] ?? '';
const label = () => {
  button.replaceChildren(el('span', { className: 'name' }, nameOf(model).replace(/ \(.*\)$/, '')),
    el('span', { className: 'note' }, nameOf(effort).replace(/ effort$/, '')));
};

function row(option, select, hint, number) {
  const chosen = option.value === select.value;
  return el('button', {
    type: 'button', className: 'item', 'aria-pressed': String(chosen),
    onclick: () => {
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      menu.hidePopover();
    },
  }, el('span', { className: 'name' }, option.textContent.replace(/ effort$/, '')), hint ? el('span', { className: 'badge' }, hint) : null,
  el('span', { className: 'grow' }), el('span', { className: 'note' }, chosen ? '✓' : number ?? ''));
}

function draw() {
  let n = 0;
  const groups = [...model.children].map(group => el('div', { role: 'group', 'aria-label': group.label ?? '' },
    group.label ? el('p', { className: 'head' }, group.label) : null,
    ...[...(group.tagName === 'OPTGROUP' ? group.children : [group])].map(o => row(o, model, 'vision' in o.dataset ? 'sees pictures' : '', ++n <= 9 ? String(n) : ''))));
  const more = el('button', { type: 'button', className: 'item effort', 'aria-expanded': 'false' }, el('span', {}, 'Effort'),
    el('span', { className: 'grow' }), el('span', { className: 'note' }, `${nameOf(effort).replace(/ effort$/, '')} ›`));
  more.onclick = () => { sub.hidden = !sub.hidden; more.setAttribute('aria-expanded', String(!sub.hidden)); };
  sub.hidden = true;
  sub.replaceChildren(el('p', { className: 'head' }, 'Higher effort is more thorough, but slower and uses limits faster.'),
    ...[...effort.options].map(o => row(o, effort, NOTES[o.value])));
  menu.replaceChildren(el('div', { className: 'list' }, ...groups), more, sub);
}

menu.addEventListener('beforetoggle', event => { if (event.newState === 'open') draw(); });
menu.addEventListener('toggle', event => {
  button.setAttribute('aria-expanded', String(event.newState === 'open'));
  if (event.newState !== 'open') return;
  const at = button.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(at.left, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.bottom = `${innerHeight - at.top + 6}px`;
  menu.querySelector('[aria-pressed="true"]')?.focus();
});
menu.addEventListener('keydown', event => {
  if (/^[1-9]$/.test(event.key)) menu.querySelectorAll('.list .item')[event.key - 1]?.click();
  if (event.key === 'Escape') event.stopPropagation(); // closes the menu only, not the running chat
});

// The selects are also changed by code (switching chats, listing models), which fires no event.
for (const select of [model, effort]) {
  const { get, set } = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  Object.defineProperty(select, 'value', { get() { return get.call(this); }, set(v) { set.call(this, v); label(); } });
  select.addEventListener('change', label);
  new MutationObserver(label).observe(select, { childList: true, subtree: true });
}
label();
