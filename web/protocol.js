// The plain-text tool protocol. It works with any model, with or without native tool calling.

// Parameters in the order they are documented to the model. `kind` decides what the permission mode allows.
export const TOOLS = {
  list_files: { kind: 'read', params: [], help: 'list every file' },
  read_file: { kind: 'read', params: ['path'], help: 'read one file' },
  search: { kind: 'read', params: ['pattern'], help: 'find lines matching a regular expression in all files' },
  write_file: { kind: 'edit', params: ['path', 'content'], help: 'create or fully replace a file' },
  edit_file: { kind: 'edit', params: ['path', 'old', 'new'], help: 'replace text; old must match exactly one place' },
  delete_file: { kind: 'edit', params: ['path'], help: 'delete a file' },
  run_command: { kind: 'run', params: ['command'], help: 'run a command in the project folder' },
  run_js: { kind: 'run', params: ['code'], help: 'run JavaScript in a sandbox without files or network; returns console output' },
  read_link: { kind: 'read', params: ['url'], help: 'read a web page the user gave a link to, or one linked from a page you read' },
  todo: { kind: 'read', params: ['items'], help: 'track a multi-step task, one line each: [ ] open, [~] doing, [x] done' },
  skill: { kind: 'read', params: ['name'], help: 'load the instructions of a skill' },
  agent: { kind: 'read', params: ['task'], help: 'give a self-contained task to a helper with fresh memory' },
};

const OPEN = /<tool name="([^"]*)">/g;
const trimOne = s => s.replace(/^\r?\n/, '').replace(/\r?\n$/, '');

const blankBlocks = text => text.replace(/<tool name="[^"]*">[\s\S]*?(?:<\/tool>|$)/g, m => ' '.repeat(m.length));

// Reasoning may mention tools without meaning to call them, so it is removed before parsing.
// Think tags after the first real tool call may be file content, so they stay.
export function stripThinking(text) {
  while (/<think(?:ing)?>|<tool name="/.exec(text)?.[0].startsWith('<think')) {
    text = text.replace(/<think(ing)?>[\s\S]*?(<\/think(ing)?>|$)/, '');
  }
  // Some models send only the closing tag.
  const orphan = /<\/think(ing)?>/.exec(blankBlocks(text));
  return (orphan ? text.slice(orphan.index + orphan[0].length) : text).trimStart();
}

// Models sometimes invent the tool's answer. Everything from that point on is fiction.
// Only outside a tool block: a file may legitimately contain "<result".
export function cutInventedResults(text) {
  const at = blankBlocks(text).search(/^<result[ >]/m);
  return at < 0 ? text : text.slice(0, at).trimEnd();
}

// Each parameter ends at its first closing tag, except the last one, which ends at the final closing tag
// of the block, so file content may contain anything that looks like our own tags.
function parseArgs(body, params) {
  // Small models often drop the inner tag when a tool takes a single value; there is only one thing it can mean.
  if (params.length === 1 && body.trim() && !/^\s*<\/?\w/.test(body)) return { args: { [params[0]]: trimOne(body).trim() } };
  const args = {};
  const left = new Set(params);
  let at = 0;
  while (left.size) {
    const next = [...left].map(name => ({ name, start: body.indexOf(`<${name}>`, at) }))
      .filter(p => p.start >= 0).sort((a, b) => a.start - b.start)[0];
    if (!next) break;
    left.delete(next.name);
    const from = next.start + next.name.length + 2;
    const close = `</${next.name}>`;
    const end = left.size ? body.indexOf(close, from) : body.lastIndexOf(close);
    if (end < from) return { error: `<${next.name}> is never closed` };
    args[next.name] = trimOne(body.slice(from, end));
    at = end + close.length;
  }
  // Anything but space after the last tag means this </tool> is part of the content, not the end.
  if (!left.size && params.length && body.slice(at).trim()) return { error: 'there is text between the last parameter and </tool>' };
  return left.size ? { error: `missing <${[...left].join('>, <')}>` } : { args };
}

// A </tool> followed by a new call means the model forgot a closing tag, not that the file contains both.
const SWALLOWED = new RegExp(`</tool>[\\s\\S]*?^[ \\t]*<tool name="(?:${Object.keys(TOOLS).join('|')})">`, 'm');

// A block ends at the first </tool> that leaves every parameter closed.
function parseBlock(text, from, params) {
  let error = 'the call was cut off before </tool>; if the file is long, write a short working version first, then add the rest with edit_file';
  for (let end = text.indexOf('</tool>', from); end >= 0; end = text.indexOf('</tool>', end + 7)) {
    const parsed = parseArgs(text.slice(from, end), params);
    if (parsed.args && SWALLOWED.test(text.slice(from, end))) {
      return { error: 'a closing tag is missing before the next tool call, so nothing from here on was run; send these calls again', end: text.length };
    }
    if (parsed.args) return { args: parsed.args, end: end + 7 };
    error = parsed.error;
  }
  return { error, end: text.length };
}

const example = name => [`<tool name="${name}">`, ...TOOLS[name].params.map(p => `<${p}>\n...\n</${p}>`), '</tool>'].join('\n');

// Some models fall back to JSON. It counts only when it names a tool, gives every value and ends the reply.
function jsonCall(text) {
  const at = text.search(/\{\s*"name"\s*:/);
  if (at < 0) return null;
  let call;
  try { call = JSON.parse(text.slice(at).replace(/\s*```\s*$/, '')); } catch { return null; }
  const tool = Object.hasOwn(TOOLS, call.name) ? TOOLS[call.name] : null;
  const args = call.args ?? call.arguments ?? {};
  if (!tool || !tool.params.every(p => typeof args[p] === 'string')) return null;
  return { call: { name: call.name, args }, prose: text.slice(0, at).replace(/(```\w*|\bjson\s+Copy)\s*$/, '').trim() };
}

// Returns the calls, the first error, and the prose around the calls.
export function parseToolCalls(text) {
  text = text.replace(/<\/tool\}(?=\s*$)/, '</tool>'); // a common slip
  const calls = [];
  let prose = '', at = 0, error;
  OPEN.lastIndex = 0;
  for (let m; (m = OPEN.exec(text));) {
    prose += text.slice(at, m.index);
    const tool = Object.hasOwn(TOOLS, m[1]) ? TOOLS[m[1]] : null;
    if (!tool) {
      error = `There is no tool named "${m[1]}".`;
      at = text.length;
      break;
    }
    if (!tool.params.length) { // nothing to read, so a missing or misspelt </tool> does not matter
      calls.push({ name: m[1], args: {} });
      at = OPEN.lastIndex += /^\s*(?:<\/tool[>}])?/.exec(text.slice(OPEN.lastIndex))[0].length;
      continue;
    }
    const block = parseBlock(text, OPEN.lastIndex, tool.params);
    at = OPEN.lastIndex = block.end;
    if (block.error) { error = `${m[1]}: ${block.error}. Write it like this:\n${example(m[1])}`; break; }
    calls.push({ name: m[1], args: block.args });
  }
  prose += text.slice(at);
  const json = !calls.length && !error && jsonCall(prose);
  if (json) return { calls: [json.call], error, prose: json.prose };
  return { calls, error, prose: prose.replace(/```\w*\s*```/g, '').trim() };
}
