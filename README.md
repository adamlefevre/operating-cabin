# operating-cabin

`cabin` is a small terminal coding agent for open-weights models, built on the [Vercel AI SDK](https://ai-sdk.dev). It is an early version.

It reads files on its own, and asks before every edit and every command.

## Run it

You need Node 22.18 or later, `bash`, and a model behind an OpenAI-compatible endpoint (Ollama, vLLM, OpenRouter and similar). The model must support tool calling.

```bash
npm ci --ignore-scripts && npm link
```

Then, in the project you want to work on:

```bash
CABIN_MODEL=<model-id> cabin
```

| Variable | Meaning |
|---|---|
| `CABIN_MODEL` | Model ID, as your host names it. Required. |
| `CABIN_BASE_URL` | Endpoint. Default: `http://localhost:11434/v1` (Ollama). |
| `CABIN_API_KEY` | API key, if the endpoint needs one. |
| `CABIN_CONTEXT_SIZE` | Context window in tokens, to show how full it is. |
| `CABIN_MAX_STEPS` | Model calls allowed per turn. Default 40. |
| `CABIN_SHELL` | Shell for commands. Default `bash`. |

If the project has an `AGENTS.md`, cabin adds it to the instructions.

## Safety

- File tools stay inside the project folder, also through symlinks, and refuse `.env`, private keys and similar files.
- cabin blocks commands that name those files, push to `main` or `master`, force-push, or use `--no-verify`. These rules catch careless mistakes; they can be worked around.
- **Approval is not isolation.** An approved command runs with your own access to your files, network and logins. Read it before you press `y`.
- Commands don't get `CABIN_API_KEY`. They do get the rest of your environment.
- What the model reads goes to the endpoint you chose. Check that you may send it that code.

## Not there yet

Long sessions aren't shortened, so one can outgrow the model's context window. There are no saved sessions, slash commands or "always allow" option. Windows is untested.
