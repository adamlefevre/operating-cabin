import { spawn } from 'node:child_process'

export type Spawner = (cmd: string, args: string[], cwd: string) => void

const realSpawn: Spawner = (cmd, args, cwd) => {
  const child = spawn(cmd, args, { cwd, detached: true, stdio: 'ignore' })
  child.unref()
}

/** Build the command that opens a terminal in `cwd` running `claude`. Windows Terminal only for now. */
export function sessionCommand(cwd: string, prompt?: string, platform: string = process.platform) {
  if (platform !== 'win32') throw new Error('startSession is only implemented for Windows so far')
  // wt.exe treats a bare `;` as a command separator, so escape it in the seeded prompt.
  const claude = prompt ? ['claude', prompt.replaceAll(';', '\\;')] : ['claude']
  return { cmd: 'wt.exe', args: ['-d', cwd, ...claude] }
}

export function startSession(cwd: string, prompt?: string, spawner: Spawner = realSpawn) {
  const { cmd, args } = sessionCommand(cwd, prompt)
  spawner(cmd, args, cwd)
}
