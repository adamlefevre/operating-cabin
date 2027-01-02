# Operating Cabin

Electron desktop cockpit for running Claude Code across many repos. TypeScript, React, Tailwind v4, pnpm.
Sibling of the `home` repo; mirrors church-triumphant's layout.

## Layout

- `src/shared/types.ts`: types and the `Api` contract between UI and core. `match.ts`: pure helpers shared with the UI.
- `src/core/`: no Electron imports, so it runs under plain Node in tests.
  - `config.ts`: JSON config (repo list, focus) in the Electron userData dir.
  - `github.ts`: open issues via the `gh` CLI (`gh issue list --json`). The `Exec` is injectable; tests never call real `gh`.
  - `cost.ts`: session cost estimates parsed from `~/.claude/projects/*/*.jsonl` transcripts.
  - `launch.ts`: opens Windows Terminal in a repo's checkout running `claude`.
  - `core.ts`: implements `Api`.
- `src/main/`: Electron main; exposes the core over IPC channels named `api:<method>`.
- `src/preload/`: the `window.cabin` bridge. Keep its method list in sync with `src/main/index.ts` and `Api`.
- `src/renderer/`: React UI. `state.ts` (zustand), `App.tsx`.
- `src/harness/`: a model-agnostic terminal coding harness, separate from the cockpit (no Electron imports, not in `pnpm build`). Plan and status: `docs/harness-plan.md`.
  - `types.ts`: our own contracts. `loop.ts`: the agent loop; it never touches a terminal.
  - `model.ts`: the only file that imports the AI SDK. `tools.ts`, `prompt.ts`.
  - `guard.ts`: secret-file names, blocked shell commands, and the provider keys hidden from commands. Don't loosen it without being asked, and test each rule both ways: what it blocks and what it must let through.
  - `cli.ts` + `permissions.ts`: interactive caller. `headless.ts`: JSON-lines caller, linked git worktrees only. `runs.ts`: saved headless runs, in the home folder and never in a repo. `main.ts`: entry point.
  - `score.ts` + `score-tasks.ts`: scores the harness on fixed tasks; `score-main.ts` is its entry point. The checks compare text and must never run code from a worktree.

## Conventions

- This repository is public on GitHub. Never commit secrets, private code or employer information.
- Auth is whatever `gh` is logged in as. Never read tokens or `.env` files.
- Cost figures are estimates. `DEFAULT_PRICES` in `cost.ts` are unverified placeholders; override per model in `prices.json` (userData dir). Models without a price show `?`, never a silent $0.
- Transcripts stream each assistant message over several lines with one `message.id`; always dedupe by id (last wins).
- `openUrl` only accepts `https://github.com/` URLs. Keep the renderer untrusted.

## Commands

- `pnpm test` (vitest, offline), `pnpm typecheck`, `pnpm build`, `pnpm dev`
- `pnpm harness --model provider:model` (or set `HARNESS_MODEL`); `pnpm harness --help` for headless flags. Provider keys come from the environment; the harness never reads them itself.
- `pnpm -s harness:score --model gateway:<vendor>/<model>`: score the harness on the fixed tasks. It spends money, so run it only with the owner's go-ahead.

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

## Not built yet

Backlog/roadmap view, macOS/Linux session launch.

## Agent skills

### Issue tracker

Issues and specs live in this repo's GitHub Issues, through the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root, both created when first needed. See `docs/agents/domain.md`.
