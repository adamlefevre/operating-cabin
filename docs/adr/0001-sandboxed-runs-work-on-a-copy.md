# ADR 0001: Sandboxed runs work on a copy and hand back a change set

**Status:** proposed on 2026-12-31, for the owner to accept, change or reject. Nothing here is built.

**Scope:** the sandbox epic: the container for shell commands (#24), the factory's sandbox, and the allow-everything policy.

**Bar:** no known way out, shown by tests. This is not a claim that the design is flawless. "What this does not cover" lists what no test here can show.

## Context

The factory will run the harness headless on `ready-for-agent` issues with nobody present. The first sandbox (#24, branch `friday/2026-12-30-sandbox-shell`, not merged) runs each shell command in a container with no network, and mounts the owner's worktree into it.

That mount is the weak point. Whatever a command writes lands on the owner's disk, where the owner's git, editor and test runner read it later. The `.git` lock, the `.GIT` and `GIT~1` spellings, the ban on submodules and finding 1 of the review are four patches for that one choice, and the review found the next hole within a day.

The owner's answers that shape this record (2026-12-31):

- The epic covers the factory's sandbox and the allow-everything policy.
- `gateway` is enough for factory runs. The Spark is an ARM64 DGX Spark with nothing set up yet, and should find a use.
- Whether commands need the network is not known yet.
- Up to 500 US dollars a month is acceptable.
- Runs start from the owner or from a label, and the owner wants the prompt vetted before it reaches the sandbox.
- Keeping `--sandbox` for local runs is wanted but not a strong requirement.
- The factory opens a pull request. It is not expected to touch `.github/workflows`.

## Terms

- **Workspace:** the copy of the repository that a run edits. It has no `.git`, and it is never the owner's worktree.
- **Change set:** what a run hands back. One file of plain data: what the workspace was copied from, the regular files that were added or changed (path, whether executable, bytes) and the paths that were deleted.
- **Checker:** the code that decides whether a change set may be used. It reads the change set as data and refuses the whole of it on the first problem.
- **Run host:** the machine the harness loop runs on. It holds the model key during a run.
- **Publisher:** the code that turns a checked change set into a branch and a pull request.
- **Place:** where a run happens: GitHub Actions, Vercel Sandbox, the Spark, or the owner's own machine.

## Decision

Seven rules. They hold in every place.

1. **A run edits a workspace, never a worktree.** The workspace is made by copying files in. It sits on a machine that is thrown away, or in a folder that no other program is pointed at.
2. **Every program the model starts runs with no network and no credentials.** This is the container from #24, unchanged, with the workspace as its only folder.
3. **Only a change set leaves.** It cannot express a git object, a link, a submodule entry, a file mode other than "file" or "executable file", or a path under `.git` or `.github/`.
4. **A change set is checked before anything uses it, and it is never run.** The checker and the publisher hold it in memory. They do not unpack it to a disk and do not run git or any other program on it.
5. **Whoever can write to the repository has run none of the run's output.** The publisher runs on a different machine from the run, from code on `main`.
6. **The task is text the owner wrote.** It is copied once, with a hash, before the run, and the run uses that copy.
7. **Allow-everything exists only inside rules 1 to 3.** The policy that allows every shell command cannot be built without a sandbox on a workspace. `guardCommand` still applies. It catches a careless model; it is not the boundary.

The factory's first place is **GitHub Actions on a hosted runner**, in three jobs: task, run, publish. Vercel Sandbox is the second place, taken up when one of three things happens (see "The places"). The Spark is for runs on its own model, started by the owner, behind gVisor. The local `--sandbox` keeps working, on a workspace instead of the worktree.

**The bind mount of a worktree is retired.** Finding 1 is not fixed. The code it is in is deleted.

## Where this differs from the recommendation in the handoff

The handoff's recommendation was to run the whole run on a disposable Linux machine and bring back only a branch, with GitHub Actions first. Most of it stands. Six points do not.

- **"Bring back only a branch."** A branch pushed from the run's machine means a write credential on the machine where the model's code ran. A branch is also made by git, from files the run controlled. The run hands back data, and a different machine makes the branch (rules 3 to 5).
- **"A repository secret in the job."** A repository secret is readable by a changed workflow file on any branch in the repository. The key is an environment secret behind the owner's approval, limited to `main`, and the key itself has a budget and an expiry at the provider.
- **"The job must be started only by the owner."** Needed, but it is not the control that matters. The owner starting a run on a stranger's text is the case to design for. Rule 6 is about who wrote the text, not who pressed the button.
- **Vetting the prompt.** Worth having, as three mechanical steps: only owner-written text is a task, the owner is shown it raw, and the owner approves that exact copy. A model that screens the text is not a boundary, because the text it reads can steer it too. The design assumes the text is hostile anyway. Vetting reduces wasted runs and review work, not what a bad run can reach.
- **Vercel Sandbox as a third place.** It does not replace Actions. Something has to start a sandbox and collect what comes out, and for an unattended run that is still a job on Actions. It replaces the run job only. On the model key it is the strongest of the three (no key inside at all), and it is ranked second for its moving parts and for two facts that could not be verified, not for its strength.
- **The Spark as a factory place.** Not for this public repository's issues. Its use is runs on its own model, started by the owner, where no cloud key is involved.

## Threat model

**What is worth protecting:**

- the owner's machine and files
- the model key, which is money
- write access to the repository: `main`, the workflows, and so everyone who clones it
- the Spark and the home network
- the monthly budget
- other people's machines, which a run must not be used against

**Assumed hostile:** the model, every command it issues, every file it writes, every dependency's code, the issue text, and everything the run hands back.

**Trusted:** the code on `main` at the commit the workflow runs from, GitHub, the model provider, and the owner's review of a pull request.

Each line names one test and its control. A control is the same probe succeeding where it should, so that a broken probe cannot pass as safe. "Exists" means the test is on the #24 branch today. "Static" means a `pnpm test` test that reads the workflow file. "Drill" means a live check, run once and again after any change to the workflow, with its result written down.

| # | Threat | Could reach | What stops it | Test, and its control |
|---|--------|-------------|---------------|-----------------------|
| 1 | The model's shell commands | The network, the run host's files and environment | Rule 2: no network, no capabilities, no host variables, one folder | Exists: "a command cannot reach the network". Control: the same probe reaches a target that is reachable. Run on Linux in CI for the first time |
| 2 | The model's file tool calls | Files outside the workspace on the run host, such as `/proc/self/environ`, which holds the key | The path rules. New: only regular files are opened | New: "the file tools refuse a pipe, a socket and a device that a command made". Control: a regular file beside them is read |
| 3 | Code the model writes, during the run | As line 1, and staying alive after its command | The container is removed with its command | Exists: "after a timeout and after an abort, no container is left". New: "a background process does not outlive its command". Control: it is alive inside the command |
| 4 | Code the model writes, after the run | The owner's git, editor and test runner; CI; users after a merge | Rules 3 and 4: no `.git`, no link, no file that git ignores comes back. CI on the factory's pull request waits for approval | New: "the planted repository of finding 1 does not come back", run through the host's git. Control: copied in by hand, its program runs |
| 5 | Dependencies | The image build; the tests; a changed lockfile | `--ignore-scripts` and the frozen lockfile from `main`. Tests run under rule 2. A change to `package.json` or the lockfile is labelled on the pull request | New: "building the image runs no install script". Control: without the flag the marker file appears |
| 6 | Issue text, as instructions to the model | Whatever lines 1 to 5 allow, and no more | Rule 6. Comments are never read. Lines 1 to 5 hold even when this fails | New: "a stranger's issue is refused as a task". Control: the same text in an issue the owner wrote is accepted. Also: "an edit after the copy does not reach the run" |
| 7 | Issue text, as an attack on the workflow | The shell of a job | No value from an event is put into a script. The task travels as a file | Static: "no script in a workflow contains an event value". Control: a fixture with `${{ github.event.issue.title }}` in `run:` fails |
| 8 | Who can start a run | The key's budget; a pull request | Two triggers only: the label and a manual start. The first job checks that the owner did it. The run job waits for the owner's approval. No self-hosted runner | Static: "the factory has exactly these triggers, permissions and approvals". Control: a fixture with `issue_comment` fails |
| 9 | The change set, as an attack on whoever receives it | The publisher's token; the owner's worktree | Rule 4. One file with a fixed name. Refused whole on any problem | New: a table of refused paths, such as `../x`, `a/.GIT/config`, `a/.git./x`, `GIT~1/x`, `.github/workflows/x.yml`, `.gitmodules`, `.env`. Control: each has an allowed neighbour, such as `a/.gitignore` |
| 10 | The model key | Money | Never in a command's container. Released only after approval. A budget and an expiry on the key itself | New: "a canary key never appears in the transcript, the change set or the log", against a fake model that tries to print it. Control: the scanner finds a canary planted on purpose |
| 11 | Write access to the repository | `main`, the workflows, releases | Rule 5. The publish job has `contents` and `pull-requests` write and nothing else. A ruleset keeps it off `main` | Drill: "publishing a change to a workflow file fails" and "the publisher's token cannot update `main`". Control: it can create a `factory/` branch |
| 12 | Spend and compute | The budget; the hosted runners | `--max-cost`, `--max-steps`, a job timeout, one run at a time, the key's budget | Exists: "a run stops at its cost limit". Drill: "a key over its budget stops the run with an error" |
| 13 | A break-out from the container | The run host: the key, the open network until the timeout, a forged change set, the Actions cache | No test can show this cannot happen. The damage is limited by lines 9 to 12, by a host that is thrown away, and by no workflow using a cache | Line 9's table is the test: it assumes the run host is lost. Static: "no workflow restores or saves a cache" |
| 14 | The run changing the harness, or leaving something for the next run | The next run; the review | The harness runs from `main`'s checkout, not from the workspace. A new host and a new branch each run. Changes under `src/harness/`, `package.json`, the lockfile and the image's `Dockerfile` are labelled | New: "a change set that touches the harness or the lockfile is labelled". Control: one that touches only `docs/` is not |

## Options considered

### How a run reaches the files

| | Mount the worktree (#24 today) | Work on a copy (chosen) |
|---|---|---|
| What the owner's tools later read | Everything a command wrote | Only what the checker let through |
| `.git` | Needs a lock, a restore, a clean-up and a ban on submodules | The workspace has none, and none can come back |
| Files that git ignores | Stay in the worktree, and no diff shows them | Never come back |
| Other systems than Windows | Only the check after each command | The same on every system |
| Cost | Built | A copy at the start, an export and a check at the end, and the owner sees the files when the run ends, not as it goes |

Sandcastle makes the same split. Its mounted kind documents the gap instead of closing it: its docs say to review the agent's changes before running `git status` in a repository a sandbox has written to. Its isolated kind copies the repository in and takes patches out, and refuses every `.git` path segment.

### How work comes back

| | Can carry git config or hooks | Can carry | Who must parse it |
|---|---|---|---|
| A branch pushed by the run | No | Any tree: links, submodule entries, workflow files | Nobody, but the run then holds a write credential |
| A git bundle | No | Any tree, and any ref name | git, on the receiving side |
| Patches | No | Links, submodule entries, mode changes, binary files | git, on the receiving side. `git am` runs hooks there |
| A change set (chosen) | No | Regular files and deletions only | A checker of about a hundred lines |

None of the four can carry config or hooks. The difference is what else rides along and what has to read it. Git's own documentation says its parsers have a large attack surface, and a patch or a bundle puts hostile input in front of them on the machine that holds the write credential.

### Where the file tools run

On the run host, held by the path rules. This is as today. It is safe to keep because no command is running while a file tool runs (the container is gone when its command returns), and the workspace holds no `.git` and no secrets. Line 2's test is the new requirement.

Moving the file tools into the container is the stronger form, and it would let the workspace be a Docker volume that the host cannot see. It is not needed for the bar and is left out.

### The three places

Limits and prices are from the vendors' documentation on 2026-12-31.

| | GitHub Actions (first) | Vercel Sandbox (second) | The Spark (owner-started runs) |
|---|---|---|---|
| Boundary | A new virtual machine for each job, and the #24 container inside it | A Firecracker microVM with its own kernel | The #24 container under gVisor, which is not yet tried on a Spark |
| Model key | In the run job, behind approval, with a budget | None inside: the firewall adds a short-lived credential to requests | None: the model is local |
| Network for commands | None | None, or a list of allowed domains such as the package registry | None |
| Longest run | 6 hours a job | 24 hours a session on Pro, 45 minutes on Hobby | No limit |
| Cost | Free for a public repository | About 22 to 68 US dollars a month for 100 one-hour runs on Pro, by the published rates | None |
| Main risk left | A break-out reaches a key with a budget, and an open network until the timeout | Any process inside can spend through the credential. Two facts are not verified | A break-out reaches the model server and the home network |

GitHub also ships a product with the same shape, Agentic Workflows: the agent's job has no write access, and a separate job writes. Whether it can run this harness was not checked. It is not an option here until that is known.

## The factory on GitHub Actions

One workflow, on `main`, started by the `ready-for-agent` label or by hand.

1. **Task job.** No secrets, read-only token.
   - It stops unless the owner applied the label or started the run.
   - It takes the issue's title and body only if the owner opened the issue. Comments are never read.
   - It writes the task to a file with a hash, and shows the text raw in the run's summary, with a note of anything a rendered page hides: HTML comments, invisible characters, text that changes direction.
   - A stranger's issue becomes a task when the owner writes the brief as a new issue.
2. **Run job.** Environment `factory`: the owner approves, and only then is the key released. Read-only token.
   - It checks out `main` and installs the harness with `--ignore-scripts`.
   - It builds the image from the repository's `Dockerfile` and lockfile.
   - It copies the tracked files into a workspace and runs the harness on it with `--sandbox`, allow-everything, a cost limit, a step limit and a job timeout.
   - Trusted code then exports the change set, and the job uploads it and the transcript.
   - One run at a time. The key is passed to the harness step only.
3. **Publish job.** `contents` and `pull-requests` write, no other secret. It never checks out or runs anything from the run.
   - It reads the one change-set file and checks it.
   - It creates the blobs, tree, commit and branch `factory/<issue>-<run>` through GitHub's API, and opens a draft pull request.
   - The pull request's text is built by the publisher. Anything the model wrote goes in a code block, so it cannot mention people or pose as the owner.
4. **Review.** GitHub holds CI on a pull request made by a workflow until someone with write access approves it. The owner reads the diff, approves CI, and merges or closes.

Settings this needs, all in the repository's settings and none in code:

- the `factory` environment, with the owner as required reviewer, limited to `main`, and with the administrator bypass off
- a gateway key made for the factory, with a monthly budget and an expiry
- "Allow GitHub Actions to create pull requests" switched on
- a ruleset on `main` that only the owner bypasses

The approval stays on until the factory has a record. Removing it is a later decision of its own.

## The places, beyond the first

**Vercel Sandbox, second.** It replaces the run job only: the job starts a sandbox, runs the harness inside it, and reads the change set out. Take it up when one of these happens:

- commands need the network, for example to install a dependency
- the owner wants to start runs without Docker on the Windows machine
- a key in the run job, even with a budget, is no longer acceptable

Before that, a spike has to settle two facts Vercel's documentation does not: whether a sandbox started from a GitHub Actions identity can use the managed gateway credential, and what that identity can do beyond sandboxes. Sandboxes keep their disk by default, so they must be created as not persistent.

**The Spark.** What to do with it, in order:

1. **Now:** keep it as the model for local runs, through `openai-compatible`. No cloud key is involved in such a run.
2. **Keep it off the internet.** Reach it on the home network, or through Tailscale, which NVIDIA Sync has built in. Never register it as a self-hosted runner for this repository: GitHub's own documentation says such runners should almost never be used with public repositories.
3. **Next, as a place for owner-started runs.** Docker and the NVIDIA Container Toolkit are already on it.
   - Add gVisor and run the #24 container with `--runtime=runsc`. gVisor supports ARM64 and its default mode needs no KVM.
   - Run the harness as its own user that owns nothing else.
   - Start runs from the Windows machine over SSH. The workspace stays on the Spark, and only the change set comes back.
4. **Not planned:** microVMs. Forum users report that `/dev/kvm` exists on a Spark. NVIDIA's documentation does not mention it, and an NVIDIA moderator calls virtualisation "not officially supported".

Nobody documents gVisor on a Spark, so step 3 starts with a spike: `pnpm test:sandbox` on the Spark under `runsc`. NVIDIA's own answer for sandboxed agents on a Spark is OpenShell. It was not evaluated.

**The owner's Windows machine.** `--sandbox <image>` keeps its flag and its promises. The workspace is a folder under the owner's home folder, outside any repository. When the run ends, the checked change set is written into the worktree, and the owner reads `git diff` as today. Left as it is: the workspace is still a Windows folder that a Linux container writes to. No git, editor or test runner is pointed at it, and the file tools' path rules are tested for it.

## What happens to the branch and to #24

**Replace the mount. Keep the rest.**

- **Kept:** the container flags, starting Docker by its full path, stopping a container by name, the start-up checks, the refusal of secret files, the changes to the prompt and to `guardCommand`, and the container tests for network, environment, time-outs and clean-up.
- **Deleted:** the lock on the `.git` file, the restore, the search for planted repositories and their removal, and the ban on submodules. Findings 1, 2 and 3 are in this code and go with it. Finding 1 gets line 4's test instead of a fix.
- **Still to fix:** finding 4, the exit code in `--help`.
- **#24** stays open, and two lines of its agreed design change, for the owner to confirm: "only the worktree mounted" becomes "only a copy of the worktree mounted", and its `.git` criterion becomes line 4's test.
- **The roadmap** on the branch ticks #24 as done. Untick it until the pull request that closes #24 merges.
- **`docs/sandbox-review.md`** is deleted in that pull request, as the review asks.
- **Push the branch now**, as it is. It exists on one disk only.

Fixing finding 1 first was the other option. It was not chosen because the fix is five steps and three tests on code that the factory's design removes, and because on any system but Windows it would still leave the check after each command as the only protection.

## What this does not cover

- **Bad code that passes review.** The sandbox limits what a run can reach, not what the owner merges.
- **A break-out from the container** on the run host (line 13). Its cost is limited, not prevented.
- **The key on the run host.** GitHub's documentation does not promise that one step of a job is isolated from another, and the runner has passwordless `sudo`. Anything that runs there outside the container can read the key. The budget on the key is the limit.
- **CI on a factory pull request.** It runs the model's code on a hosted runner with the network open, after the owner approves it. It has a read-only token and no secrets.
- **Tasks that need a new dependency.** With no network, a run cannot install one or write a lockfile. Such issues stay `ready-for-human` until the second place exists.
- **Public logs.** The transcript, the task and all command output can be read by anyone signed in to GitHub, and possibly by anyone at all.
- **GitHub, the model provider, the owner's account, hardware side channels.** All trusted here.
- **The file tools on the run host.** They are held by path rules, not by the container.
- **Symbolic links and submodules.** A run cannot add either. A repository that needs them cannot use the factory.

## Facts checked

Checked against the vendors' own documentation on 2026-12-31. "Inference" marks a conclusion the documentation supports but does not state. The design does not rest on any inference without a test.

### GitHub Actions

| Statement | Finding | Source |
|---|---|---|
| Each job on a hosted runner gets a new virtual machine | Yes, except the one-CPU `ubuntu-slim` label, which is a container. Linux runners have passwordless `sudo` | [GitHub-hosted runners](https://docs.github.com/en/actions/concepts/runners/github-hosted-runners), [reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) |
| Standard hosted runners are free for a public repository | Yes, ARM64 Linux labels included. A job can run 6 hours | [reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners), [limits](https://docs.github.com/en/actions/reference/limits) |
| Docker is on the Linux runners | Listed in the image's readme, not in the documentation | [runner-images](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Arm64-Readme.md) |
| Issue and comment events run the workflow on `main` and can be caused by anyone | Yes. Only fork pull requests and Dependabot have secrets withheld | [events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows) |
| Only the owner and collaborators can apply a label | Yes on a personal repository. Not verified: whether a label added by an issue form counts as applied by the author | [REST issues](https://docs.github.com/en/rest/issues/issues), [permission levels](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/repository-access-and-collaboration/permission-levels-for-a-personal-account-repository) |
| A manual start needs write access | Yes | [manual runs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) |
| A self-hosted runner is unsafe on a public repository | "should almost never be used for public repositories" | [secure use](https://docs.github.com/en/actions/reference/security/secure-use) |
| A pull request made with the workflow's token starts no CI | Changed in June 2026: CI is created, and waits for approval by someone with write access. A push with that token still starts nothing | [GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token) |
| The workflow's token can open a pull request | Only with a repository setting that is off by default | [Actions settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) |
| The workflow's token cannot change workflow files | Inference. Changing them needs a "Workflows" permission, which the `permissions:` key cannot grant. The checker refuses `.github/` regardless, and line 11's drill tests GitHub's side | [app permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app), [permissions key](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions) |
| An environment can hold a secret until a reviewer approves | Yes, on free public repositories. The owner may approve their own run. Administrators can bypass unless that is switched off | [environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments), [reference](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) |
| A secret is limited to the step that names it | No. The documentation does not promise that steps of one job are isolated from each other, and masking in logs "is not guaranteed" | [contexts](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#secrets-context), [secure use](https://docs.github.com/en/actions/reference/security/secure-use) |
| Untrusted event values must not be put into scripts | Yes. An intermediate environment variable is the documented way | [secure use](https://docs.github.com/en/actions/reference/security/secure-use) |
| Logs of a public repository are public | Signed-in users, by the web pages. The REST page says no sign-in is needed | [logs](https://docs.github.com/en/actions/how-tos/monitor-workflows/use-workflow-run-logs) |
| A run on `main` can write a cache that pull requests read | A manually started run can. Since June 2026 a run started by an issue cannot, by default | [caching](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching) |
| Hosted runners can be limited to named hosts | No, not on standard runners. A firewall is on GitHub's roadmap only | [private networking](https://docs.github.com/en/actions/concepts/runners/private-networking) |
| A ruleset can keep the workflow's token off `main` | Rulesets exist on free public repositories. That the token is bound by them is an inference; line 11's drill tests it | [rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) |
| A branch and a pull request can be made through the API alone | Yes: `contents` write for blobs, trees, commits and refs, `pull-requests` write for the pull request | [git refs](https://docs.github.com/en/rest/git/refs), [pulls](https://docs.github.com/en/rest/pulls/pulls) |

### Vercel

| Statement | Finding | Source |
|---|---|---|
| Vercel Sandbox is a Firecracker microVM | Yes, with its own kernel. Generally available since January 2026, on every plan | [security](https://vercel.com/docs/sandbox/concepts/security), [changelog](https://vercel.com/changelog/vercel-sandboxes-ga) |
| Session limits: 5 minutes by default, 45 minutes on Hobby, 24 hours on Pro | Yes. Up to 4 vCPU and 8 GB on Hobby, 8 and 16 GB on Pro | [pricing](https://vercel.com/docs/sandbox/pricing) |
| The network is open by default and can be denied or limited | Yes. Domains are matched by the TLS server name. Plain HTTP can only be allowed by address. An allowed address range skips the domain rules, and name lookups stay open | [firewall](https://vercel.com/docs/sandbox/concepts/firewall) |
| The key can stay outside | Yes. The firewall adds headers to matching requests. A managed gateway credential exists since December 2026: short-lived, one per session. Any process inside can use it, but cannot read it | [credentials](https://vercel.com/docs/sandbox/concepts/credentials) |
| A stored token is needed to start a sandbox from GitHub Actions | No. A job can exchange its GitHub identity for a short-lived Vercel token. That token is not limited to sandbox commands | [authentication](https://vercel.com/docs/sandbox/concepts/authentication), [CLI OIDC](https://vercel.com/docs/cli/oidc) |
| A gateway key can have a budget | Yes: an amount, a refresh period and an expiry. The request that crosses the limit still finishes | [budgets](https://vercel.com/docs/ai-gateway/observability-and-spend/budgets) |
| GitHub Actions cannot reach the gateway without a stored key | Wrong. Workload Identity Federation allows it. It is in limited beta, and access has to be requested | [workload identity](https://vercel.com/docs/ai-gateway/authentication-and-byok/workload-identity) |

### Sandcastle

Read from its source at commit `07e7d96` (version 0.21.0), not run.

- **Mounted kinds:** the repository's `.git` stays writable, with its config, hooks and pointer files mounted read-only on top. Every git command Sandcastle itself runs on the host goes through one wrapper that switches off `core.fsmonitor`, hooks and similar settings.
- **The owner's own git is not protected,** and the docs say so. Nothing handles a repository planted in the worktree. Nothing addresses `.GIT` or `GIT~1` on a mount that ignores case, so whether it is affected is still unknown.
- **Isolated kind:** a git bundle in, patches out, applied on the host with `git am` and `git apply`. Every `.git` path segment is refused, including the spellings Windows treats as the same name.
- **Defaults:** the network is open, no capabilities are dropped, and the agent's key is inside as an environment variable. Nothing keeps a key outside.

### The Spark, gVisor and git

| Statement | Finding | Source |
|---|---|---|
| What the Spark is | A 20-core ARM64 system with 128 GB of memory, on DGX OS 7.6, which is based on Ubuntu 24.04. Docker and the NVIDIA Container Toolkit are preinstalled | [hardware](https://docs.nvidia.com/dgx/dgx-spark/hardware.html), [containers](https://docs.nvidia.com/dgx/dgx-spark/nvidia-container-runtime-for-docker.html) |
| The Spark can run virtual machines | Not documented by NVIDIA. Forum reports only | [forum](https://forums.developer.nvidia.com/t/spark-virtualization-and-sandboxing-for-window-and-linux/387160) |
| gVisor runs on ARM64 without KVM | Yes, in its default mode, as a Docker runtime. With Docker's `--network=none` it is not documented: test it | [install](https://gvisor.dev/docs/user_guide/install/), [platforms](https://gvisor.dev/docs/architecture_guide/platforms/) |
| A bundle or a patch can carry git config or hooks | Neither can. A patch can carry links and submodule entries, and `git am` runs hooks | [git-bundle](https://git-scm.com/docs/git-bundle), [git-am](https://git-scm.com/docs/git-am) |
| A planted repository's config is used by the outer `git status` | Yes, in git's source: it starts a `git status` inside the nested repository. This is finding 1's mechanism | `submodule.c` in git |
| Git is unsafe in a `.git` folder from an untrusted source | Git's documentation says so | [git](https://git-scm.com/docs/git) |

### Still not verified

- The test counts in the review (146 and 24), and finding 1 itself. This record was written without access to the branch.
- Whether GitHub's Actions policies, which can limit who may start a workflow, are available to a personal account on the Free plan.
- Whether a commit made through the API with the workflow's token shows as verified.
- Whether a Vercel sandbox started from a GitHub Actions identity can use the managed gateway credential.
- Anything about running gVisor on a Spark.

## Order of work

Each line is one issue and one pull request.

1. Change set: its format and its checker.
2. Workspace: copy in, and export a change set.
3. `--sandbox` on a workspace. Replaces the mount, applies the checked change set to the worktree, and closes #24.
4. File tools open regular files only.
5. Run the harness and its container tests on Linux, in CI.
6. Allow-everything, only with the sandbox.
7. Take the task from a file.
8. Factory: copy the task from an issue.
9. Factory: publish a change set as a pull request.
10. Factory: the workflow, its static test and the settings list.
11. Factory: the drill.
12. Spike: Vercel Sandbox as the run job.
13. Spike: gVisor on the Spark.
