import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Workspace } from "../src/core/workspace.ts";
import { createLocalWorkspace } from "../src/local/localWorkspace.ts";

let base: string;
let root: string;
let workspace: Workspace;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "cabin-"));
  root = join(base, "project");
  await mkdir(root);
  await writeFile(join(base, "outside.txt"), "outside");
  workspace = await createLocalWorkspace(root, { hideEnv: ["CABIN_TEST_KEY"] });
});
afterEach(() => rm(base, { recursive: true, force: true }));

test("reads and writes inside the project, creating folders", async () => {
  await workspace.write("a/b.txt", "hello");
  assert.equal(await readFile(join(root, "a/b.txt"), "utf8"), "hello");
  assert.equal(await workspace.read("a/b.txt"), "hello");
  assert.equal(await workspace.read("missing/file.txt"), null);
});

test("refuses paths outside the project, directly or through a symlink", async () => {
  await symlink(base, join(root, "link"));
  for (const path of ["../outside.txt", join(base, "outside.txt"), "link/outside.txt"]) {
    await assert.rejects(workspace.read(path), /outside the project/, path);
    await assert.rejects(workspace.write(path, "x"), /outside the project/, path);
  }
  await assert.rejects(workspace.write("link/new.txt", "x"), /outside the project/);
  assert.equal(await readFile(join(base, "outside.txt"), "utf8"), "outside");
});

test("refuses a secret file reached through a harmless name", async () => {
  await writeFile(join(root, ".env"), "KEY=1");
  await symlink(join(root, ".env"), join(root, "notes.txt"));
  await assert.rejects(workspace.read("notes.txt"), /secrets/);
});

test("refuses to write under .git", async () => {
  await mkdir(join(root, ".git/hooks"), { recursive: true });
  await assert.rejects(workspace.write(".git/hooks/pre-commit", "x"), /\.git/);
});

test("commands run in the project and don't see the API key", async () => {
  process.env.CABIN_TEST_KEY = "secret";
  try {
    const result = await workspace.exec('pwd; echo "key=[$CABIN_TEST_KEY]"; echo oops >&2; exit 3', { timeoutMs: 10_000 });
    assert.equal(result.exitCode, 3);
    assert.match(result.output, /project\n/);
    assert.match(result.output, /key=\[\]/);
    assert.match(result.output, /oops/);
  } finally {
    delete process.env.CABIN_TEST_KEY;
  }
});

test("a timeout stops the command and its background children", async () => {
  const started = Date.now();
  const result = await workspace.exec("sleep 30 & sleep 30", { timeoutMs: 300 });
  assert.equal(result.timedOut, true);
  assert.equal(result.exitCode, null);
  assert.ok(Date.now() - started < 5_000);
});

test("cancelling stops the command", async () => {
  const result = await workspace.exec("sleep 30", { timeoutMs: 20_000, signal: AbortSignal.timeout(200) });
  assert.equal(result.exitCode, null);
  assert.equal(result.timedOut, false);
});

test("long output keeps its start and end", async () => {
  const result = await workspace.exec("echo first; seq 1 20000; echo last", { timeoutMs: 10_000 });
  assert.equal(result.truncated, true);
  assert.ok(result.output.length < 31_000);
  assert.match(result.output, /^first/);
  assert.match(result.output, /last\n$/);
});
