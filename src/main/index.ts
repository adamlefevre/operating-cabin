import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createCore } from '../core/core'
import type { Api } from '../shared/types'

const API_METHODS: (keyof Api)[] = [
  'getConfig', 'setFocus', 'addRepo', 'removeRepo', 'listIssues', 'listSessions', 'openUrl', 'startSession',
]

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    backgroundColor: '#0b0d10',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  // Never navigate the app window away from the bundled UI.
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  if (process.env['ELECTRON_RENDERER_URL']) win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

app.whenReady().then(() => {
  const data = app.getPath('userData')
  const core = createCore({
    configFile: join(data, 'config.json'),
    pricesFile: join(data, 'prices.json'),
    projectsDir: join(homedir(), '.claude', 'projects'),
    openUrl: (url) => shell.openExternal(url),
  })
  for (const m of API_METHODS) {
    ipcMain.handle(`api:${m}`, (_e, ...args: unknown[]) =>
      (core[m] as (...a: unknown[]) => Promise<unknown>)(...args),
    )
  }
  createWindow()
})

app.on('window-all-closed', () => app.quit())
