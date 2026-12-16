// The "/" autocomplete above the message box.
import { el } from './render.js';

export function commandMenu(input, list, getItems) {
  let items = [], active = 0;
  const close = () => {
    list.hidden = true;
    input.removeAttribute('aria-activedescendant');
  };
  const accept = item => {
    input.value = `/${item.name} `;
    close();
    input.focus();
  };
  list.addEventListener('mousedown', e => e.preventDefault()); // keeps the focus in the input until the click
  function draw() {
    list.replaceChildren(...items.map((item, i) => el('li', {
      id: `command-${i}`, role: 'option', 'aria-selected': String(i === active),
      onclick: () => accept(item),
    }, el('strong', {}, `/${item.name}`), ` ${item.description}`)));
    list.hidden = !items.length;
    if (!items.length) return close();
    input.setAttribute('aria-activedescendant', `command-${active}`);
    list.children[active].scrollIntoView({ block: 'nearest' });
  }
  input.addEventListener('input', () => {
    const typed = /^\/([\w-]*)$/.exec(input.value)?.[1];
    items = typed === undefined ? [] : getItems().filter(i => i.name.startsWith(typed.toLowerCase()));
    active = 0;
    draw();
  });
  input.addEventListener('blur', close);
  // Returns true when the key was used by the menu.
  return event => {
    if (list.hidden) return false;
    if (event.key === 'ArrowDown') active = (active + 1) % items.length;
    else if (event.key === 'ArrowUp') active = (active + items.length - 1) % items.length;
    else if (event.key === 'Escape') { close(); return true; }
    else if (event.key === 'Tab' || event.key === 'Enter') {
      // A fully typed command should run on the first Enter.
      if (event.key === 'Enter' && input.value === `/${items[active].name}`) { close(); return false; }
      accept(items[active]);
      return true;
    } else return false;
    draw();
    return true;
  };
}
