# Roadmap

What this repo is working on, in what order. Read it before starting work and update it in the pull request that finishes the work.

- Issues hold the detail; this file holds one line per task, linked to its issue if it has one.
- Finished tasks move to **Done** with their date and pull request.
- Only the owner sets epics, sprint dates and priorities. Anything unknown is written as `**Question:**`, never guessed.

## Current epic: model-agnostic terminal harness, milestone 1

**Goal:** a coding harness we wrote ourselves that runs on any provider's model, both in a terminal and headless. Design and full "Done when" list: [docs/harness-plan.md](docs/harness-plan.md).

It is built and tested offline. Still to do before it is done:

- [ ] Walk the interactive "Done when" list in a terminal
- [x] Run it live on a second provider
- [x] See it refuse a shell command in a live run

## Current sprint

**Dates:** week of 2026-12-21 to 2026-12-31

All tasks in this sprint are done.

## Next epic: sandbox

**Goal:** a headless run's shell commands run in a container with no network, no credentials and only the worktree mounted. Starts when milestone 1 is done, and comes before the tasks under "Next".

- [ ] [#24](https://github.com/adamlefevre/operating-cabin/issues/24) Run the harness's shell commands in a container

## Next

Grouped by what blocks what on GitHub, not by priority.

Ready to start:

- [ ] [#7](https://github.com/adamlefevre/operating-cabin/issues/7) Score the harness on a fixed task set

After #7:

- [ ] [#8](https://github.com/adamlefevre/operating-cabin/issues/8) Follow the project's own instructions in the harness
- [ ] [#9](https://github.com/adamlefevre/operating-cabin/issues/9) Let the harness find files by name
- [ ] [#10](https://github.com/adamlefevre/operating-cabin/issues/10) Show the result of an edit, and report cut lines
- [ ] [#11](https://github.com/adamlefevre/operating-cabin/issues/11) Refuse edits to unread or changed files

No issue yet:

- Later harness work: "Toward parity with Claude Code" in [docs/harness-plan.md](docs/harness-plan.md)

## Done

Newest first. Keep about ten; older entries stay in git history.

- 2026-12-30: Show how a command ended, without its colour codes ([PR 28](https://github.com/adamlefevre/operating-cabin/pull/28))
- 2026-12-30: Hide `SPARK_VLLM_API_KEY` from shell commands ([PR 27](https://github.com/adamlefevre/operating-cabin/pull/27))
- 2026-12-30: Let the harness use an OpenAI-compatible server ([#23](https://github.com/adamlefevre/operating-cabin/issues/23), [PR 25](https://github.com/adamlefevre/operating-cabin/pull/25))
- 2026-12-30: Remove the Electron desktop app, leaving the harness ([#21](https://github.com/adamlefevre/operating-cabin/issues/21), [PR 22](https://github.com/adamlefevre/operating-cabin/pull/22))
- 2026-12-26: Resume a harness run with feedback ([#12](https://github.com/adamlefevre/operating-cabin/issues/12), [PR 20](https://github.com/adamlefevre/operating-cabin/pull/20))
- 2026-12-26: Stop a harness run at a cost limit ([#6](https://github.com/adamlefevre/operating-cabin/issues/6), [PR 19](https://github.com/adamlefevre/operating-cabin/pull/19))
- 2026-12-26: Make the harness transcript explain each step ([#5](https://github.com/adamlefevre/operating-cabin/issues/5), [PR 18](https://github.com/adamlefevre/operating-cabin/pull/18))
- 2026-12-25: Show the focused repo in the window title ([PR 16](https://github.com/adamlefevre/operating-cabin/pull/16))
- 2026-12-24: Record which model served each harness step ([#4](https://github.com/adamlefevre/operating-cabin/issues/4), [PR 14](https://github.com/adamlefevre/operating-cabin/pull/14))
- 2026-12-24: Tell agent skills where issues, labels and domain docs live ([PR 13](https://github.com/adamlefevre/operating-cabin/pull/13))
- 2026-12-24: Add and remove repos from the sidebar ([PR 3](https://github.com/adamlefevre/operating-cabin/pull/3))
- 2026-12-24: Load a local `.env` for the harness and add the operator instruction ([PR 2](https://github.com/adamlefevre/operating-cabin/pull/2))
- 2026-12-24: Add the harness, milestone 1 steps 1 to 11 ([PR 1](https://github.com/adamlefevre/operating-cabin/pull/1))
