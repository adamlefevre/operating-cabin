# Operating Cabin

A desktop cockpit for Claude Code. Run it alongside your terminal to see:

- open GitHub issues across all your repos, filterable by label, with a button that opens a Claude session on one
- estimated cost per session, per repo and in total, from Claude Code's local transcripts
- a repo focus toggle that filters everything above

The window title is `<owner>/<repo> - Operating Cabin` while a repo is focused, so time trackers that record window titles can tell which repo you are in.

## Run

Needs Node, pnpm and the `gh` CLI logged in.

    pnpm install
    pnpm dev

Add or remove repos from the sidebar using each repo's GitHub slug (`owner/name`) and absolute local checkout path. Settings are stored in `config.json` in the app's data folder (`%APPDATA%\operating-cabin\config.json` on Windows).

## Cost accuracy

Costs are estimates. The built-in per-token rates are placeholders. Put real rates in `prices.json` next to `config.json`:

    { "claude-sonnet-5-5": { "input": 3, "output": 15, "cacheRead": 0.3, "cacheWrite5m": 3.75, "cacheWrite1h": 6 } }

Rates are USD per million tokens.
