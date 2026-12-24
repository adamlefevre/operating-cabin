// The whole loop against a scripted model: provider, agent, approvals, tools and disk.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { ModelMessage } from "ai";
import { createAgent } from "../src/core/agent.ts";
import { createLocalWorkspace } from "../src/local/localWorkspace.ts";
import { startMockModel, type Reply } from "./mockModelServer.ts";

/** Runs one turn, answering every approval request with `approve`. */
async function runTurn(replies: Reply[], files: Record<string, string>, approve = true, maxSteps?: number) {
  const root = await mkdtemp(join(tmpdir(), "cabin-"));
  const model = await startMockModel(replies);
  try {
    for (const [name, content] of Object.entries(files)) await writeFile(join(root, name), content);
    const agent = createAgent({
      model: createOpenAICompatible({ name: "mock", baseURL: model.url })("mock"),
      workspace: await createLocalWorkspace(root),
      projectInstructions: "Never run make compact.",
      maxSteps,
    });
    const messages: ModelMessage[] = [{ role: "user", content: "Do the task" }];
    let asked = 0;
    while (true) {
      const result = await agent.stream({ messages });
      await result.consumeStream();
      messages.push(...(await result.responseMessages));
      const requests = (await result.content).filter((part) => part.type === "tool-approval-request" && !part.isAutomatic);
      if (requests.length === 0) break;
      asked += requests.length;
      messages.push({
        role: "tool",
        content: requests.map((part) => ({
          type: "tool-approval-response" as const,
          approvalId: (part as { approvalId: string }).approvalId,
          approved: approve,
        })),
      });
    }
    const after: Record<string, string> = {};
    for (const name of Object.keys(files)) after[name] = await readFile(join(root, name), "utf8");
    return { asked, after, requests: model.requests, toolResults: toolResults(model.requests.at(-1)) };
  } finally {
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
}

function toolResults(request: any): string[] {
  return request.messages.filter((m: any) => m.role === "tool").map((m: any) => String(m.content));
}

test("reads freely, then edits and runs a command once approved", async () => {
  const run = await runTurn(
    [
      { tool: "readFile", input: { path: "a.txt" } },
      { tool: "editFile", input: { path: "a.txt", edits: [{ oldText: "one", newText: "two" }] } },
      { tool: "runCommand", input: { command: "cat a.txt" } },
      { text: "Changed it." },
    ],
    { "a.txt": "one\n" }
  );
  assert.equal(run.asked, 2);
  assert.equal(run.after["a.txt"], "two\n");
  assert.match(run.toolResults[0]!, /1: one/);
  assert.match(run.toolResults[1]!, /Applied 1 edit/);
  assert.match(run.toolResults[2]!, /two/);
});

test("a denied edit changes nothing", async () => {
  const run = await runTurn(
    [{ tool: "editFile", input: { path: "a.txt", edits: [{ oldText: "one", newText: "two" }] } }],
    { "a.txt": "one\n" },
    false
  );
  assert.equal(run.asked, 1);
  assert.equal(run.after["a.txt"], "one\n");
});

test("secret files are refused without asking, and never reach the model", async () => {
  const run = await runTurn(
    [
      { tool: "readFile", input: { path: ".env" } },
      { tool: "runCommand", input: { command: "cat .env" } },
    ],
    { ".env": "KEY=hunter2" }
  );
  assert.equal(run.asked, 0);
  assert.equal(run.requests.length, 3);
  assert.doesNotMatch(JSON.stringify(run.requests), /hunter2/);
});

test("a failed edit goes back to the model as an error", async () => {
  const run = await runTurn(
    [{ tool: "editFile", input: { path: "a.txt", edits: [{ oldText: "nope", newText: "x" }] } }],
    { "a.txt": "one\n" }
  );
  assert.match(run.toolResults[0]!, /Could not find the exact text/);
});

test("repairs edits sent as a JSON string", async () => {
  const run = await runTurn(
    [{ tool: "editFile", input: { path: "a.txt", edits: JSON.stringify([{ oldText: "one", newText: "two" }]) } }],
    { "a.txt": "one\n" }
  );
  assert.equal(run.after["a.txt"], "two\n");
});

test("sends project instructions and full tool schemas", async () => {
  const run = await runTurn([], {});
  const [request] = run.requests;
  assert.match(request.messages[0].content, /Never run make compact/);
  const edit = request.tools.find((t: any) => t.function.name === "editFile");
  assert.deepEqual(Object.keys(edit.function.parameters.properties), ["path", "edits", "content"]);
});

test("stops at the step limit", async () => {
  const loop = Array.from({ length: 10 }, (): Reply => ({ tool: "readFile", input: { path: "a.txt" } }));
  const run = await runTurn(loop, { "a.txt": "one\n" }, true, 3);
  assert.equal(run.requests.length, 3);
});
