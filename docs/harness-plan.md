# Plan: model-agnostic terminal harness, milestone 1

**Order of work:** `roadmap.md` tracks the current epic, sprint and what is next. This file holds the design.

**Repo:** `operating-cabin` (pnpm, TypeScript, Windows). Read `CLAUDE.md` first. Base new work on `scaffold`.

**Why:** the owner wants a model-agnostic coding harness and wants to learn how one works, so we write the agent loop ourselves. No Claude Agent SDK, and no agent helpers from any library.

**Later vision:** one loop, two front ends.

- **Interactive:** the owner's primary dev tool, used with github.com/mattpocock/skills to file `ready-for-agent` issues.
- **Factory:** the same loop run headless in a sandbox, picking up those issues and implementing them with no human present.

So the loop must never assume a terminal or a human. See "Toward parity with Claude Code" for how the interactive side grows after this milestone.

Milestone 1 also ships a minimal headless caller so that Claude Code can operate the harness while it is being built. See "Claude Code as operator".

## Done when

In a terminal, the harness:

- reads a file in this repo and explains it
- searches the repo for a symbol and reports where it is
- edits a file after the owner approves a shown diff
- runs a shell command (for example `pnpm test`) after approval
- carries on sensibly when the owner refuses an edit or command
- switches provider by changing one setting

Headless, started by Claude Code in a git worktree, the harness:

- makes a small edit from a prompt given as an argument, with no terminal input
- writes its events as JSON lines and exits with a code that says why it stopped
- refuses shell commands that are not on the allowlist, and carries on

## Open decisions (owner)

- **Repurpose or add alongside (decided 2026-12-25: the cockpit stays for now).** This plan adds `src/harness/` next to the Electron cockpit and leaves the cockpit untouched. If the cockpit is to be removed, do that as a separate change, and update `CLAUDE.md`, `README.md` and the package name with it.
- **Second provider.** Anthropic and OpenAI are assumed.
- **Open-model endpoint: Vercel AI Gateway (decided; replaced OpenRouter because the owner has Vercel credits).** Reached through `gateway` from the `ai` package, which reads `AI_GATEWAY_API_KEY` itself. Use an API key, not the OIDC token from `vercel env pull`, which lives in a `.env` file.
- **Starting model.** Not chosen yet, so the harness has no built-in default: pass `--model provider:model` or set `HARNESS_MODEL` (for example `gateway:<vendor>/<model>`). Add a default to `model.ts` once one is chosen.

## Decisions

- Vercel AI SDK (`ai`) is only the provider layer. Check its current docs before coding, including which `zod` version it expects.
- Tools are declared without `execute`, so the SDK stops after each step; our loop approves, runs and returns each call. Do not use the SDK's multi-step or tool-approval features.
- `loop.ts` depends on a small model interface of our own. Only `model.ts` imports the AI SDK. Tests use a fake that implements our interface, with no SDK involved.
- `loop.ts` also takes its approval policy and its output sink as arguments. It never imports readline, never touches `process.stdin`/`stdout`, and never calls `process.exit`. The terminal is one caller; the factory will be another, with a policy that approves without asking and a sink that writes a log.
- An approval policy is one function: given a tool call, return allow or refuse-with-reason. Milestone 1 ships two: the interactive one and the worktree one (step 10). An allow-everything policy exists only in tests until there is a sandbox to run it in.
- The worktree policy never asks. It allows `read`, `search` and `edit`, which the path rules already confine to the working directory. It refuses every shell command unless the caller passed an allowlist, and then allows only exact matches. A refusal goes back to the model with the reason.
- Code lives in `src/harness/`, with no Electron imports. Plain line-based input and output for now, through one shared readline interface for prompts and approvals, owned by `cli.ts` and `permissions.ts`.

## Steps

1. **Dependencies.** Add `ai`, the two provider packages, an OpenAI-compatible provider package for the open-model endpoint (check the AI SDK docs for the current one), `zod` and `tsx`; add a `pnpm harness` script.
2. **`model.ts`.** Define our model interface (messages and tool definitions in; a stream of text, tool calls and token usage out; accepts an abort signal). Implement it over the AI SDK, built from one `provider:model` setting (flag or environment variable) with a stated default.
3. **`loop.ts`.** Stream the reply, collect tool calls, run them, append results, repeat until a step has no tool calls. Inputs: model, tools, approval policy, output sink (events for text, tool calls, results and usage), abort signal, history. It returns the updated history and why it stopped (done, turn cap, aborted, error). Rules:
   - Every tool call gets exactly one result, including when a step has several calls, a call is refused, or a tool throws.
   - Append the provider's own response messages to the history instead of rebuilding them, so reasoning blocks round-trip.
   - The loop only reacts to the abort signal. Mapping Ctrl+C to it (first press aborts the turn, a second at the prompt exits) belongs to `cli.ts`.
   - If an abort or the turn cap lands after the model requested tools, give each unanswered call an "interrupted" result (or drop a partial assistant message) so the history stays valid for the next request.
   - Emit token usage to the sink after each step.
