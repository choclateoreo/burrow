import { app, BrowserWindow, dialog, ipcMain, protocol, session, shell } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import * as files from './files.js'

const ORIGIN = 'app://burrow'
const WEB = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(import.meta.dirname, '..', 'web')
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm'
}

let win
let root // the folder the user picked; the page can only choose it through the dialog
let commands = new AbortController() // aborting it kills every running command

function stopCommands() {
  commands.abort()
  commands = new AbortController()
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

async function serve(request) {
  try {
    const url = new URL(request.url)
    if (url.host !== 'burrow') throw new Error('Unknown host')
    const file = await files.resolveInside(WEB, decodeURIComponent(url.pathname).slice(1) || 'index.html')
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
    return new Response(await fs.readFile(file), { headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' } })
  } catch {
    return new Response('Not found', { status: 404 })
  }
}

function openExternal(url) {
  if (URL.canParse(url) && new URL(url).protocol === 'https:') shell.openExternal(url)
}

const isApp = url => url.startsWith(ORIGIN + '/')

function handle(name, action) {
  ipcMain.handle(name, (event, ...args) => {
    const frame = event.senderFrame
    if (!frame || frame !== win?.webContents.mainFrame || !isApp(frame.url)) throw new Error('Not allowed')
    return action(...args)
  })
}

function handleInRoot(name, action) {
  handle(name, (...args) => {
    if (!root) throw new Error('Open a folder first')
    return action(root, ...args)
  })
}

handle('pickFolder', async () => {
  const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
  if (result.canceled) return null
  root = result.filePaths[0]
  return root
})
handleInRoot('list', folder => files.list(folder))
handleInRoot('read', (folder, file) => files.read(folder, file))
handleInRoot('readBytes', (folder, file) => files.readBytes(folder, file))
handleInRoot('write', (folder, file, text) => files.write(folder, file, text))
handleInRoot('remove', (folder, file) => files.remove(folder, file))
handleInRoot('run', (folder, command) => files.run(folder, command, { signal: commands.signal }))
handle('stop', stopCommands)

app.on('web-contents-created', (_, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-frame-navigate', event => {
    if (isApp(event.url)) return
    event.preventDefault()
    // Previews run untrusted code, so only the app itself may send the user to a browser.
    if (event.isMainFrame) openExternal(event.url)
  })
  contents.on('will-attach-webview', event => event.preventDefault())
})

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 840, minWidth: 420, minHeight: 480, autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false
    }
  })
  // The page blocks closing while the agent works; Electron shows no prompt of its own.
  win.webContents.on('will-prevent-unload', event => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question', message: 'Work is still running. Close anyway?', buttons: ['Close', 'Keep working'], defaultId: 1, cancelId: 1
    })
    if (choice === 0) event.preventDefault() // lets the page unload
  })
  win.on('closed', () => { win = null; stopCommands() })
  win.loadURL(ORIGIN + '/')
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (!win) return createWindow()
    if (win.isMinimized()) win.restore()
    win.focus()
  })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
  app.on('activate', () => { if (!win) createWindow() })
  app.whenReady().then(() => {
    protocol.handle('app', serve)
    const allowed = (contents, permission) => permission === 'clipboard-sanitized-write' && contents === win?.webContents
    session.defaultSession.setPermissionRequestHandler((contents, permission, done) => done(allowed(contents, permission)))
    session.defaultSession.setPermissionCheckHandler(allowed)
    createWindow()
  })
}
