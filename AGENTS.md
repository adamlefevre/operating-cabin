# operating-cabin

A terminal coding agent for open-weights models, on the Vercel AI SDK. See `README.md` for use and limits.

## Layout

- `src/core/`: the agent, its tools and the approval policy. It must not import from `src/local/`, `@ai-sdk/tui` or a model provider, so another front end can reuse it with its own `Workspace`.
- `src/local/`: the `Workspace` on the local disk.
- `src/config.ts`, `src/cli.ts`: environment variables and the terminal app.
- `tests/`: offline tests. `mockModelServer.ts` plays back scripted model replies.

## Commands

- `npm test` runs the tests, `npm run typecheck` the type-check. Run both before finishing a change.
- Node runs the TypeScript directly, so there is no build. Use only syntax that can be erased (no enums or parameter properties), and `.ts` in imports.

## Rules

- This repository is public. Never commit secrets, private code or employer information.
- Tests stay offline. None may call a real model or service.
- Every edit and command needs the user's approval. Don't loosen `src/core/policy.ts` without being asked, and test each rule both ways: what it blocks and what it must let through.
- Check AI SDK calls against `node_modules/ai/docs/`; the API changes often.
- `src/core/editMatching.ts` is third-party code. Keep `NOTICE` and `third_party/` with it.
