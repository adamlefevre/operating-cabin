# Operating Cabin

A coding harness for the terminal that runs on any provider's model. It reads and searches the files in a directory, edits them and runs PowerShell commands, either with you approving each change or headless with nobody present. The agent loop is written here rather than taken from a library. Design and status: [docs/harness-plan.md](docs/harness-plan.md).

It is written for Windows.

## Set up

Needs Node 24 and a recent pnpm (CI uses 12.21.0; pnpm 9 does not work).

    pnpm install
    Copy-Item .env.example .env

Fill in `.env`, which git ignores:

- `AI_GATEWAY_API_KEY`: a Vercel AI Gateway key
- `HARNESS_MODEL`: the model to use, as `provider:model`, for example `gateway:<vendor>/<model>`

The provider is `gateway`, `anthropic`, `openai` or `openai-compatible`. For `anthropic` and `openai`, set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in `.env` or the environment. There is no default model. Live runs on a paid provider cost money.

`openai-compatible:<model id>` uses a server that speaks the OpenAI Chat Completions API, such as vLLM. Set these in `.env` or the environment:

- `OPENAI_COMPATIBLE_BASE_URL`: the server's address, usually ending in `/v1`, for example `http://localhost:8000/v1`. Required.
- `OPENAI_COMPATIBLE_API_KEY`: the server's key. Leave it out if the server needs none.

This provider never uses `OPENAI_API_KEY` or `OPENAI_BASE_URL`. It reports tokens but no cost, so a run with `--max-cost` stops with an error after its first step that calls a tool.

## Run it in a terminal

    pnpm harness
    pnpm harness --model provider:model --cwd <dir>

Type a request. The harness asks before every edit and shell command, showing the diff or the exact command; a refusal goes back to the model. Ctrl+C stops the current turn. `exit`, or Ctrl+C at the prompt, quits.

## Run it headless

    pnpm -s harness --headless --cwd <worktree> "<task>"

The directory must be a linked git worktree (`git worktree add`), so the file tools can't write to the main checkout. Output is one JSON object per line on stdout.

- Shell commands are refused unless passed exactly with `--allow-shell "<command>"` (repeatable).
- `--max-steps <n>` caps the model steps.
- `--max-cost <dollars>` stops once the reported cost reaches the limit. The last step can go over. Only `gateway` reports costs, so with another provider the run stops with an error after its first step that calls a tool.
- `--resume <run> "<feedback>"` carries on an earlier run, using the `run` value from its start or stop line. Allowed commands and limits must be passed again.

Exit codes: 0 done, 2 step cap, 3 aborted, 4 error, 5 cost limit, 1 usage or start-up error.

Runs are saved in `~/.operating-cabin/harness-runs/`. They hold file contents and command output, and nothing deletes them.

`pnpm harness --help` lists every option.

## Safety

There is no sandbox. The file tools refuse paths outside the working directory, `.git`, `.env` and `.env.*` files (templates such as `.env.example` excepted) and credential files, and commands don't inherit the provider keys listed in `HIDDEN_ENV` in `src/harness/guard.ts`. A key under any other name is inherited. Even a listed key can still be looked up by a command if it is saved in your Windows user environment variables. A shell command you approve or allow can still read and change anything you can, so read it first. A worktree keeps edits reviewable; it does not contain a process.

## Develop

    pnpm typecheck
    pnpm test

The tests run offline.
