// The agent's three tools. Errors are thrown: the AI SDK returns them to the model as tool
// errors, so the model can correct itself.

import { tool } from "ai";
import { z } from "zod";
import { applyEdits, prepareEditArguments } from "./editMatching.ts";
import type { Workspace } from "./workspace.ts";

const READ_LINES = 1000;
const MAX_LINE_LENGTH = 2000;
/** Caps one read, so it can't flood a small model's context. */
const MAX_READ_CHARS = 40_000;
const DEFAULT_TIMEOUT_S = 120;
const MAX_TIMEOUT_S = 600;

export function createTools(workspace: Workspace) {
  // Edits run one at a time: the AI SDK runs a step's tool calls in parallel, and two edits
  // to one file would otherwise overwrite each other.
  let lastEdit: Promise<unknown> = Promise.resolve();

  return {
    readFile: tool({
      description:
        `Read a text file, with line numbers. Returns up to ${READ_LINES} lines; use offset and limit for ` +
        "the rest. The line-number prefixes are not part of the file.",
      inputSchema: z.object({
        path: z.string().describe("Path relative to the project root"),
        offset: z.number().int().min(1).optional().describe("First line to read, counted from 1"),
        limit: z.number().int().min(1).optional().describe("Most lines to read"),
      }),
      execute: async ({ path, offset = 1, limit = READ_LINES }) => {
        const content = await workspace.read(path);
        if (content === null) throw new Error(`File not found: ${path}`);
        assertText(content, path);
        return page(content, offset, limit);
      },
    }),

    editFile: tool({
      description:
        "Change a file by replacing exact text, or create a new file. To change a file, read it first, then " +
        "pass edits; each oldText must appear exactly once. To create a file, pass content instead of edits.",
      inputSchema: z.preprocess(
        prepareEditArguments,
        z.object({
          path: z.string().describe("Path relative to the project root"),
          edits: z
            .array(z.object({ oldText: z.string(), newText: z.string() }))
            .optional()
            .describe("Replacements for an existing file"),
          content: z.string().optional().describe("Full text of a new file"),
        })
      ),
      execute: ({ path, edits, content }) => {
        const run = async () => {
          if ((edits === undefined) === (content === undefined)) {
            throw new Error("Pass either edits (existing file) or content (new file), not both.");
          }
          const current = await workspace.read(path);
          if (content !== undefined) {
            if (current !== null) throw new Error(`${path} already exists. Use edits to change it.`);
            await workspace.write(path, content);
            return `Created ${path}`;
          }
          if (current === null) throw new Error(`File not found: ${path}. Pass content to create it.`);
          assertText(current, path);
          await workspace.write(path, applyEdits(current, edits!, path));
          return `Applied ${edits!.length} edit(s) to ${path}`;
        };
        const result = lastEdit.then(run);
        lastEdit = result.catch(() => {});
        return result;
      },
    }),

    runCommand: tool({
      description:
        "Run a shell command in the project root. Use it to search (grep, find), run tests and use git. " +
        "Each call starts a new shell with no input, so interactive commands do not work.",
      inputSchema: z.object({
        command: z.string(),
        timeoutSeconds: z.number().int().min(1).max(MAX_TIMEOUT_S).optional()
          .describe(`Default ${DEFAULT_TIMEOUT_S}`),
      }),
      execute: ({ command, timeoutSeconds = DEFAULT_TIMEOUT_S }, { abortSignal }) =>
        workspace.exec(command, { timeoutMs: timeoutSeconds * 1000, signal: abortSignal }),
    }),
  };
}

/** Rewriting a file that isn't UTF-8 text would corrupt it. */
function assertText(content: string, path: string): void {
  if (content.includes("\0") || content.includes("\uFFFD")) throw new Error(`${path} is not a UTF-8 text file.`);
}

function page(content: string, offset: number, limit: number): string {
  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length === 0) return "[empty file]";
  if (offset > lines.length) throw new Error(`offset ${offset} is past the end (${lines.length} lines).`);

  const out: string[] = [];
  let size = 0;
  for (const line of lines.slice(offset - 1, offset - 1 + limit)) {
    const text = line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)}… [line cut]` : line;
    const numbered = `${offset + out.length}: ${text}`;
    size += numbered.length + 1;
    if (size > MAX_READ_CHARS && out.length > 0) break;
    out.push(numbered);
  }
  const last = offset - 1 + out.length;
  if (last < lines.length) out.push(`[Lines ${offset}-${last} of ${lines.length}. Read on with offset ${last + 1}.]`);
  return out.join("\n");
}
