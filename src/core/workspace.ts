// The seam between the agent and the place its tools act on. `core/` knows nothing about
// terminals or the local disk, so another front end can supply its own Workspace
// (for example, one that calls a remote sandbox).

export interface ExecResult {
  /** Null when the command was killed. */
  exitCode: number | null;
  /** stdout and stderr, interleaved. */
  output: string;
  truncated: boolean;
  timedOut: boolean;
}

export interface Workspace {
  /** The file's text, or null when it doesn't exist. */
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<void>;
  exec(command: string, options: { timeoutMs: number; signal?: AbortSignal }): Promise<ExecResult>;
}
