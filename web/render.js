// Turns data into DOM nodes. Model output is untrusted, so it only ever becomes text, never HTML.
import { diffLines, fold, counts } from './diff.js';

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

export function diff(before, after) {
  const all = diffLines(before, after);
  if (all.length && all.every(r => r.kind === 'same')) return el('pre', { className: 'diff' }, el('span', { className: 'gap' }, '  The contents do not change.\n'));
  const rows = fold(all);
  const marks = { same: ' ', add: '+', del: '-' };
  return el('pre', { className: 'diff' }, ...rows.map(r => r.kind === 'gap'
    ? el('span', { className: 'gap' }, `  ⋯ ${r.lines} unchanged ${r.lines === 1 ? 'line' : 'lines'}\n`)
    : el('span', { className: r.kind }, `${marks[r.kind]} ${r.text}\n`)));
}

const VERBS = {
  list_files: 'List', read_file: 'Read', search: 'Search', write_file: 'Write', edit_file: 'Update', delete_file: 'Delete',
  run_command: 'Run', run_js: 'RunJS', read_link: 'Open', todo: 'UpdateTodos', skill: 'Skill', agent: 'Task',
};
const subject = args => String(args.path ?? args.url ?? args.command ?? args.pattern ?? args.name ?? args.task ?? '').split('\n')[0].slice(0, 120);

export const toolTitle = (name, args) => `${VERBS[name] ?? name}(${subject(args)})`;

const lines = text => text ? text.replace(/\n$/, '').split('\n').length : 0;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The one line shown under a tool call.
export function toolSummary({ name, args, state, output }) {
  if (state === 'running') return 'Running…';
  if (state === 'asking') return 'Waiting for your approval';
  if (state === 'stopped') return 'Stopped';
  if (state === 'failed') return String(output ?? 'Failed').replace(/^Error: /, '').split('\n')[0].slice(0, 160);
  if (name === 'read_file') return `Read ${plural(lines(output), 'line')}`;
  if (name === 'write_file') return `Wrote ${plural(lines(args.content), 'line')}`;
  if (name === 'edit_file') {
    const { added, removed } = counts(diffLines(args.old ?? '', args.new ?? ''));
    return `Added ${plural(added, 'line')}, removed ${plural(removed, 'line')}`;
  }
  if (name === 'list_files') return `Found ${plural(lines(output), 'file')}`;
  if (name === 'search') return output === 'No matches' ? output : `Found ${plural(lines(output), 'match')}`.replace('matchs', 'matches');
  if (name === 'run_command' || name === 'run_js') return String(output ?? '').split('\n')[0].slice(0, 160) || 'Done';
  return 'Done';
}

function approval(entry, answer) {
  const { name, args } = entry;
  const what = args.command ?? args.code;
  const question = name === 'run_command' ? 'Run this command?' : name === 'run_js' ? 'Run this code?'
    : name === 'delete_file' ? `Delete ${args.path}?` : `${name === 'edit_file' ? 'Make this edit to' : 'Write'} ${args.path}?`;
  return el('div', { className: 'approval', role: 'group', 'aria-label': question },
    el('p', { className: 'question' }, question),
    what ? el('pre', {}, what) : diff(entry.before, entry.after),
    el('div', { className: 'actions' },
      el('button', { type: 'button', className: 'deny', onclick: () => answer(false) }, 'No, deny'),
      el('button', { type: 'button', className: 'primary allow', onclick: () => answer(true) }, 'Yes, allow')));
}

// One entry of the visible conversation. Entries are plain data so they can be stored.
export function entryNode(entry, { expanded = false, answer } = {}) {
  if (entry.kind === 'user') {
    const pics = entry.images?.length ? el('div', { className: 'pics' }, ...entry.images.map(src => el('img', { src, alt: 'Attached picture' }))) : null;
    return el('div', { className: 'entry user' }, pics, entry.text);
  }
  if (entry.kind === 'notice') return el('p', { className: `entry notice${entry.bad ? ' bad' : ''}` }, entry.text);
  const agent = entry.agent ? el('span', { className: 'agent' }, entry.agent) : null;
  if (entry.kind === 'text') {
    return el('div', { className: 'entry reply' }, el('span', { className: 'dot', 'aria-hidden': 'true' }, '⏺'),
      el('div', {}, agent, markdown(entry.text)));
  }
  const { args, state } = entry;
  const detail = entry.name === 'edit_file' ? diff(args.old, args.new)
    : args.content ?? args.code ? el('pre', {}, args.content ?? args.code) : null;
  const summary = toolSummary(entry);
  return el('div', { className: `entry tool ${state}` },
    el('details', { open: expanded },
      el('summary', {}, el('span', { className: 'dot', 'aria-hidden': 'true' }, '⏺'),
        el('span', { className: 'call' }, agent, el('strong', {}, VERBS[entry.name] ?? entry.name), `(${subject(args)})`),
        el('span', { className: 'result' }, el('span', { 'aria-hidden': 'true' }, '⎿ '), summary)),
      detail, entry.output && entry.output !== summary ? el('pre', {}, entry.output) : null),
    state === 'asking' && answer ? approval(entry, answer) : null);
}

export function steps(label, items) {
  const marks = { open: '☐', doing: '◼', done: '☒', failed: '✗' };
  const names = { open: 'to do', doing: 'in progress', done: 'done', failed: 'needs attention' };
  return [el('h3', {}, label), el('ul', { className: 'steps' }, ...items.map(i => el('li', { className: i.status },
    el('span', { className: 'mark', 'aria-hidden': 'true' }, marks[i.status]),
    el('span', {}, i.title ?? i.text, el('span', { className: 'sr' }, `, ${names[i.status]}`)))))];
}
