// Runs one parsed tool call against a workspace, after checking the permission mode.
import { TOOLS } from './protocol.js';

export const MODES = ['ask', 'edits', 'auto', 'plan'];
const MAX_RESULT = 12000;

const clip = text => text.length <= MAX_RESULT ? text
  : `${text.slice(0, MAX_RESULT)}\n[cut: ${text.length - MAX_RESULT} more characters. Use search to find a specific part.]`;

export function availableTools({ fs, mode, isSubagent, skills, reviewOnly, noTools }) {
  if (noTools) return [];
  return Object.keys(TOOLS).filter(name => {
    if (mode === 'plan' && TOOLS[name].kind !== 'read') return false;
    if (reviewOnly && TOOLS[name].kind === 'edit') return false;
    if (name === 'run_command') return !!fs.run;
    if (name === 'run_js') return !!fs.runJs;
    if (name === 'agent') return !isSubagent;
    if (name === 'skill') return skills.length > 0;
    return true;
  });
}

function needsConfirm(kind, mode) {
  if (kind === 'read' || mode === 'auto') return false;
  return kind === 'run' || mode !== 'edits';
}

const readOrNull = (fs, path) => fs.read(path).catch(() => null);

// Chats share one workspace and can run at once, so checking a file and writing it must not interleave.
let writing = Promise.resolve();
function commit(fs, path, before, action) {
  const run = writing.then(async () => {
    if (await readOrNull(fs, path) !== before) throw new Error(`${path} changed since it was read. Read it again.`);
    await action();
  });
  writing = run.catch(() => {});
  return run;
}

// Works out what an edit would do before anyone is asked to approve it.
async function prepareEdit(name, args, fs) {
  if (name === 'write_file') {
    // An existing file that cannot be read must not be silently replaced. Every backend says "no such file" when it is missing.
    const before = await fs.read(args.path).catch(e => { if (/no such file/i.test(e.message)) return null; throw e; });
    return { before, after: args.content };
  }
  const before = await fs.read(args.path);
  if (name === 'delete_file') return { before, after: null };
  if (!args.old && !before.trim()) return { before, after: args.new }; // small models often "edit" an empty file
  if (!args.old) throw new Error('<old> is empty. Use write_file to create a file.');
  // Models write \n; files on Windows may use \r\n.
  const crlf = before.includes('\r\n') && !args.old.includes('\r');
  const [old, next] = crlf ? [args.old, args.new].map(s => s.replace(/\r?\n/g, '\r\n')) : [args.old, args.new];
  const at = before.indexOf(old);
  if (at < 0) throw new Error('<old> was not found. Read the file again and copy the text exactly.');
  if (before.indexOf(old, at + 1) >= 0) throw new Error('<old> matches more than one place. Include more surrounding lines.');
  return { before, after: before.slice(0, at) + next + before.slice(at + old.length) };
}

async function search(pattern, fs) {
  let regex;
  try { regex = new RegExp(pattern, 'i'); } catch { throw new Error('Not a valid regular expression'); }
  const hits = [];
  for (const path of await fs.list()) {
    const text = await readOrNull(fs, path);
    if (text === null || text.includes('\0')) continue;
    for (const [i, line] of text.split('\n').entries()) {
      // Very long lines are minified code, where a careless pattern could hang the page.
      if (line.length < 2000 && regex.test(line)) hits.push(`${path}:${i + 1}: ${line.trim().slice(0, 200)}`);
      if (hits.length >= 100) return hits.join('\n') + '\n[stopped at 100 matches]';
    }
  }
  return hits.join('\n') || 'No matches';
}

const MARKS = { ' ': 'open', '~': 'doing', x: 'done', X: 'done' };
export const parseTodo = text => [...text.matchAll(/^\s*(?:[-*]\s*)?\[([ ~xX])\]\s*(.+)$/gm)]
  .map(m => ({ status: MARKS[m[1]], text: m[2].trim() }));

// ctx: { fs, mode, skills, signal, confirm, onEvent, changed:Set, runSubagent, isSubagent }
export async function runTool({ name, args }, ctx) {
  const { fs, mode, skills, signal, confirm, changed } = ctx;
  if (!availableTools(ctx).includes(name)) {
    throw new Error(mode === 'plan' && TOOLS[name].kind !== 'read'
      ? 'Plan mode is read-only. Describe the change instead of making it.' : `${name} is not available here`);
  }
  const { kind } = TOOLS[name];
  const edit = kind === 'edit' ? await prepareEdit(name, args, fs) : {};
  signal?.throwIfAborted();
  const allowed = !needsConfirm(kind, mode) || await confirm({ tool: name, args, ...edit });
  signal?.throwIfAborted();
  if (!allowed) {
    throw new Error('The user denied this. Do not repeat it; ask what they want or take another approach.');
  }
  switch (name) {
    case 'list_files': return clip((await fs.list()).join('\n') || 'The workspace is empty');
    case 'read_file': return clip(await fs.read(args.path) || '(empty file)');
    case 'search': return search(args.pattern, fs);
    case 'run_command': return clip(await fs.run(args.command, signal));
    case 'run_js': return clip(await fs.runJs(args.code));
    case 'agent': return clip(await ctx.runSubagent(args.task));
    case 'delete_file':
      await commit(fs, args.path, edit.before, () => fs.remove(args.path));
      changed.add(args.path);
      return 'Deleted';
    case 'write_file': case 'edit_file':
      await commit(fs, args.path, edit.before, () => fs.write(args.path, edit.after));
      changed.add(args.path);
      return 'Saved';
    case 'todo': {
      const items = parseTodo(args.items);
      if (!items.length) throw new Error('Write one item per line, such as: [ ] add the form');
      ctx.onEvent({ type: 'todo', items });
      return 'Noted';
    }
    case 'skill': {
      const skill = skills.find(s => s.name === args.name.trim());
      if (!skill) throw new Error(`No such skill. Available: ${skills.map(s => s.name).join(', ')}`);
      return skill.body;
    }
  }
}
