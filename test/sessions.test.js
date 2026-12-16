import test from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, fold, counts } from '../web/diff.js';
import { newSession, loadSessions } from '../web/sessions.js';
import { createRunner } from '../web/run.js';
import { inTurn } from '../web/providers.js';

const write = (path, content) => `<tool name="write_file">\n<path>${path}</path>\n<content>\n${content}\n</content>\n</tool>`;
const until = async check => { for (let i = 0; i < 500 && !check(); i++) await new Promise(r => setTimeout(r, 2)); assert.ok(check(), 'timed out'); };

function world(scripts, files = {}) {
  const store = new Map(Object.entries(files)), saved = [], events = [];
  const fs = {
    list: async () => [...store.keys()],
    read: async p => { if (!store.has(p)) throw new Error('No such file'); return store.get(p); },
    write: async (p, t) => void store.set(p, t), remove: async p => void store.delete(p),
  };
  const runner = createRunner({
    getFs: () => fs, getSkills: async () => [], save: async s => saved.push(s.id),
    notify: (s, e) => events.push([s.title, e.type]),
    makeLLM: async session => ({ contextTokens: 16000, stream: async () => scripts.get(session.id).shift() ?? 'Done.' }),
  });
  const chat = (name, replies, settings) => {
    const s = newSession(settings);
    scripts.set(s.id, replies);
    return [s, () => runner.send(s, { prompt: name, shown: name, workflow: false })];
  };
  return { store, events, runner, chat };
}

test('one chat waits for approval while another finishes; a stale edit is refused', async () => {
  const { store, runner, chat } = world(new Map(), { 'a.txt': 'old' });
  const [first, sendFirst] = chat('first', [write('a.txt', 'from first')]);
  const [second, sendSecond] = chat('second', [write('a.txt', 'from second')], { mode: 'auto' });
  const waiting = sendFirst();
  await until(() => first.log.some(e => e.state === 'asking'));
  assert.equal(await sendSecond(), true);
  assert.equal(store.get('a.txt'), 'from second');
  assert.ok(runner.state(first.id) && !runner.state(second.id));
  runner.answer(first.id, true);
  await waiting;
  assert.equal(store.get('a.txt'), 'from second', 'the approved diff no longer matched');
  assert.match(first.log.find(e => e.kind === 'tool').output, /changed since it was read/);
  assert.equal(first.title, 'first');
});

test('stopping ends only that chat, and undo restores only its own change', async () => {
  const { store, runner, chat } = world(new Map(), {});
  const [a, sendA] = chat('a', [write('x', '1')]);
  const [b, sendB] = chat('b', [write('y', '2')], { mode: 'auto' });
  const stopped = sendA();
  await until(() => a.log.some(e => e.state === 'asking'));
  await sendB();
  runner.stop(a.id);
  await stopped;
  assert.equal(a.log.at(-1).text, 'Stopped.');
  assert.ok(a.log.every(e => e.state !== 'asking' && e.state !== 'running'));
  assert.equal(runner.running(), false);
  assert.deepEqual([...b.original], [['y', null]]);
  await runner.undo(b);
  assert.equal(store.has('y'), false);
});

test('older single conversation is moved over once, and kept if saving fails', async () => {
  let old = { messages: [{ role: 'user', content: 'hi' }], log: [{ kind: 'user', text: 'Make a game' }, { kind: 'tool', state: 'running' }] };
  const kept = [];
  const backend = { all: async () => [...kept], put: async s => void kept.push(s) };
  const legacy = { read: () => old, clear: () => { old = null; } };
  await assert.rejects(loadSessions({ ...backend, put: async () => { throw new Error('full'); } }, legacy));
  assert.ok(old);
  const [session] = await loadSessions(backend, legacy);
  assert.equal(session.title, 'Make a game');
  assert.equal(session.log[1].state, 'stopped');
  assert.equal((await loadSessions(backend, legacy)).length, 1);
});

test('line diff and folding', () => {
  const before = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
  const rows = diffLines(before, before.replace('line 5', 'five').replace('line 20', 'line 20\nextra'));
  assert.deepEqual(counts(rows), { added: 2, removed: 1 });
  assert.ok(fold(rows).some(r => r.kind === 'gap'));
  assert.deepEqual(counts(diffLines(null, 'a\nb')), { added: 2, removed: 0 });
  assert.equal(diffLines(before, before).every(r => r.kind === 'same'), true);
});

test('browser model work runs one at a time, and a waiting job can be cancelled', async () => {
  const order = [];
  let release;
  const first = inTurn(() => new Promise(r => { release = () => { order.push(1); r(); }; }));
  const stop = new AbortController();
  const cancelled = inTurn(() => order.push('never'), stop.signal);
  const third = inTurn(() => order.push(3));
  stop.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  release();
  await Promise.all([first, third]);
  assert.deepEqual(order, [1, 3]);
});