4. **`tests/harness.test.ts`, loop part.** Fake model, fake policy (allow all, refuse all) and a recording sink, offline. This is also the proof that the loop runs with no terminal. Cover: plain reply, single and multiple tool calls in a step, refusal, tool error, turn cap, abort mid-step, and that the history is valid after each of the last three.
5. **`prompt.ts`.** System prompt: working directory, OS, that the shell is PowerShell, how each tool behaves and its limits, and that edits and commands need approval.
6. **`tools.ts`.**
   - `read`: a file, with optional line range. Output capped; say when it was truncated.
   - `search`: a pattern over the working directory, in Node (no external binary). Skip `.git`, `node_modules`, `out`, `dist` and binary files. Cap the number of matches.
   - `edit`: exact string replacement that must match once; fail with a clear message on zero or several matches. An empty old string on a path that does not exist creates the file.
   - `shell`: one named PowerShell executable (`powershell.exe` 5.1 unless the owner prefers `pwsh`), run in the working directory, with a timeout, capped output, and the whole process tree killed on timeout or abort (`taskkill /T /F`).
   - Paths: resolve to a real path (following junctions and `..`) and compare case-insensitively against the real working directory; refuse anything outside. Refuse `.env*` files in `read`, `search` and `edit`.
7. **`permissions.ts`.** The interactive approval policy. Ask before every edit and every shell command. For an edit, show the diff; for a command, show the exact command. A refusal goes back to the model as that call's tool result.
8. **Tests, tools part.** Path limits (`..`, absolute paths outside, junction, case differences, `.env`), edit match rules, output caps, search ignore list. Shell runs through an injected executor, as `github.ts` does with `Exec`.
9. **`cli.ts`.** The interactive front end: read a prompt, call the loop with the interactive policy and a sink that prints text, tool calls and usage as they stream, keep the history in memory. All terminal code lives here and in `permissions.ts`.
10. **`headless.ts`.** The second caller, reached with `pnpm harness --headless "<prompt>"`.
    - Prompt from the argument. Never reads stdin.
    - Sink writes one timestamped JSON object per line to stdout: text, tool calls, results, refusals, usage, and a final line with the stop reason. Nothing else goes to stdout.
    - Exit code: 0 for done, a distinct non-zero code each for turn cap, aborted and error.
    - A step cap, with a default and a flag to change it.
    - Uses the worktree policy. `--allow-shell "<command>"` (repeatable) adds exact commands to the allowlist; without it, every shell command is refused.
    - Refuses to start unless the working directory is a linked git worktree (its `.git` is a file, not a directory), so a run can never write to the main checkout.
11. **Tests, headless part.** Worktree policy (file tools allowed, shell refused, allowlist exact-match only), the worktree check, the JSON-lines shape and the exit codes, all with the fake model.

## Status

Steps 1 to 11 are built and covered by `pnpm test` (offline). On 2026-12-24 one headless run in a worktree succeeded on `gateway:vercel/auto`, started by Claude Code with the diff reviewed, and the "use the harness" instruction was added to `CLAUDE.md`. Not yet done: the interactive walk of the "Done when" list, a live run on a second provider, and a live shell refusal (the model in that run never tried a command). What differs from the steps above:

- **A local `.env` is loaded by Node, not by the harness.** The `harness` script passes `--env-file-if-exists=.env`, so the key and `HARNESS_MODEL` can live in a git-ignored `.env` (template: `.env.example`). The harness code still never reads the file.

