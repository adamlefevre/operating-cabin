# Roadmap

What this repo is working on, in what order. Read it before starting work and update it in the pull request that finishes the work.

- Issues hold the detail; this file holds one line per task, linked to its issue if it has one.
- Finished tasks move to **Done** with their date and pull request.
- Only the owner sets epics, sprint dates and priorities. Anything unknown is written as `**Question:**`, never guessed.

## Current epic: model-agnostic terminal harness, milestone 1

**Goal:** a coding harness we wrote ourselves that runs on any provider's model, both in a terminal and headless. Design and full "Done when" list: [docs/harness-plan.md](docs/harness-plan.md).

It is built and tested offline. Still to do before it is done:

- [ ] Walk the interactive "Done when" list in a terminal
- [ ] Run it live on a second provider
- [ ] See it refuse a shell command in a live run

**Question:** Is milestone 1 still the current epic? The open harness issues (#5 to #12) mostly go beyond it.

## Current sprint

**Dates:** **Question:** When does the sprint start and end?

- [ ] Show the focused repo in the window title (in progress, no issue)

**Question:** Which other tasks belong in this sprint? #5, #6 and #12 are the open issues that nothing blocks.

## Next

Grouped by what blocks what on GitHub, not by priority.

Ready to start:

- [ ] [#5](https://github.com/adamlefevre/operating-cabin/issues/5) Make the harness transcript explain each step
- [ ] [#6](https://github.com/adamlefevre/operating-cabin/issues/6) Stop a harness run at a cost limit
- [ ] [#12](https://github.com/adamlefevre/operating-cabin/issues/12) Resume a harness run with feedback

After #5 and #6:

- [ ] [#7](https://github.com/adamlefevre/operating-cabin/issues/7) Score the harness on a fixed task set

After #7:

- [ ] [#8](https://github.com/adamlefevre/operating-cabin/issues/8) Follow the project's own instructions in the harness
- [ ] [#9](https://github.com/adamlefevre/operating-cabin/issues/9) Let the harness find files by name
- [ ] [#10](https://github.com/adamlefevre/operating-cabin/issues/10) Show the result of an edit, and report cut lines
- [ ] [#11](https://github.com/adamlefevre/operating-cabin/issues/11) Refuse edits to unread or changed files

No issue yet:

- Later harness work: "Toward parity with Claude Code" in [docs/harness-plan.md](docs/harness-plan.md)
- Cockpit: a backlog and roadmap view, and starting sessions on macOS and Linux (from `CLAUDE.md`)

**Question:** Does the Electron cockpit stay? The harness plan leaves this open.

## Done

Newest first. Keep about ten; older entries stay in git history.

- 2026-12-24: Record which model served each harness step ([#4](https://github.com/adamlefevre/operating-cabin/issues/4), [PR 14](https://github.com/adamlefevre/operating-cabin/pull/14))
- 2026-12-24: Tell agent skills where issues, labels and domain docs live ([PR 13](https://github.com/adamlefevre/operating-cabin/pull/13))
- 2026-12-24: Add and remove repos from the sidebar ([PR 3](https://github.com/adamlefevre/operating-cabin/pull/3))
- 2026-12-24: Load a local `.env` for the harness and add the operator instruction ([PR 2](https://github.com/adamlefevre/operating-cabin/pull/2))
- 2026-12-24: Add the harness, milestone 1 steps 1 to 11 ([PR 1](https://github.com/adamlefevre/operating-cabin/pull/1))
- 2026-11-14: Scaffold the cockpit: issues across repos, cost estimates, repo focus
