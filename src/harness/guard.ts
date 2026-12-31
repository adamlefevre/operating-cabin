/**
 * Rules that hold whatever the approval policy says: which files may hold secrets, and which
 * shell commands are never run.
 *
 * The command rules catch a careless model, not a determined one: a shell has endless ways to
 * spell the same thing. The real safeguard is still that a person, or the headless allowlist,
 * approves every command.
 */

const SECRET_NAMES = [
  /^\.env(\..+)?$/,
  /^\.dev\.vars(\..+)?$/,
  /^\.(npmrc|netrc|pypirc|git-credentials)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)$/,
  /^[^.].*\.(pem|key|p12|pfx)$/,
]
const SECRET_DIRS = new Set(['.ssh', '.aws', '.gnupg'])
const TEMPLATE = /^\.(env|dev\.vars)\.(example|sample|template)$/

/** True for one file or folder name that usually holds credentials. Templates such as `.env.example` are fine. */
export function isSecretName(name: string): boolean {
  // Lower-cased because Windows and macOS open `.ENV` as `.env`.
  const lower = name.toLowerCase()
  if (SECRET_DIRS.has(lower)) return true
  return !TEMPLATE.test(lower) && SECRET_NAMES.some((pattern) => pattern.test(lower))
}

/** True when any part of the path is a secret name. */
export function isSecretPath(path: string): boolean {
  return path.split(/[\\/]+/).filter(Boolean).some(isSecretName)
}

/**
 * Provider credentials that a shell command must not inherit. Only the names are used here, never the values.
 * The harness does not read SPARK_VLLM_API_KEY; it is hidden because it can hold the same key as OPENAI_COMPATIBLE_API_KEY.
 */
export const HIDDEN_ENV = ['AI_GATEWAY_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENAI_COMPATIBLE_API_KEY', 'SPARK_VLLM_API_KEY', 'VERCEL_OIDC_TOKEN']

/** A copy of `env` without the provider credentials. Names are compared without case, as Windows does. */
export function withoutProviderKeys(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const hidden = new Set(HIDDEN_ENV)
  return Object.fromEntries(Object.entries(env).filter(([name]) => !hidden.has(name.toUpperCase())))
}

/**
 * Why a shell command must not run, or `undefined` when it may go on to approval.
 * Blocks commands that name a secret file, force pushes, pushes to main or master, and `--no-verify`.
 */
export function guardCommand(command: string): string | undefined {
  // Quotes, PowerShell's backtick escape and globs are dropped, so `cat ".env"` and `cat .env*` count as `cat .env`.
  const plain = command.replace(/["'`*?]/g, '')
  const secret = plain.split(/[\s;&|<>()={}:@,$]+/).find(isSecretPath)
  if (secret !== undefined) return `"${secret}" may hold secrets. Leave it to the owner; do not look for another way to read it.`

  for (const part of plain.split(/[\n;&|(){}]+/)) {
    const git = gitCommand(part.split(/\s+/).filter(Boolean))
    if (!git) continue
    if (git.args.includes('--no-verify')) return '--no-verify skips the repository\'s checks. Fix what they report.'
    if (git.name !== 'push') continue
    if (git.args.some((arg) => /^(--force(-.*)?|--mirror|-[a-zA-Z]*f[a-zA-Z]*|\+.+)$/.test(arg))) return 'force pushes are blocked.'
    if (git.args.some((arg) => /^(.*:)?(refs\/heads\/)?(main|master)$/.test(arg))) {
      return 'pushes to the main branch are blocked. Push another branch.'
    }
  }
  return undefined
}

/** The git subcommand in one simple command, past options such as `-C dir`. */
function gitCommand(words: string[]): { name: string; args: string[] } | undefined {
  const start = words.findIndex((word) => /(^|[\\/])git(\.exe)?$/i.test(word))
  if (start === -1) return undefined
  let i = start + 1
  while (words[i]?.startsWith('-')) i += words[i] === '-C' || words[i] === '-c' ? 2 : 1
  const name = words[i]
  return name === undefined ? undefined : { name, args: words.slice(i + 1) }
}
