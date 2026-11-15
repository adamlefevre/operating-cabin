import { contextBridge, ipcRenderer } from 'electron'
import type { Api } from '../shared/types'

const names: (keyof Api)[] = [
  'getConfig', 'setFocus', 'addRepo', 'removeRepo', 'listIssues', 'listSessions', 'openUrl', 'startSession',
]

const api = Object.fromEntries(
  names.map((n) => [n, (...args: unknown[]) => ipcRenderer.invoke(`api:${n}`, ...args)]),
) as unknown as Api

contextBridge.exposeInMainWorld('cabin', api)
