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
  - `cli.ts` + `permissions.ts`: interactive caller. `headless.ts`: JSON-lines caller, linked git worktrees only. `main.ts`: entry point.

## Conventions

- This repository is public on GitHub. Never commit secrets, private code or employer information.
- Auth is whatever `gh` is logged in as. Never read tokens or `.env` files.
- Cost figures are estimates. `DEFAULT_PRICES` in `cost.ts` are unverified placeholders; override per model in `prices.json` (userData dir). Models without a price show `?`, never a silent $0.
- Transcripts stream each assistant message over several lines with one `message.id`; always dedupe by id (last wins).
- `openUrl` only accepts `https://github.com/` URLs. Keep the renderer untrusted.

## Commands

- `pnpm test` (vitest, offline), `pnpm typecheck`, `pnpm build`, `pnpm dev`
- `pnpm harness --model provider:model` (or set `HARNESS_MODEL`); `pnpm harness --help` for headless flags. Provider keys come from the environment; the harness never reads them itself.

## Not built yet

Backlog/roadmap view, adding repos from the UI (edit `config.json` for now), macOS/Linux session launch.