- **`main.ts` is the entry point.** It parses arguments and calls `cli.ts` or `headless.ts`. Our own contracts (model, tool, policy, sink) are in `types.ts`.
- **`--cwd <dir>`.** A fresh worktree has no `node_modules`, so a headless run is started from the main checkout and pointed at the worktree: `pnpm -s harness --headless --cwd <worktree> --model <provider:model> "<task>"`. The worktree check applies to that directory. pnpm's own banner goes to stderr, so stdout is JSON lines only.
- **No default model.** See "Open decisions".
- **Exit codes.** 0 done, 2 step cap, 3 aborted, 4 error, 5 cost limit reached; 1 is a usage or start-up error, with the message on stderr.
- **`.git` is refused by the file tools**, as well as `.env*`, so a run cannot rewrite a worktree's `.git` file or hooks.
- **A refusal or tool error goes back as an `error-text` tool result**, starting with "Refused:" for a refusal, not as the SDK's `execution-denied` type, which not every provider handles.
- **`guard.ts`** holds rules that apply under both policies: the file tools refuse private keys and credential files as well as `.env*` (templates such as `.env.example` are allowed); shell commands that name a secret file, force-push, push to `main` or `master`, or use `--no-verify` are refused without asking, even when allowlisted; and shell commands do not inherit the provider keys.
- **Each step's usage says what served it.** As well as tokens, the usage event carries `model`, `provider`, `generationId` and `cost` (US dollars) from the AI Gateway's response metadata; fields the provider does not report are left out. Direct providers give only `model`, which the SDK sets to the requested model if the response names none. Headless writes all of them on the usage line; the interactive line shows the model. If the gateway marks no attempt as successful, `model` falls back to its routing name, which can be the router itself.
- **Each step's usage also says where its tokens went.** `reasoningTokens` (part of `outputTokens`), `cachedInputTokens` (part of `inputTokens`) and `finishReason`. Only the amount of reasoning is recorded, never its text. A count the provider did not report is left out: some AI SDK provider packages turn a missing count into 0, so `model.ts` keeps a zero only when the provider's own usage object has that count.
- **Every headless line starts with `time`**, an ISO 8601 UTC timestamp of when it was written, including the start and stop lines. A model step runs from the line before it (the start line, or the last tool result) to its usage line, so the gap between those two times is how long the model took, hidden reasoning included. The loop's events carry no time; `headless.ts` adds it.
- **`--max-cost <dollars>` stops a headless run at a cost limit** (stop reason `cost-limit`, exit code 5).
  - The loop adds up the `cost` each step reports and starts no further step once the total reaches the limit. A step's cost is only known after it finishes, so the last step can go over. The tool calls of that last step still run, as they do at the step cap, so every call has its real result.
  - A run whose last step finishes the task is `done`, even if that step reached the limit.
  - If a step reports no cost, a `warning` line says the limit cannot be enforced, and the run stops with reason `error` (exit code 4) instead of spending without a limit. If that step also finished the task, the run is `done`, with the warning. Only `gateway` reports costs, so a direct provider stops after its first step that calls a tool.
- **The stop line says what the run cost.** `knownCost` is the sum of the reported costs in US dollars, and `stepsWithoutCost` counts the steps that reported none, including one cut short by an abort or an error. When that count is not 0, the run may have cost more than `knownCost`.
- **`--resume <run> "<feedback>"` carries on an earlier headless run** in its own worktree, with the feedback as the next user message. The operator reviews the diff, runs the tests, and sends back what failed. This is preferred to letting the model run the tests, which would execute code it just wrote with the owner's full access.
  - `runs.ts` saves every headless run as `~/.operating-cabin/harness-runs/<run>.json`: the full history with the provider's own messages, the model setting and the worktree. The files hold file contents and command output, and this repo is public, so they never go in a repo. Nothing deletes them.
  - The run id is `run` on the start and stop lines. A resumed run keeps its id and replaces its saved file, so it can be resumed again. Its start line has `resumed: true`.
  - A run is saved before its first step and again when it ends, so one that ended as done, at a cap, aborted or in error can be resumed. One killed outright keeps only what it started with. If the last save fails, a `warning` line says so and the stop line has no `run`.
  - It keeps the run's model unless `--model` is given; `HARNESS_MODEL` is not used. `--allow-shell`, `--max-steps` and `--max-cost` are not kept and must be passed again; `--max-cost` and `knownCost` count only the resumed part.
  - A missing or damaged run is a start-up error (exit code 1). A worktree that no longer exists is a stop line with reason `error` (exit code 4). Neither calls the model.
  - The harness does not track which files the model has read. The headless system prompt tells it to read a file again after feedback. When tracking is added (issue 11), a resumed run must start with none, because the operator may have changed files in between.
  - With `openai:`, the history refers to earlier replies by an id that OpenAI holds, so resuming also depends on OpenAI still having them.
