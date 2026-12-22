import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('the sandbox page runs code only inside a sandboxed frame', () => {
  const [, script] = /<script>([\s\S]*)<\/script>/.exec(fs.readFileSync(new URL('../web/sandbox.html', import.meta.url), 'utf8'));
  const written = origin => {
    const out = [], parent = {};
    let listen;
    const document = { open() {}, write: html => out.push(html), close() {} };
    vm.runInNewContext(script, { parent, document, self: { origin }, addEventListener: (_, f) => { listen = f; } });
    listen({ source: parent, data: { type: 'preview', html: 'x' } });
    return out;
  };
  assert.deepEqual(written('https://burrow.test'), []); // another site framing the page directly
  assert.deepEqual(written('null'), ['x']);
});
