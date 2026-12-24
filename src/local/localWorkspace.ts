// A Workspace on the local disk. File tools stay inside the project folder. Commands do not:
// they run with the user's own access, which is why each one needs approval.

import { spawn } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isSecretPath } from "../core/policy.ts";
import type { ExecResult, Workspace } from "../core/workspace.ts";

const MAX_OUTPUT_CHARS = 30_000;

export interface LocalWorkspaceOptions {
  /** Environment variables that commands must not see, such as the model API key. */
  hideEnv?: string[];
  shell?: string;
}

export async function createLocalWorkspace(
  directory: string,
  { hideEnv = [], shell = "bash" }: LocalWorkspaceOptions = {}
): Promise<Workspace> {
  const root = await realpath(directory);

  /** Resolves a path with its symlinks, and refuses one that leaves the project or reaches a secret. */
  async function locate(path: string): Promise<string> {
    const target = await resolveLinks(resolve(root, path));
    const inside = relative(root, target);
    if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      throw new Error(`${path} is outside the project folder.`);
    }
    if (isSecretPath(inside)) throw new Error(`${path} may hold secrets, so it is blocked.`);
    return target;
  }

  return {
    async read(path) {
      const target = await locate(path);
      try {
        return await readFile(target, "utf8");
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },

    async write(path, content) {
      const target = await locate(path);
      // Git runs hooks and config from here, so a write would become a command nobody approved.
      if (relative(root, target).toLowerCase().split(sep).includes(".git")) {
        throw new Error("Files under .git can't be edited.");
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    },

    exec(command, { timeoutMs, signal }) {
      const env = { ...process.env };
      for (const name of hideEnv) delete env[name];
      return run(shell, command, { cwd: root, env, timeoutMs, signal });
    },
  };
}

/** Like realpath, but the last parts of the path may not exist yet. */
async function resolveLinks(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!isMissing(error) || dirname(path) === path) throw error;
    return join(await resolveLinks(dirname(path)), basename(path));
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function run(
  shell: string,
  command: string,
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal }
): Promise<ExecResult> {
  const { cwd, env, timeoutMs, signal } = options;
  return new Promise((done, fail) => {
    if (signal?.aborted) return fail(new Error("Cancelled"));
    const posix = process.platform !== "win32";
    // Its own process group on POSIX, so a timeout also stops whatever the command started.
    const child = spawn(shell, ["-c", command], { cwd, env, detached: posix, stdio: ["ignore", "pipe", "pipe"] });

    // Keeps the start and the end of long output: errors tend to be last.
    const half = MAX_OUTPUT_CHARS / 2;
    let head = "";
    let tail = "";
    let dropped = 0;
    const collect = (chunk: string) => {
      const room = half - head.length;
      head += chunk.slice(0, room);
      tail += chunk.slice(Math.max(room, 0));
      if (tail.length > half) {
        dropped += tail.length - half;
        tail = tail.slice(-half);
      }
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);

    const kill = () => {
      try {
        if (posix && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    };
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    signal?.addEventListener("abort", kill, { once: true });
    const cleanUp = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
    };

    child.on("error", (error) => {
      cleanUp();
      fail(new Error(`Could not start ${shell}: ${error.message}`));
    });
    child.on("close", (exitCode) => {
      cleanUp();
      const output = dropped > 0 ? `${head}\n[… ${dropped} characters cut …]\n${tail}` : head + tail;
      done({ exitCode, output, truncated: dropped > 0, timedOut });
    });
  });
}
