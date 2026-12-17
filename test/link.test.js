import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublic, toText, link } from '../relay/link.js';
import { openLinks } from '../web/tools.js';

test('only public addresses may be read', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '172.20.0.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', 'x']) assert.equal(isPublic(ip), false, ip);
  for (const ip of ['1.1.1.1', '2606:4700::1111']) assert.equal(isPublic(ip), true, ip);
  let n = 0;
  for (const url of ['http://127.0.0.1/', 'http://2130706433/', 'http://[::1]/', 'http://localhost/', 'file:///etc/passwd', 'https://a:b@example.com/', 'http://example.com:22/', 'nope']) {
    const res = await link(new Request('https://relay.test/api/link', { method: 'POST', body: JSON.stringify({ url }), headers: { 'x-real-ip': `l${n++}` } }));
    assert.ok(res.status >= 400, url);
    assert.match(await res.text(), /not public|ordinary web links|not a valid link/, url);
  }
});

test('a page becomes readable text with its links', () => {
  const text = toText('<head><title>T &amp; U</title></head><script>bad()</script><p>Hi&#33;</p><a href="/x">more</a>', 'https://e.com/a');
  assert.equal(text, 'T & U\n\nHi!\nmore (https://e.com/x)');
});

test('links in a message are opened before the model answers', async t => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const { url } = JSON.parse(body);
    asked.push(url);
    return url.includes('bad') ? Response.json({ error: { message: 'No.' } }, { status: 502 }) : Response.json({ url, text: 'PAGE' });
  });
  const said = [];
  const text = await openLinks('See (https://a.com/x), https://w.org/M_(b). and https://bad.com! Not http://localhost:3000/', null, s => said.push(s));
  assert.deepEqual(asked, ['https://a.com/x', 'https://w.org/M_(b)', 'https://bad.com']);
  assert.match(text, /PAGE[\s\S]*PAGE[\s\S]*bad\.com could not be opened: No\. Say so/);
  assert.equal(said.length, 3);
  assert.equal(await openLinks('no links', null, () => {}), '');
});
