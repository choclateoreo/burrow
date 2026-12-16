// Turns data into DOM nodes. Model output is untrusted, so it only ever becomes text, never HTML.

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter(c => c !== null && c !== undefined));
  return node;
}

function inline(text) {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).filter(Boolean).map(part => {
    if (/^`.+`$/.test(part)) return el('code', {}, part.slice(1, -1));
    if (/^\*\*.+\*\*$/.test(part)) return el('strong', {}, part.slice(2, -2));
    return part;
  });
}

function codeBlock(lang, code) {
  const copy = el('button', { type: 'button', className: 'link', onclick: async () => {
    await navigator.clipboard.writeText(code);
    copy.textContent = 'Copied';
    setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
  } }, 'Copy');
  return el('figure', { className: 'code' }, el('figcaption', {}, lang || 'text', copy), el('pre', {}, el('code', {}, code)));
}

// Splits on ``` lines. An unclosed fence runs to the end, the normal state while a reply is still streaming.
function splitFences(text) {
  const parts = [{ lines: [] }];
  for (const line of text.split('\n')) {
    const code = parts.at(-1).lang !== undefined;
    if (!line.startsWith('```') || (code && line.trim() !== '```')) parts.at(-1).lines.push(line);
    else parts.push(code ? { lines: [] } : { lines: [], lang: line.slice(3).trim() });
  }
  return parts.map(({ lines, lang }) => ({ lang, text: lines.join('\n') }));
}

export function markdown(text) {
  const out = el('div', { className: 'md' });
  for (const part of splitFences(text)) {
    if (part.lang !== undefined) { out.append(codeBlock(part.lang, part.text)); continue; }
    for (const block of part.text.split(/\n{2,}/)) {
      const body = block.trim();
      if (!body) continue;
      const heading = /^#{1,6} (.+)$/.exec(body);
      out.append(heading ? el('p', { className: 'heading' }, ...inline(heading[1])) : el('p', {}, ...inline(body)));
    }
  }
  return out;
}

// A line diff of the changed middle: equal lines at both ends are folded away.
export function diff(before, after) {
  const a = before === null || before === undefined ? [] : before.split('\n');
  const b = after === null || after === undefined ? [] : after.split('\n');
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  const from = Math.max(0, start - 3);
  const tail = a.slice(a.length - end, a.length - end + 3);
  const line = (kind, mark) => text => el('span', { className: kind }, `${mark} ${text}\n`);
  return el('pre', { className: 'diff' },
    el('span', { className: 'note' }, `Line ${from + 1}\n`),
    ...a.slice(from, start).map(line('same', ' ')),
    ...a.slice(start, a.length - end).map(line('del', '-')),
    ...b.slice(start, b.length - end).map(line('add', '+')),
    ...tail.map(line('same', ' ')));
}

const VERBS = {
  list_files: 'List files', read_file: 'Read', search: 'Search', write_file: 'Write', edit_file: 'Edit', delete_file: 'Delete',
  run_command: 'Run', run_js: 'Run JavaScript', todo: 'Update the to-do list', skill: 'Use skill', agent: 'Ask a helper',
};
const STATES = { running: 'running', ok: 'done', failed: 'failed' };

export function toolTitle(name, args) {
  const detail = args.path ?? args.command ?? args.pattern ?? args.name ?? args.task ?? '';
  return `${VERBS[name] ?? name} ${detail.split('\n')[0].slice(0, 120)}`.trim();
}

// One entry of the visible conversation. Entries are plain data so they can be stored.
export function entryNode(entry) {
  if (entry.kind === 'user') return el('div', { className: 'user' }, entry.text);
  if (entry.kind === 'notice') return el('p', { className: `notice ${entry.bad ? 'bad' : ''}` }, entry.text);
  if (entry.kind === 'text') return el('div', { className: 'reply' }, entry.agent ? el('span', { className: 'agent' }, entry.agent) : null, markdown(entry.text));
  const state = STATES[entry.state] ?? 'stopped';
  const { args } = entry;
  const input = entry.name === 'edit_file' ? diff(args.old, args.new)
    : args.content ?? args.code ? el('pre', {}, args.content ?? args.code) : null;
  return el('details', { className: `tool ${state}` },
    el('summary', {}, entry.agent ? el('span', { className: 'agent' }, entry.agent) : null,
      el('span', { className: 'title' }, toolTitle(entry.name, args)), el('span', { className: 'state' }, state)),
    input, entry.output ? el('pre', {}, entry.output) : null);
}

export function steps(label, items) {
  const names = { open: 'to do', doing: 'in progress', done: 'done', failed: 'needs attention' };
  return [el('h3', {}, label), el('ol', { className: 'steps' }, ...items.map(i =>
    el('li', { className: i.status }, el('span', {}, i.title ?? i.text), el('span', { className: 'state' }, names[i.status]))))];
}