- **`pnpm -s harness:score --model gateway:<vendor>/<model>` scores the harness on a fixed task set**, so that a prompt or tool change can be compared with a baseline. It calls a real model and costs money, so it is not part of `pnpm test`; the scoring itself is tested offline in `tests/harness-score.test.ts`.
  - The tasks are in `score-tasks.ts`: `explain` (find and explain code, and state three facts from it; only the facts are judged), `two-file-edit` (rename a function) and `fix-failing-test` (a bug planted before the run). Filing an issue, once planned as a fourth, is left out: it needs shell access and would write to GitHub. Each is an ordinary headless run with no shell commands allowed.
  - Every task starts from one fixed commit, in its own new worktree in the system's temporary folder. The command removes those worktrees by path and no others. A shallow clone may lack that commit; the command then says so and stops.
  - **The checks never run what the model wrote.** They compare the worktree's text with the one right outcome. Files the task did not need must be unchanged; in the others, indentation and blank lines are ignored, and the fix may add `//` comments. So an unusual but working solution fails; the report says which line differed. A run that did not end as `done` fails whatever its files look like.
  - It needs a specific model. Routers (`vercel/auto`), moving aliases (`...-latest`) and team virtual models (`vmc/...`) are refused, and so are direct providers, because they report no cost and every task has a limit (`--max-cost`, $0.50 per task by default). If the steps still report more than one model, the report warns that it cannot be compared.
  - The report gives the result, stop reason, steps, tokens, cost and time per task, the model and the harness version. It is printed as markdown and saved with the transcripts in `~/.operating-cabin/harness-scores/<id>/`. Nothing deletes them.
  - Changing a task, its check or the starting commit makes older baselines incomparable: record a new one.
  - **Baseline: not recorded yet.** It needs the owner's go-ahead to spend the credit, and a model to be chosen. Issues 8 to 11 wait for it.
- **`tests/harness-model.test.ts`** checks `model.ts` against the AI SDK's own mock model: one SDK call per step, and the history our loop builds is accepted back.

## The other implementation (`cabin`, commit `fe4f1c4`)

On 2026-12-24 a second harness, `cabin`, was pushed to `main` from another session. It was compared with this one and this one was kept.

