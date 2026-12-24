// What the agent may do without asking, must ask for, or may never do.
//
// The command rules are guardrails against a careless model, not a security boundary: a shell
// has endless ways to spell the same thing. The real check is that every command and edit
// needs the user's approval.

export type Decision =
  | { type: "approved" }
  | { type: "user-approval" }
  | { type: "denied"; reason: string };

const SECRET_NAMES = [
  /^\.env(\..+)?$/,
  /^\.dev\.vars(\..+)?$/,
  /^\.(npmrc|netrc|pypirc|git-credentials)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)$/,
  /^[^.].*\.(pem|key|p12|pfx)$/,
];
const SECRET_DIRS = new Set([".ssh", ".aws", ".gnupg"]);
const TEMPLATE = /^\.(env|dev\.vars)\.(example|sample|template)$/;

/** True for files that usually hold credentials. Templates such as `.env.example` are fine. */
export function isSecretPath(path: string): boolean {
  // Lower-cased because macOS and Windows open `.ENV` as `.env`.
  const parts = path.toLowerCase().split(/[\\/]+/).filter(Boolean);
  if (parts.some((part) => SECRET_DIRS.has(part))) return true;
  const name = parts.at(-1) ?? "";
  return !TEMPLATE.test(name) && SECRET_NAMES.some((pattern) => pattern.test(name));
}

const secretDenial = (path: string): Decision => ({
  type: "denied",
  reason: `${path} may hold secrets. Ask the user to handle it; do not look for another way to read it.`,
});

export function decideRead(path: string): Decision {
  return isSecretPath(path) ? secretDenial(path) : { type: "approved" };
}

export function decideEdit(path: string): Decision {
  return isSecretPath(path) ? secretDenial(path) : { type: "user-approval" };
}

export function decideCommand(command: string): Decision {
  // Quotes, backslashes and globs are dropped, so `cat ".env"` and `cat .env*` count as `cat .env`.
  const plain = command.replace(/["'\\*?]/g, "");
  const secret = plain.split(/[\s;&|<>()=`:@]+/).find(isSecretPath);
  if (secret !== undefined) return secretDenial(secret);

  for (const part of plain.split(/[\n;&|()`]+/)) {
    const git = gitCommand(part.split(/\s+/).filter(Boolean));
    if (!git) continue;
    if (git.args.includes("--no-verify")) {
      return { type: "denied", reason: "--no-verify skips the repository's checks. Fix what they report." };
    }
    if (git.name !== "push") continue;
    if (git.args.some((arg) => /^(--force(-.*)?|--mirror|-[a-zA-Z]*f[a-zA-Z]*|\+.+)$/.test(arg))) {
      return { type: "denied", reason: "Force pushes are blocked." };
    }
    if (git.args.some((arg) => /^(.*:)?(refs\/heads\/)?(main|master)$/.test(arg))) {
      return { type: "denied", reason: "Pushes to the main branch are blocked. Push another branch." };
    }
  }
  return { type: "user-approval" };
}

/** The git subcommand in one simple command, past options such as `-C dir`. */
function gitCommand(words: string[]): { name: string; args: string[] } | undefined {
  const start = words.findIndex((word) => word === "git" || word.endsWith("/git"));
  if (start === -1) return undefined;
  let i = start + 1;
  while (words[i]?.startsWith("-")) i += words[i] === "-C" || words[i] === "-c" ? 2 : 1;
  const name = words[i];
  return name === undefined ? undefined : { name, args: words.slice(i + 1) };
}
