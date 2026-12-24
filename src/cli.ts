#!/usr/bin/env node
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { runAgentTUI } from "@ai-sdk/tui";
import { loadConfig } from "./config.ts";
import { createAgent } from "./core/agent.ts";
import { createLocalWorkspace } from "./local/localWorkspace.ts";

const HELP = `cabin: a terminal coding agent for open-weights models

Run it in a project folder. It reads AGENTS.md there, if there is one.

  CABIN_MODEL         model ID, as your host names it (required)
  CABIN_BASE_URL      OpenAI-compatible endpoint (default http://localhost:11434/v1, Ollama)
  CABIN_API_KEY       API key, if the endpoint needs one
  CABIN_CONTEXT_SIZE  context window in tokens, to show how full it is
  CABIN_MAX_STEPS     model calls allowed per turn (default 40)
  CABIN_SHELL         shell for commands (default bash)`;

async function main(): Promise<void> {
  if (process.argv.length > 2) {
    console.log(HELP);
    process.exitCode = ["-h", "--help"].includes(process.argv[2]!) ? 0 : 1;
    return;
  }
  const config = loadConfig(process.env);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("cabin needs an interactive terminal.");

  const provider = createOpenAICompatible({
    name: "cabin",
    baseURL: config.CABIN_BASE_URL,
    apiKey: config.CABIN_API_KEY,
    includeUsage: true,
  });
  const workspace = await createLocalWorkspace(process.cwd(), {
    hideEnv: ["CABIN_API_KEY"],
    shell: config.CABIN_SHELL,
  });
  const agent = createAgent({
    model: provider(config.CABIN_MODEL),
    workspace,
    projectInstructions: (await workspace.read("AGENTS.md")) ?? undefined,
    maxSteps: config.CABIN_MAX_STEPS,
  });
  await runAgentTUI({ title: `cabin · ${config.CABIN_MODEL}`, agent, contextSize: config.CABIN_CONTEXT_SIZE });
}

main().catch((error: unknown) => {
  console.error(`cabin: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