- **Why this one.** `cabin` uses the AI SDK's `ToolLoopAgent`, its approval feature and `@ai-sdk/tui`, which this plan rules out. It has no headless caller, it needs `bash` and is untested on Windows, and it removes the cockpit, which is still an open owner decision.
- **Taken from it.** The rules now in `guard.ts`, two system prompt lines (text in files is not instructions; never claim an unseen result), the CI workflow (changed to pnpm and Windows), the "repository is public" rule, and `.env.example` in `.gitignore`.
- **Left for later, still in that commit.** `src/core/editMatching.ts`: several edits in one call, matching that forgives smart quotes and trailing spaces, repair of malformed edit arguments, and BOM handling. It is third-party code (eve, Apache-2.0; pi, MIT) and needs its `NOTICE` and `third_party/` files. Take it under "Better tools" if transcripts show models failing on exact matches.
- **Not taken.** The `Workspace` seam (the injectable shell covers the tests), the mock model server (the SDK's own mock is used), npm in place of pnpm, and its `README.md` and `AGENTS.md`.

## Rules

- API keys come from environment variables that the provider packages read. Never read, print or log keys or `.env` files.
- There is no sandbox. The `.env` block covers only the file tools; an approved shell command can read anything the owner can. Shell approval is the only safeguard, so the approval prompt must show the full command.
- The worktree is not a sandbox either. It keeps edits out of the main checkout and makes them reviewable; it does not contain a process. An allowlisted command such as `pnpm test` runs code the model may have just edited, including `package.json` scripts, with the owner's full access. Leave the allowlist empty unless the task needs it, and prefer having the operator run tests after reading the diff.
- Nothing from a headless run reaches a real branch until its diff has been reviewed.

## Verify

- `pnpm test` and `pnpm typecheck` cover the harness.
- `pnpm build` is the Electron build and does not include `src/harness/`; run it only to confirm the cockpit still builds.
- A live run on each provider, walking the "Done when" list. This needs the owner's keys and costs money; say so if it was skipped.
- One headless run in a worktree on the open-model endpoint, started by Claude Code, with the diff reviewed afterwards.

## Not in this milestone

Saved sessions (added since for headless runs: see `--resume` under Status), persistent token log, prompt caching, loading `CLAUDE.md`/`AGENTS.md`, compaction, skills, Ink UI, the sandbox, the allow-everything policy outside tests, a spend cap (added since: see `--max-cost` under Status), and the factory itself.

## Claude Code as operator

Claude Code cannot replace its own tools with the harness, but it can delegate to it: it starts a headless run through its shell tool, then reads the JSON-lines transcript and the worktree diff. The point is that Claude Code sees where another model goes wrong in this harness and can fix the cause.

**The cycle**

1. Create a git worktree for the task.
2. From the main checkout, run `pnpm -s harness --headless --cwd <worktree> --model <provider:model> "<task>"`, with the model set to the one under test.
3. Read the transcript and the diff. Run `pnpm test` and `pnpm typecheck` from outside the run.
4. If the result is good, the owner merges it. If not, find the cause in the transcript: usually the system prompt, a tool description or what a tool result said. Fix that in the harness and rerun. If the harness is not at fault and the work only needs correcting, send what failed back to the same run: `pnpm -s harness --headless --resume <run> "<feedback>"`, then repeat from step 3.

**What goes through the harness, and what does not**

- Ordinary changes to this repo go through the harness, as dogfooding.
- Changes to `src/harness/` itself are made by Claude Code directly. A broken harness cannot repair itself.
- The fixed task set is run with `pnpm -s harness:score` after any prompt or tool change (see Status).

**Costs and limits**

- A delegated change is slower and often worse than a direct one, and both models are paid for. The return is a better harness, not a better change.
- "Use the harness" is an instruction in `CLAUDE.md` that Claude Code follows; nothing enforces it. Add that instruction when step 10 works, not before.
- Claude Code's own permission prompt shows the `pnpm harness` command, not what the inner model will do. The worktree policy and the diff review are the safeguards.

## Toward parity with Claude Code

Guiding notes for the milestones after this one. Full parity is not the goal; the goal is that the owner stops reaching for Claude Code for everyday work.

**How to steer**

- Use the harness on this repo every day. Each time you switch back to Claude Code, write one line saying why. That list is the backlog, in priority order by how often a reason repeats.
- Most of the gap is in the system prompt, the tool descriptions and what tool results say, not in the loop. When the model behaves badly, read the transcript and fix the wording first.
- Keep a small fixed set of tasks (built: `pnpm -s harness:score`, see Status) and rerun it on each model after any prompt or tool change. Without this, "better" is a feeling, and a change that helps one model can quietly hurt another.
- Every feature must work headless or be clearly interactive-only. If it needs a human, it goes through the approval policy or the sink, never straight to the terminal.

**Suggested order**

1. **Project instructions.** Load `AGENTS.md` and `CLAUDE.md` from the working directory into the system prompt. Small, and it changes behaviour more than anything else here.
2. **Skills.** List each skill's name and description in the system prompt; the model reads the skill file when it applies. Needed for the issue-filing workflow. Expect to adapt skills that assume Claude Code tools.
3. **Ask-the-owner tool.** A tool that puts a question to the owner and returns the answer. Interview-style skills depend on it. Headless, it returns "no one is available; decide and note your assumption".
4. **Prompt caching.** Without it, every step pays full price for the whole history. Providers differ in how it is switched on, so it belongs in `model.ts`. Show cached versus uncached tokens in the usage line.
5. **Remembered approvals.** "Always allow `pnpm test`" and a list of read-only commands that never ask. Approval fatigue is what makes people stop reading prompts, which defeats the safeguard.
6. **Saved sessions.** Append each message to a JSONL file as it happens; resume by replaying it. This also gives the factory its run log. Headless runs are already saved whole and can be resumed (`--resume`); interactive ones are not.
7. **Compaction.** When the history nears the context limit, replace the older part with a model-written summary and keep recent messages as they are. Test that tool calls and their results are never split across the cut.
8. **Better tools.** A file-name glob tool; refuse an edit when the file changed since it was last read; a replace-all option; run read-only calls from one step in parallel; let a long command run in the background.
9. **Headless entry point, finished.** Milestone 1 has the minimal one. The cost limit is built (`--max-cost`). Add prompt from stdin and the sandbox. This is the factory's front door; the allow-everything policy is only enabled inside the sandbox.
10. **Subagents.** The same loop with a fresh history and a narrower tool set, returning only a summary. Mainly for wide searches that would otherwise flood the context.
11. **Todo list and plan mode.** A todo tool keeps long tasks on track; plan mode is a policy that refuses edits and commands.
12. **Later:** MCP servers, hooks, the Ink UI. Useful, but none of them is why the tool would feel worse than Claude Code.

**Known limits of being model-agnostic**

- Prompts and tool shapes that suit one model can be mediocre on another. Allow per-provider overrides of the system prompt and tool descriptions instead of chasing one wording for all.
- Provider-specific features (caching controls, reasoning settings, server-side tools) stay behind `model.ts`. If one leaks into `loop.ts`, the seam is wrong.
