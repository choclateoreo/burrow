import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { list, read, readBytes, remove, resolveInside, run, write } from './files.js'

let base, root, outside
before(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'burrow-'))
  root = path.join(base, 'project')
  outside = path.join(base, 'project-secret') // shares the root's name as a prefix on purpose
  await fs.mkdir(root)
  await fs.mkdir(outside)
  await fs.writeFile(path.join(outside, 'key.txt'), 'secret')
  // Junctions need no admin rights on Windows; other systems ignore the type.
  await fs.symlink(outside, path.join(root, 'link'), 'junction')
})
after(() => fs.rm(base, { recursive: true, force: true }))

test('writes, reads, lists and removes inside the root', async () => {
  await write(root, 'src/deep/a.js', 'hi')
  await write(root, '..dots.txt', 'ok')
  await write(root, 'node_modules/x/index.js', 'skip')
  assert.equal(await read(root, 'src/deep/a.js'), 'hi')
  assert.deepEqual(await list(root), ['..dots.txt', 'src/deep/a.js'])
  assert.equal((await list(root, 1)).length, 1)
  await remove(root, 'src/deep/a.js')
  await assert.rejects(read(root, 'src/deep/a.js'), /^Error: No such file: [^:]*$/)
})

test('rejects paths outside the root', async () => {
  const bad = ['../project-secret/key.txt', '../new.txt', 'src/../../new.txt', path.join(outside, 'key.txt'), 'link/key.txt', 'link/new/file.txt', '', 'a\0b', null]
  if (process.platform === 'win32') bad.push('C:key.txt', 'a.txt:stream', '..\\new.txt')
  for (const item of bad) await assert.rejects(resolveInside(root, item), undefined, String(item))
  await assert.rejects(write(root, 'link/key.txt', 'changed'))
  await assert.rejects(remove(root, 'link/key.txt'))
  assert.equal(await fs.readFile(path.join(outside, 'key.txt'), 'utf8'), 'secret')
})

test('rejects writing through a dangling link', async () => {
  const gone = path.join(base, 'gone')
  await fs.mkdir(gone)
  await fs.symlink(gone, path.join(root, 'dangling'), 'junction')
  await fs.rmdir(gone)
  await assert.rejects(write(root, 'dangling/x.txt', 'x'))
})

test('runs in the root, reports exit codes and caps output', async () => {
  assert.equal(await run(root, 'node -p "process.cwd()"'), await fs.realpath(root))
  assert.match(await run(root, 'node -e "process.exit(3)"'), /exit code 3/)
  assert.match(await run(root, 'node -p "\'x\'.repeat(5000)"', { maxOutput: 100 }), /^x{100}\n\[output cut off\]$/)
})

test('refuses to decode files that are not UTF-8, but can copy their bytes', async () => {
  const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9]) // Latin-1
  await fs.writeFile(path.join(root, 'latin.txt'), bytes)
  await assert.rejects(read(root, 'latin.txt'), /Not a UTF-8/)
  assert.deepEqual(await readBytes(root, 'latin.txt'), bytes)
  await write(root, 'bom.txt', '\ufeffé')
  assert.equal(await read(root, 'bom.txt'), '\ufeffé')
})

test('stop kills a running command', async () => {
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 700)
  const started = Date.now()
  assert.match(await run(root, 'node -e "setInterval(() => {}, 1000)"', { signal: controller.signal }), /\[stopped\]/)
  assert.ok(Date.now() - started < 10000)
})

test('timeout kills the whole process tree', async () => {
  await write(root, 'child.cjs', "setInterval(() => require('fs').appendFileSync('beat.txt', '.'), 50)")
  await write(root, 'parent.cjs', "require('child_process').spawn(process.execPath, ['child.cjs'], { stdio: 'inherit' })")
  assert.match(await run(root, 'node parent.cjs', { timeout: 1500 }), /stopped after/)
  const size = (await read(root, 'beat.txt')).length
  assert.ok(size > 0)
  await new Promise(resolve => setTimeout(resolve, 400))
  assert.equal((await read(root, 'beat.txt')).length, size)
})
