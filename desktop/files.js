import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

const SKIP = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'target', '.next', '.cache', '.venv', 'venv', '__pycache__'])
const MAX_FILES = 5000
const MAX_READ = 5 * 1024 * 1024

const inside = (root, target) => {
  const rel = path.relative(root, target)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

// realpath that also works for files that do not exist yet: resolve the nearest existing parent.
async function realpathLoose(target) {
  try {
    return await fs.realpath(target)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    // A dangling link exists itself; writing through it could create a file outside the root.
    if (await fs.lstat(target).catch(() => null)) throw new Error('Broken link: ' + target)
    const parent = path.dirname(target)
    if (parent === target) throw error
    return path.join(await realpathLoose(parent), path.basename(target))
  }
}

export async function resolveInside(root, relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\0')) throw new Error('Invalid path')
  // A colon on Windows means a drive or an alternate data stream.
  if (path.isAbsolute(relative) || (process.platform === 'win32' && relative.includes(':'))) {
    throw new Error('Path must be relative to the folder: ' + relative)
  }
  const realRoot = await fs.realpath(root)
  const target = path.resolve(realRoot, relative)
  if (!inside(realRoot, target)) throw new Error('Path is outside the folder: ' + relative)
  const real = await realpathLoose(target)
  if (!inside(realRoot, real)) throw new Error('Path is outside the folder: ' + relative)
  return real
}

export async function list(root, maxFiles = MAX_FILES) {
  const files = []
  const walk = async prefix => {
    const entries = await fs.readdir(path.join(root, prefix), { withFileTypes: true }).catch(error => {
      if (prefix) return [] // one unreadable subfolder should not hide the rest
      throw error
    })
    entries.sort((a, b) => a.name < b.name ? -1 : 1)
    for (const entry of entries) {
      if (files.length >= maxFiles) return
      const name = prefix + entry.name
      // Links are neither isDirectory nor isFile here, so they are never followed.
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name)) await walk(name + '/')
      } else if (entry.isFile()) files.push(name)
    }
  }
  await walk('')
  return files
}

// System messages contain the full local path, which must not reach a cloud model.
const missing = (error, relative) => error.code === 'ENOENT' ? new Error('No such file: ' + relative) : error

export async function read(root, relative) {
  const file = await resolveInside(root, relative)
  const info = await fs.stat(file).catch(error => { throw missing(error, relative) })
  if (info.size > MAX_READ) throw new Error('File is larger than 5 MB: ' + relative)
  const bytes = await fs.readFile(file)
  // Replacing unknown bytes would destroy them when the text is written back.
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) } catch {
    throw new Error('Not a UTF-8 text file: ' + relative)
  }
}

export const readBytes = async (root, relative) => fs.readFile(await resolveInside(root, relative))

export async function write(root, relative, text) {
  if (typeof text !== 'string') throw new Error('File content must be text')
  const file = await resolveInside(root, relative)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
}

export async function remove(root, relative) {
  await resolveInside(root, relative)
  // Delete the named entry itself, so removing a link never deletes what it points to.
  const named = path.resolve(root, relative)
  await fs.unlink(named).catch(error => { throw missing(error, relative) })
}

function killTree(child) {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true })
  else try { process.kill(-child.pid, 'SIGKILL') } catch {}
}

export async function run(root, command, { timeout = 120_000, maxOutput = 100_000, signal } = {}) {
  if (typeof command !== 'string' || !command.trim()) throw new Error('Command is empty')
  const cwd = await fs.realpath(root)
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32' // own process group, so killTree reaches children
    })
    let output = ''
    let dropped = false
    let timedOut = false
    let settled = false
    const add = text => {
      const room = maxOutput - output.length
      if (text.length > room) dropped = true
      output += text.slice(0, Math.max(0, room))
    }
    const finish = code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      const notes = []
      if (dropped) notes.push('[output cut off]')
      if (timedOut) notes.push(`[stopped after ${timeout / 1000} s]`)
      else if (signal?.aborted) notes.push('[stopped]')
      else if (code !== 0) notes.push(`[exit code ${code}]`)
      resolve([output.trimEnd(), ...notes].filter(Boolean).join('\n') || '[no output]')
    }
    const stop = () => {
      killTree(child)
      // A process that escaped the tree can hold the pipes open; do not wait for it forever.
      setTimeout(finish, 3000)
    }
    const timer = setTimeout(() => { timedOut = true; stop() }, timeout)
    signal?.addEventListener('abort', stop, { once: true })
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', add)
    child.on('error', error => { settled = true; clearTimeout(timer); signal?.removeEventListener('abort', stop); reject(error) })
    child.on('close', finish)
  })
}
