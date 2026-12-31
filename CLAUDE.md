# Operating Cabin

A model-agnostic terminal coding harness. TypeScript, pnpm.
Sibling of the `home` repo.

## Layout

- `src/harness/`: the harness. Plan and status: `docs/harness-plan.md`.
  - `types.ts`: our own contracts. `loop.ts`: the agent loop; it never touches a terminal.
  - `model.ts`: the only file that imports the AI SDK. `tools.ts`, `prompt.ts`.
  - `guard.ts`: secret-file names, blocked shell commands, and the provider keys hidden from commands. Don't loosen it without being asked, and test each rule both ways: what it blocks and what it must let through.
  - `cli.ts` + `permissions.ts`: interactive caller. `headless.ts`: JSON-lines caller, linked git worktrees only. `runs.ts`: saved headless runs, in the home folder and never in a repo. `main.ts`: entry point.

## Conventions

- This repository is public on GitHub. Never commit secrets, private code or employer information.
- Never read tokens or `.env` files.

## Commands

- `pnpm test` (vitest, offline), `pnpm typecheck`
- `pnpm harness --model provider:model` (or set `HARNESS_MODEL`); `pnpm harness --help` for headless flags. Provider keys come from the environment; the harness never reads them itself, except that `model.ts` passes `OPENAI_COMPATIBLE_API_KEY` to its provider package.

## Making changes through the harness

Ordinary changes to this repo go through the harness, so that its faults show up and get fixed. Details: "Claude Code as operator" in `docs/harness-plan.md`.

1. Create a git worktree on a new branch for the task.
2. From the main checkout, run `pnpm -s harness --headless --cwd <worktree> "<task>"`. Stdout is JSON lines; save it as the transcript. Leave `--allow-shell` off unless the task needs a command.
3. Read the transcript and the diff, then run `pnpm test` and `pnpm typecheck` yourself. Nothing reaches a real branch until the diff has been reviewed.
4. If the result is bad, find the cause in the transcript (system prompt, tool description, tool result), fix it in the harness and rerun. If the harness is not at fault, send what failed back to the same run: `pnpm -s harness --headless --resume <run> "<feedback>"`, with `<run>` from its stop line.

Exceptions: change `src/harness/` directly, never through the harness, and work directly when the owner asks for that. When you switch back to working directly, say why in one line.

A local `.env` (git-ignored, template in `.env.example`) holds `AI_GATEWAY_API_KEY` and `HARNESS_MODEL`. Node loads it for `pnpm harness`; never open it.

## Roadmap

Read `roadmap.md` before starting work. In the pull request that finishes a task, move it to Done with the date and PR link. Don't set epics, sprint dates or priorities yourself; write a `**Question:**` for the owner.

## Agent skills

### Issue tracker

Issues and specs live in this repo's GitHub Issues, through the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root, both created when first needed. See `docs/agents/domain.md`.
