# Development

```bash
make -j3 --output-sync test build    # type check, offline unit tests, compile src/ to dist/
```

The `make` of macOS does not know `--output-sync`: run `make test build` there.

- `src/tmux.ts` is the only module that starts tmux. Tests pass a fake runner. The tmux clients of the web UI have `ORC_WEB_TERMINAL=1` in their environment. The daemon reads it from `/proc`, or from `ps` on macOS, to tell them from `orc attach`.
- `src/screen.ts` finds the input box of Claude Code on the screen. If a Claude Code update changes the layout, `orc send` fails with "shows no input box": fix this file.
- `src/dialog.ts` reads the dialogs of Claude Code. `test/screens/` has real samples. If it does not know a layout, the web page links to the terminal. `code` is the place of the command, the change or the plan in the text. Without it, the page shows the text in one style. The `id` of a dialog does not depend on the text that the page shows: `test/approve.test.ts` has the ids of the samples.
- `src/approve.ts` answers a dialog. For a text field, it moves the cursor there, deletes an old text, pastes the new one, compares it with the screen and presses Enter. `test/fake-field.ts` is a fake of that field.
- `src/interrupt.ts` stops a turn with Escape. It looks at the screen before it presses the key, because the hooks also say "working" while only a subagent runs. `showsInterruptKey` in `src/screen.ts` finds "esc to interrupt" below the input box. If a Claude Code update changes these words, `orc interrupt` says that no turn runs. `lockInput` in `src/send.ts` keeps a prompt and the `.` of `orc interrupt` apart.
- `src/tools.ts` has the names of tools that the user sees in place of internal ones, such as "Plan" for `ExitPlanMode`.
- `src/plan.ts` puts the full plan from the transcript into the question about a plan. In case of doubt, the dialog stays as the screen shows it.
- `src/web/` is the server of the web UI, and `src/browser/` is the page. The page uses no framework and gets its types from `src/web/api.ts`. `src/chat.ts` turns a transcript into rows, and `src/diff.ts` reads the changes. The colors, distances, corners and strokes of the page are variables at the start of `web/style.css`, and its icons are in `src/browser/icons.ts`.
- `src/web/live.ts` looks at the files once a second while a page is open, and directly after each action of the page (`updatePages`).
- `src/browser/rings.ts` decides if the page rings, and `src/browser/duty.ts` which tab does it. Both have no DOM. `src/browser/sound.ts` makes the sounds, and `src/browser/bell.ts` connects the three with the button. `src/web/sound.ts` checks the sound files of the user.
- `src/browser/connect.ts` decides when the terminal connects without a click. It has no DOM.
- `src/browser/sent.ts` has the prompts that the page has sent and that the transcript does not have yet, and decides which row of the transcript is which prompt. It has no DOM.
- `src/browser/first.ts` has the hint in the empty chat of `orc-config`: its texts, when it shows, and how an example comes into the text field. It has no DOM.
- `src/browser/scroller.ts` shows "More text", "More answers" and "More columns" below a part that scrolls.
- `src/browser/stop.ts` decides when a press of Escape or "Stop" stops the turn, and when the line says "Stopping...". `isStopKey` in `src/browser/keys.ts` decides which key event counts. Both have no DOM. A part of the page with an own use for Escape calls `preventDefault`, and then the turn goes on. It must hear the key before the chat does. An open `<dialog>` needs nothing.
- `src/browser/waiting.ts` finds the tool call in the chat that waits for the user. It has no DOM.
- `src/browser/answer.ts` is the text field in a question. It keeps its text when the question draws again.
- `src/browser/keys.ts` decides what Enter does with Shift, Ctrl or Cmd, in the terminal, in the chat and in a question. It has no DOM.
- `src/browser/image-popup.ts` shows a picture of an answer or an image of a prompt over the page. `imageLink` makes the small image in the chat that opens it.
- `src/web/robots.ts` has the names and the colors of the robots in `web/robots/`, chooses one for each lead without `avatar`, and saves it in `state/lead.robot`. `src/web/flowers.ts` has the names and the colors of the flowers in `web/flowers/`, which orc never chooses by itself. `src/web/avatar.ts` checks the pictures of the leads and gives each one a version. `src/browser/picture.ts` decides when the page shows a picture or the letters, and has no DOM. `src/browser/avatar.ts` is the element. `src/browser/hover.ts` decides when the large preview of a picture is open, and its place and size, and has no DOM. `src/browser/preview.ts` is its element. `src/web/ownfile.ts` reads the files that the config names, for sounds and pictures.
- `src/browser/drag.ts` decides when a press on a lead becomes a drag, where the lead lands and when the list scrolls, and `src/browser/order.ts` which order shows while the server saves a new one. Both have no DOM. `src/browser/lead-drag.ts` moves the rows. The list does not draw during a drag. `src/web/order.ts` reads and writes `lead-order.json`, and `arrange` in `src/web/shared.ts` joins it with the present domains.
- `src/browser/strip.ts` decides what the strip next to the chat shows: the place of the block, where a drag scrolls, the lines, and the message for the tooltip. It has no DOM. `src/browser/minimap.ts` reads the rows from the page and draws the strip. The style sheet decides when there is a place for it (`.minimap`), and the button follows that. `src/browser/minimap-button.ts` has the button and the saved choice. `src/browser/place.ts` keeps the first visible line at its place when the width of the chat or of the diff changes.
- `src/transcript.ts` finds the transcripts of a session and decides which one is the present conversation. The hooks write its id to `state/lead.conversation`, or to `conversation` in the state file of a worker. Without an id, the time of the last message decides, not the time of the file.
- `backgroundTaskIds` in the state file has the background tasks of a conversation at the end of its last turn. `runningTasks` in `src/transcript.ts` leaves out those whose end is in the transcript, and `src/present.ts` gives the number to `orc ls` and the page. `src/background.ts` is about something else: whole sessions in the background of Claude Code.
- `src/context.ts` reads how full the context window of a session is, from the last answer in the present transcript. The hooks write the size of the window and its model to `window` in the state file. `src/web/live.ts` sends it as the event `context`, only for the session that is open, and decides that only leads have it. `src/browser/context.ts` is the bar. `src/browser/meter.ts` draws it, also for the usage limits: `levelOf` decides the color from the two limits that each of them has, and needs no DOM.
- `src/statusline.ts` is the status line of each session. It gives the limits of Claude to `src/usage.ts`, and then prints what the status line of the user prints. `src/usage.ts` keeps `usage.json` in the home of orc: `recordUsage` adds a report, and `readUsage` returns the windows of one account that are open at a time. `src/account.ts` asks `claude auth status` which account is logged in. `PresentAccount` in it is for the page: `get` returns the email, the plan and the key for `readUsage` at once, and asks at most once a minute. See [Usage limits](status-and-pings.md#usage-limits).
- `src/web/live.ts` sends the account and its limits as the event `usage`, only after a change. It sends nothing until `PresentAccount` knows the account, and null if there is none. `src/browser/usage.ts` is the bar at the bottom of the left column. `limitTexts` and `accountTexts` in it decide the texts and have no DOM. A new number is one more entry in `LIMITS`. All addresses of `orc web` share one `PresentAccount`, so that Claude Code hears the question only once.
- `src/title.ts` reads the name from `/rename` in the transcripts of a worker. It remembers how far it has read, because the page asks once a second.
- `src/uploads.ts` stores the files of prompts, and writes and reads the list of their paths in a prompt. `src/web/filetype.ts` decides what Claude can read. The page and the server share it.
- `src/pictures.ts` finds the pictures in the answers of the agents and keeps a copy of each one. The daemon calls `keepPictures` once a second, and `src/chat.ts` calls `showPictures` for each answer. `src/imagesize.ts` reads the size, so that the page knows the place of a picture before it loads.
- `src/settings.ts` builds the Claude Code settings of a session, `src/persona.ts` the system prompt text, and `src/memory.ts` the memory rules. The rules for the config are in `src/settings.ts`.
- `src/init.ts` has `orc init`: it writes the first files of a home, each only if it is missing. As `orc config check`, it runs before `main` loads the config (`early` in `src/commands.ts`).
- `src/config-command.ts` has the commands `orc config ...`. `src/draft.ts` reads, creates and writes a draft, `src/check.ts` finds its problems, `src/effects.ts` says what a change needs to work, and `src/history.ts` commits to `config.git`. `readConfigDraft` in `src/review.ts` gives all of it as data, and `hasOldConfig` in `src/effects.ts` tells if a lead needs a restart.
- `src/browser/draft-panel.ts` is the draft on the page: the column next to the chat, and the line above the text field for a narrow window. The style sheet decides which of the two shows. `src/browser/draft.ts` has what they say, and no DOM. `src/browser/session.ts` decides that only the lead of `orc-config` has them.
- `src/browser/columns.ts` has the two columns of `orc-config` and the line that the user drags. `src/browser/share.ts` has the smallest width of a column and the saved choice, and no DOM. The style sheet decides from which window on there are two columns.
- `src/web/confignews.ts` makes the event `config` of `src/web/live.ts`: the version of the draft, and what is still to do. It must not start a process, because it runs each second. If the version changes, the page asks for `/api/config`, which runs `readConfigDraft`.
- `src/browser/notes.ts` has the lines of a diff with the notes of the user, for the changes of a worker and for a draft. `src/browser/review.ts` writes the notes as one prompt, and has no DOM.
- `src/web/shared.ts` finds hidden characters, for the page and for `orc config diff`.
- `parseConfig` in `src/config.ts` reads the config from the live files or from a draft in memory. `main` runs `orc config check` before it loads the config.
- `src/daemon.ts` has the loop of the daemon, `src/queue.ts` the limits, `src/mailbox.ts` the messages, and `src/control.ts` the control of the user over a worker. All state is in files, so you can restart the daemon at any time.
- `src/lead.ts` starts, stops, restarts and replaces leads, and `src/handoff.ts` has the texts and files of the handoff. `state/handoff.asked` has the time of a request without an answer, and `state/lead.since` the time of the last `orc lead new`. Transcripts of the lead from before that time do not count, except after a `/resume` of one.
- `src/background.ts` finds, stops and opens a lead or a worker in the background of Claude Code, with `claude agents --json`, `claude stop` and `claude attach`. The hooks write to `state/<session>.starts` which conversation started in which process, and if it is this session. Before each start in tmux, orc adds the line `launch`. `isOwnConversation` in `src/transcript.ts` decides with it.
- `src/recovery.ts` finds sessions that crashed. A lock per domain keeps it apart from commands that start or stop a session. `src/service.ts` writes the systemd units, and `scripts/service.sh` gives them the environment of your shell.
- `scripts/backup.sh` makes the [backup](runbook.md#backup) of the home of orc. No code of orc starts it. `test/backup.test.ts` runs it with the real `rsync` on temporary directories.
- `src/macos.ts` and `src/launchd.ts` have all that macOS needs in place of a feature of Linux: the locks, the environment of a process, the spelling of a path, the logs, and the LaunchAgents with `scripts/service-macos.sh`. The other modules only ask `isMac`. The unit tests run this code on Linux with a fake kernel and a fake `launchctl`.
- `test/lock.test.ts` uses the real locks of the system that it runs on, with several processes. `test/mac-trial.ts` is the [trial on a Mac](macos.md#trial), and `test/fake-claude.ts` its stand-in for Claude Code. After a change of the trial, run it on Linux too: it uses its own home and tmux sockets, and leaves out only launchd.
- `src/commands.ts` lists the commands. A command without `run` is not implemented yet.
- `src/version.ts` has `orc --version`. In an unpacked archive it reads the file `VERSION`, and in a clone it asks `git describe`. `package.json` has no version, because nobody would keep it true. In a clone, the version is the one of the files, also if `dist/` is older.
- `orc` runs the compiled `dist/`, not the `.ts` files. Hooks start `orc` on every tool call. `src/cli.ts` runs `orc hook` without the config and the other commands, which takes about 22 ms. `orc statusline` runs in the same way after each answer.
- A failure exits with 1, never 2. Claude Code treats exit 2 from a hook as "block".

## Commit messages

The first line of a commit message is `<type>(<scope>)!: <text>`. The scope and the `!` are optional.

```text
feat(web): stop the turn with Escape
```

| Type | Choose it for | Version |
|---|---|---|
| `feat` | Something new that a user of orc can notice | 0.1.0 to 0.2.0 |
| `fix`, `perf` | A repaired error or more speed that a user could notice | 0.1.0 to 0.1.1 |
| `docs`, `test`, `refactor`, `build`, `ci`, `chore` | A change that a user does not notice | no release |
| `feat!`, `fix!` | A user must change something after the update, for example the config | 0.1.0 to 0.2.0 |

- A line `BREAKING CHANGE: <what the user must change>` at the end of the message does the same as the `!`. Its text goes into the release notes.
- Make one commit for each change. Each `feat`, `fix` and `perf` is one line in the release notes.
- `git revert` of a released change gives 0.1.0 to 0.1.1. If the change and its revert come in the same release, none of the two counts.
- To bring a reverted change back, use its type again, such as `feat: ...`. The hook refuses `Reapply "..."`, the text of a newer git, because semantic-release does not know it.
- The hook also refuses the text of `git revert` for a merge commit. Use a type there.
- `CLAUDE.md` tells this rule to each Claude Code session in the repo. A test compares its types with the script and this page.

The hook `commit-msg` checks the form, and `make hooks` switches it on. The GitHub Action "Release" checks it again. Nobody checks if the type is the right one.

Before a merge, check a branch:

```bash
scripts/commit-message.sh range main..HEAD
```

This also finds a `fixup!` commit that still needs a rebase.

## The archive

```bash
scripts/archive.sh 0.2.0          # makes orc-0.2.0.tgz from HEAD
```

- It has one directory, `orc-0.2.0/`, with the files of the commit and the file `VERSION`. The same commit and version give the same bytes.
- `.gitattributes` says what stays out: `.claude/` and `.github/`. Each `git archive` follows it, also the "Source code" that GitHub adds to a release. That one has no `VERSION`, so `orc --version` says "unknown version" there.
- `.claude/decisions.md` has the reasons for the decisions. Only the repo has it, so no page of the docs may link to it.
- `make test build` works in the unpacked archive. So a test must not need the git repo of orc, `.claude/` or `.github/`.
- Put no private name, address or path into a file that is in the archive, also not into a test or a picture. No check finds them.

## Releases

Each push to `main` starts the GitHub Action "Release" (`.github/workflows/release.yml`). If a new commit needs a release, it makes the tag `v<version>` and a release on GitHub, with notes from the commits and the archive `orc-<version>.tgz`. There is nothing to do by hand. The Action writes no commit to `main`.

1. The job "Checks" can only read. It checks the messages of the new commits, the last release and the history for secrets, finds the next version, and runs all checks in the repo and in the unpacked archive.
2. The job "Release" runs only if there is a version. It makes the archive again, compares it with the tested one, and publishes.

- `.github/release/` has semantic-release with its own `package.json` and lock file. orc does not need it.
- One run waits for the other. If `main` is ahead of a run, that run ends green and publishes nothing ("behind the remote one" in the log). The run of the newer push publishes the commits of both.
- `[skip ci]` in a message stops the Action for this push. The next release has its commits.

### A run failed

```bash
gh run list --workflow Release --limit 5
gh run view <id> --log-failed
```

No commit gets lost: the next release has all commits since the last tag.

| Red step | What to do |
|---|---|
| Check the messages of the new commits | Nobody can repair a message on `main`. semantic-release ignores a commit with a wrong one. If all other commits are right, start the workflow by hand: `gh workflow run Release`. Or wait for the next push. |
| Check that the last release is complete | The tag is there, but the release is not. The log has the commands that repair it. |
| Find the next version | Read the log. "The next version would be 1.0.0" means that the tag `v0.0.0` is missing on GitHub. |
| A scan, a build or a test | Repair it with a new commit. If it was the network, repeat the run. |
| Make the archive again and compare it | The archive is not the one that the checks have seen. Find out why before you repeat the run. |
| Publish | Repeat the run. If the tag was made already, the check of the last release now fails and shows the commands. |

To repeat a run: `gh run rerun <id> --failed`. To release what `main` has now, without the check of the messages: `gh workflow run Release`.

### Version 1.0.0

Only the user decides on it. Set `STABLE` to `true` in `.github/release/release.config.mjs`, and commit that with the message `feat!: declare orc stable`. The push makes 1.0.0. After that, a `!` raises the first number.

### Change the workflow

The trial runs the steps of the workflow with the real semantic-release, a bare repo and a stand-in for the API of GitHub. It needs Node 26, and takes the last commit, so commit first:

```bash
make node_modules && cd .github/release && npm ci --ignore-scripts
node trial.mjs           # about 1 minute
node trial.mjs --full    # also builds and tests the archive
```

- Never start semantic-release by hand in a clone with the real remote, also not with `--dry-run`: it tries a push.
- To update semantic-release: `npm install --save-exact --ignore-scripts semantic-release@<version>` in `.github/release`, read its list of changes, and run the trial.
- `npm audit` finds problems in `node_modules/npm` there. semantic-release brings npm for `@semantic-release/npm`, and the config does not load that plugin.

## Secret scan

```bash
make hooks    # once for each clone: gets gitleaks and switches on the hooks in .githooks/, also the one for messages
```

| Check | Scans |
|---|---|
| `pre-commit` | The staged changes |
| `pre-push` | The commits that the remote does not have |
| GitHub Action "Secret scan" | The full history of each pushed branch |

- `make hooks` changes only the git config of this clone. All its worktrees share that config. It does not change your other repos, your `~/.gitconfig` or your PATH, and orc does not switch the hooks on for the repos of its domains.
- If the Action fails, the secret is on GitHub already. Revoke it first. Then take the commit out of the history: a new commit that deletes the secret is not enough.
- If a finding is not a secret, add its "Fingerprint" to `.gitleaksignore`, with a comment that says why.
- `git commit --no-verify` goes around a hook. This is for the user. Agents do not use it.
- `scripts/gitleaks.sh` has the version and the checksums, for all three checks. After a change of the version, run `make hooks` again.
- No check finds an email address, a private IP address, the name of a host, a Slack channel ID, a simple password or a password in a URL. gitleaks also skips images, binary files and `package-lock.json`. Look at these yourself.
