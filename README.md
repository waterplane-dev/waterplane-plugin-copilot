# GitHub Copilot CLI

This lets you start GitHub Copilot CLI sessions from the phone, in any repo, and type into them like at the desktop. When Copilot asks permission to run something, the question appears on the phone and waits a few seconds for your tap. If you do not tap in time, Copilot asks at the desktop terminal instead. It needs the `copilot` program installed on the desktop and signed in. It changes nothing in `~/.copilot` and writes nothing to the repo.

## Where to find it
- **Launcher** — "GitHub Copilot CLI" is a program you can pick when you start a new session.
- **Settings, Plugins, GitHub Copilot CLI** — "Permission hold" is how many milliseconds a permission question waits for your tap (default 8000, which is 8 seconds).

## Settings
- **Permission hold** — how long a permission question waits on the phone before Copilot shows its own question at the desktop terminal. A session already running keeps the wait it started with.

## For developers

A plugin for [waterplane](https://waterplane.dev), the phone remote that drives coding CLIs in a terminal on
your desktop. It adds **GitHub Copilot CLI** as a backend: the launcher can start a Copilot session
in any repo, the phone types into it like a person would, and Copilot's own lifecycle hooks tell the
daemon exactly when a turn starts and ends.

Everything here is measured against **Copilot CLI 1.0.91**, the 2.2 slots against **1.0.98** (the main repo's
`docs/analysis/spikes/2026-10-01-copilot-1.0.91.md`, fixtures copied to `test/fixtures/`), or says
that it is not. MIT licensed.

## Plugin contract

Written for waterplane plugin contract **2.3** (`"apiVersion": "2.3"`: it sends `caps.spendUnit`; 2.2 until 2026-12-03), tested against the main repo at
commit `3c339a38` (`node --test`, and `scripts/e2e-host.mjs` against its build); both are also in
`package.json` under `"waterplane"`. It uses the host's 2.0 toolkit instead of its own copies:
`api.bindConversation` (which conversation a `--continue` launch is — `slots.mjs`), `api.tail` (every
JSONL log — `jsonl.mjs`), `api.screen` (the `ask_user` form's highlight, for the key walk —
measured by S3c). Measured on Copilot 1.0.91 (`measured.versions`); real-CLI facts from the main repo's
spike S0–S5 of 2026-10-21 and S3c of 2026-10-22 (`docs/analysis/backend-v2-impl.md` §4).

How close to claude, per fact (`facts` in `host.mjs`):

| fact | claude | Copilot here | why not more |
|---|---|---|---|
| turns | hooks | hooks (`userPromptSubmitted` → started, with the accepted words as `TurnFacts.prompt`; `agentStop` → ended) | — |
| dialogs | screen boxes | the held permission hook, then Copilot's own dialog by keys; under `--allow-all` answered `allow` at once (no box) unless an ask rule names it | — |
| typed "No" reason | yes | **inside the hold**: the hook's `deny` message. **Past it**: `3`, the reason, Return (S3b measured) — only on a host that types keys then words (`api.supports.dialogKeysThenTyped`); today's host has no such answer shape, so it stays Esc | host gap |
| questions | `question.ts` | `ask_user` posed (its `toolCallId`, the `enum` as options); **a pick answered from the phone** by ↑/↓ + Return | S3 re-read: letters typed at the form land in the COMPOSER as a queued prompt — so never a typed answer; S3c: the highlight read off the screen, then arrows + Return in ONE write, and `tool.execution_complete` carried the pick ("User responded: blue"), nothing queued |
| instructions | plugin dir | `env-file`: the host writes `session:instructions/AGENTS.md`, `COPILOT_CUSTOM_INSTRUCTIONS_DIRS` names it (S1) | — |
| ask rules | native | `gate` (the host's answer gate) | Copilot has allow/deny flags, no ask (S2) |
| context | meter + log | tokens from the usage checkpoint / OTel span; **window** = `session.usage_record.usage.maxPromptTokens` of the sample's own model (1.0.98: 272000 for gpt-6-luna = `/context`'s `17k/272k`); **compactions** from `session.compaction_start`/`_complete` | never `model.turn_started.modelInfo`: under Auto it names another model (gpt-4o-mini, 128000) |
| transcript, delivery, tokens | log | `events.jsonl` + OTel | — |
| effort | ladder | absent | the flag is `--reasoning-effort`; ignored under Auto (this account); readable per turn from `user.message.responsesReasoning.effort` (S4b) |
| plan | planbox | `exit_plan_mode` call posed (text = the session's `plan.md`, else the summary), closed by its completion / `abort`; approve = `2` (Accept, continue in Interactive = Manual Approval; a digit commits, measured), given only if the log still shows the plan open at the tap | keep planning ("4. Suggest changes") unmeasured: refused in words |
| mode | footer | `session.mode_changed` (written AT each Shift+Tab once the log exists): interactive = `default`, plan = `plan`, autopilot = `bypassPermissions` (read so the phone can step out of it; `set` never presses into it); also read from the main agent's `user.message.agentMode` / `permission.requested.agentMode` (a prompt's absent `agentMode` is not read: autopilot's is unmeasured); unknown again at `session.start`/`resume`/`shutdown`, except a /fork's own resume (same TUI), which keeps it; `set` = as many Shift+Tabs as the measured cycle (interactive → plan → autopilot → interactive) needs, in one answer, so plan → default never stops in autopilot | the other modes are launch flags only |
| commands | claude's set | `copilot help commands` (no model call), once per CLI version; `local` from the one table the delivery's `startsNoTurn` also reads (`commands.mjs` `SLASH`): measured for `/context`, `/usage`, `/env`, `/fork` (true) and `/compact`, `/fleet` (false), the rest from the help text (UI true, model commands false); `/autopilot /changelog /rename /pr /chronicle /share /move` unclassified — no `local`, and the delivery treats them as prompts | — |
| spend (session) | log | THIS host session's: the last `session.usage_checkpoint` minus the last one at or before its launch (the recorded `prepare()`, kept across a daemon restart, else `spawnedAt`) — Copilot's totals carry across a resume and a fork starts with the parent's copied checkpoints (measured), so a resumed session or a fork launched on its own no longer reports earlier launches' spend; a `/fork` typed in the session counts the whole session's; tokens, AI credits as `native`; subagents' tokens split out by their `agentId` usage records in the same window (exact to the token); no dollars; null until the launch's first checkpoint | credits are not stated per subagent |
| usage | `/usage` | names source `copilot` (the in-repo `copilot-usage` extension's reading; this plugin never reads the account): the host keeps ONE registration per source for a backend (usmc `usagesources.ts`, `yields`) | no wall: no exhaustion text seen yet |
| limits | `limit.ts` | absent | no stated CLI wall signal measured |
| conversations | store | source: list + remove (`conversations.mjs`). List: every `<home>/session-state/<uuid>/` whose `workspace.yaml` `cwd` (or `session.start`'s) is the repo (realpath), once it has an `events.jsonl` — **every Copilot session for that folder, plain-terminal ones included**, each resumable with `--session-id`; title = `workspace.yaml` `name`, first prompt off the log's first 64 KiB, newest first, capped at 200. Remove: that one dir, refused in words for a bad id, a dir outside `session-state` once symlinks resolve, another folder, a synced to GitHub (`mc_task_id`/`mc_session_id`; Copilot's own delete also removes the synced copy) session, one a Copilot process holds (lock or process log) or one this host has open | delete safety below |
| agents | store | `subagent.started`/`completed`/`failed` (top-level `agentId`, `agentDisplayName`); reader turns carry `agentTypes` (their `task` calls' `agent_type`) and `agentsRunning` (started, no ending, newest event under 10 min old) | no per-turn tokens/cost/models: `session.usage_record` has no turn link |
| fork | store | absent | `/fork` is in-session only: it writes a new dir and `session.info {infoType:"fork"}` names the new id, and **the live TUI continues as the fork** (hooks then carry the new id) — a plugin never types it; the slot follows: it adopts the id its OWN log names (`slots.mjs` `followFork`, the old id is dropped), never by cwd |

**Conversation delete safety (measured on 1.0.91, `~/.copilot`, 400 session dirs).** Copilot's own
delete (the sessions dialog, `sessionsApi.delete`) removes exactly the session directory; `session-store.db`
(its search index) is not cleaned by any code in 1.0.91, so a row without a dir is a state Copilot itself
leaves and tolerates. `open-sessions-state.json` and `sidebar-sessions-state/` name session ids too, but
no code in the 1.0.91 CLI bundle reads or writes them (another Copilot client does); a missing dir there is
the same state Copilot's own delete leaves. So `remove` deletes the one dir and never touches `logs/`,
OTel files, the store or anything else. It refuses when the lock, the process logs or
`workspace.yaml` cannot be read (any failure but absence): they are what says whether the session is
open or synced.

One host gap keeps plugin code alive: the keys-then-words dialog answer above. (The turn-end gate is
gone: since 2.1 the host itself waits up to 1.5 s at the end edge for a context sample whose `at` is at
or after it.)

## Platforms and the hook sink

- Hooks are written with both a `bash` and (on native Windows) a `powershell` command, so the phone's permission answer path works there; the `powershell` key is not yet tried on a real Windows Copilot CLI. WSL and macOS/Linux use `bash`.
- Hook posts and answers are both signed (HMAC, with a 0600 key that never leaves the plugin's data dir). The core's sink takes a post from any process on this desktop, so the runner signs the hook name and payload, and the plugin ignores a post it cannot verify: another process cannot raise a permission box, end a turn or bind a waiting `--continue` session. The answer to a `permissionRequest` is proven back to the runner the same way. A session launched before the key existed (2026-10-29) and with no launch record keeps its turn edges unsigned, never a box or an answer. The runner posts to the sink's address only: no redirect, no HTTP proxy from the environment. Not covered: a process running as the same user can read the key
- The plugin's data dir, its `copilot-plugin/` (hook key) and `otel/` dirs are kept 0700 at every activation and launch, even when they already existed with wider modes: Copilot writes its span files 0644, and they name models, skills, tools and conversations. On native Windows the modes are not applied (chmod there sets only the read-only bit).

## Status: preview

This is a **preview** release (0.2.1). It needs GitHub Copilot CLI installed and signed in on the desktop that runs the waterplane daemon.

## Install

Installer: `install.sh --with copilot` does steps 2 and 3. By hand:

1. Install GitHub Copilot CLI and sign in once in a terminal (`copilot`, then `/login`).
2. Clone this repo and add its path to `plugins.json` in the daemon's config dir (the same place your other
   plugins are listed):

   ```json
   { "paths": ["~/dev/waterplane-plugin-copilot"] }
   ```

3. Restart the daemon. The plugin shows up in Settings → Plugins with a status line naming the
   `copilot` binary it found, and **GitHub Copilot** appears in the launcher's backend picker.

Environment (both optional): `COPILOT_CLI_BIN` — the binary to run (default: the first `copilot`
on `PATH`); `COPILOT_HOME` — Copilot's state dir (default `~/.copilot`).

Setting: **Permission hold** (default 8 s) — how long a Copilot permission request waits for a tap
on the phone before Copilot shows its own dialog in the terminal. The hook timeout written for
Copilot is the hold + 2 s (at least 10 s), so Copilot never kills a hook the phone may still answer.

Session action: **Forget allow rules** — drops the rules this session made with "don't ask again"
during the hold (see below).

## What it does today

- **Launch.** `copilot --session-id=<uuid> --plugin-dir <generated dir> [--model m]
  [permission flags]` (`--model` only when the person picked one — this account is Auto-only;
  `--reasoning-effort` never: ignored under Auto), with `COPILOT_AUTO_UPDATE=false` always (an update prompt would swallow typed
  words) and `COPILOT_OTEL_FILE_EXPORTER_PATH` pointing at a per-launch file in the plugin's own data
  dir. The id is minted by the plugin, so the session knows its Copilot id from the first second.
  Re-opening a known session uses `--session-id` too (measured: it resumes with history, where
  `--resume` fails on a session that was never prompted). `continue` without an id is `--continue`;
  `pick` and `fork` are refused in words.
- **Permission modes.** `default` (Copilot's Manual Approval), `plan` → `--plan`, `acceptEdits` →
  `--allow-tool=write`, `bypassPermissions` → `--allow-all`. `auto` and `dontAsk` have no Copilot
  equivalent and are not offered. The mode and the launch's ask rules are remembered per host
  session (memory only) for the permission hook: see "Permission dialogs" below.
- **Hooks without touching your config.** A tiny Copilot plugin (`plugin.json` + `hooks.json`, all
  13 hook names) is generated in the daemon's state dir and passed with `--plugin-dir`. Each hook
  runs `node hook/post.mjs <hook> <sink> <wait>`: node only, no curl. No config or hooks are installed in
  `~/.copilot`, and nothing is written to the repo.
- **Exact turns.** `userPromptSubmitted` starts a turn, `agentStop` ends it (measured: once per
  prompt; `assistant.turn_end` is per model step and is not used). `sessionStart` fires lazily,
  right after the FIRST prompt's `userPromptSubmitted`, so its `ready` is not passed on inside a
  turn (it used to end the first turn early, and that turn's real end then counted for nothing).
  The end edge is emitted at once; the HOST then waits (up to 1.5 s, since usmc `aa0e0668`) for a
  context sample at or after it, and the turn's `session.usage_checkpoint` lands 1–6 ms after
  `agentStop` returns (measured), so its turn-end context read is this turn's. The session reads as *hooked*
  as soon as Copilot holds its session lock (`session-state/<id>/inuse.<pid>.lock`), before any
  prompt — `sessionStart` only fires after the first one.
- **Delivery.** Copilot's composer is a `❯` row between two full-width `─` rules, the same shape the
  daemon's echo check already anchors on; the folder-trust dialog is recognised so nothing is typed
  into it (see "Folder trust on the phone"); `/context`, `/usage`, `/env` and the other UI-only slash commands are known to start no
  turn.

- **Folder trust on the phone** (`trust.mjs`, measured on 1.0.98, 2026-10-31). A folder Copilot has
  never seen opens with its own "Confirm folder trust" dialog. The screen is its only source: while
  it is up Copilot has written no `events.jsonl` and fired no hook, so the dialog source reads the
  host's screen (`api.screen`, the last 100 rows) on its poll and poses a `kind: "trust"` box —
  "Yes (this session only)", "Yes, and remember this folder for future sessions", "No (Esc) —
  Copilot exits", each with what it does. Every piece (title, folder box, question, the three rows,
  the key hint, the closing border) must be painted, or there is no box; it closes after two reads
  in a row without it, or when the session ends. A tap types the digit alone (measured: `1`
  answers, `3` exits; `2` writes the folder into Copilot's `trustedFolders`), and only if the
  dialog is still on the screen; a second tap within 4 s types nothing. Only a PERSON's tap answers
  it: the core's answer gate refuses a plugin's answer to a trust box, and the plugin answers none.
- **Permission dialogs on the phone.** Copilot's `permissionRequest` hook is HELD (the setting
  above) and the request appears on the phone as a box. Its id is the tool call's own `toolCallId`
  (read from `tool.execution_start`; for a non-shell tool, whose hook and call carry different names
  — measured: hook `edit {file_path, diff}`, call `create` or `apply_patch` — the one unanswered
  call with the same tool name, or a write call (`toolcalls.mjs`: `create`, `edit`, `apply_patch`, …)
  naming the hook's own file, both resolved against the hook's cwd (a patch may name it relative); any
  other case gets a minted id until `permission.requested` names the call). A tap goes through the daemon's one answer path and answers the hook: **Yes** ⇒
  `{behavior:"allow"}`, **No** ⇒ `{behavior:"deny", message}`. No tap in time ⇒ the daemon answers
  `{}`, Copilot shows its own dialog, and the SAME box stays on the phone, re-worded in Copilot's
  words once `permission.requested` says what the dialog is; a tap then makes the dialog's
  `answer()` return `{keys}` and the DAEMON types them into that session (its `answerBox`, WP3c;
  the plugin never types): **Yes** = `1`, Copilot's own "don't ask again" = `2` (shell only, and
  only when Copilot shows that row), **No** = Esc — the dialog's own "(Esc to stop)": Copilot
  cancels the request AND stops the turn (measured), so the phone's label says "No, and stop this
  turn (Esc)". A `3` would only open that row's reason field. Keys are given only once
  `events.jsonl` shows the dialog is up, so nothing lands in the composer. Answered this way at the
  terminal: shell, file writes (measured), and from the 1.0.91 source the same-shaped MCP, memory
  and extension-tool dialogs; a URL, path or sandbox-bypass dialog is refused in words ("answer it
  at the terminal"). The box stays open until `permission.completed` retires it, whoever answered;
  requests a hook decided (`resolvedByHook`) never become boxes. A permission dialog, a question form
  and a plan open at the same time are not answered by keys at all: which one has the keyboard is not
  known, and the plan's row 1 is Autopilot. While the side channel is down
  there are no boxes (`pending()` says "cannot say").
- **Under `--allow-all` (bypassPermissions) nothing is held, except what an ask rule names.**
  Measured 2026-10-31 (TUI 1.0.91, 1.0.98 on disk, through a real host, `--allow-all` in `ps`):
  Copilot STILL fires `permissionRequest` for ordinary calls (`{"toolName":"bash","toolInput":
  {"command":"git status --short --branch"},"permissionSuggestions":[]}`, `git log`, `mkdir`, file
  edits) — one debugging task held ~8 phone boxes in 3 minutes, and an unattended turn stalled at
  each. Now such a hook is answered `{behavior:"allow"}` at once, no box: what the launch already told
  Copilot. Not `{}`, which in the default mode brings up Copilot's own dialog (measured) and under
  `--allow-all` is unmeasured. Still held and asked exactly as in the default mode: a request one of
  the launch's ask rules names (`req.askRules`, matched over the box's words the way the host's gate
  matches them — `askrules.ts`'s `askRuleMatches`, mirrored in `dialogs.mjs`), so the host's answer
  gate (`askRulesVia: "gate"`) keeps it a person's tap; a request whose payload names a sandbox; a
  session whose `events.jsonl` last said `session.permissions_changed {allowAllPermissions: false}`;
  and a session whose launch the plugin has no record of. Each `prepare()` records its mode and
  ask rules in the plugin's data dir (`launches.json`, the newest 500), so a session re-attached
  after a daemon restart keeps answering as launched; a missing or broken file means "no record"
  (held), never a half-read one. A Shift+Tab into autopilot does NOT start answering for a session launched
  without `--allow-all`: only the launch flag does.
- **"Don't ask again" during the hold is a rule waterplane's answer gate keeps, and says so.**
  Copilot's hook output is allow / deny (+ message, interrupt) — nothing in it persists a rule, and
  the hook is asked again for the identical command (measured). So option 2 during the hold reads
  **"Yes, and don't ask again for this exact command in this session"** and carries `remember:
  {key: <the command line>}`. When a PERSON taps it, the HOST keeps that rule (its answer gate,
  memory only, this session, cleared when it exits or the plugin is switched off); the plugin keeps
  none. The next permission hook first asks `api.ruleAllows(session, command)`: yes only for that
  exact command line, and every yes is audited by the host (sent row, decision row, autofire note).
  A request whose payload has a sandbox field is never answered by a rule: the box says it asks to
  leave the sandbox and offers no option 2 (whether Copilot's hook carries such a field is not measured).
  The session row shows a badge (`allows: <command>`), a "rule kept" decision row is written when
  one appears, and the session action **Forget allow rules** drops them (`api.forgetRules`). A
  daemon older than standing rules gets NO option 2 during the hold — nothing is promised that
  nobody keeps. At the terminal dialog option 2 is Copilot's own rule (every `touch` in this repo).
- **Reader transcript.** `events.jsonl` folded by `interactionId` (one turn per prompt): prompt =
  `user.message.content`, assistant text, tool calls with input and output; the other ~150 event
  types are ignored. Read by byte offset, so a long session is not re-parsed per poll.
- **Delivery proof.** The same fold answers `landed` / `userTurns` from `user.message` events.
- **AI credits.** `GET /api/tokenstats/copilot`: credits from `session.usage_checkpoint`
  (`totalNanoAiu / 1e9`, spend = delta between checkpoints) in their own unit, beside tokens per
  model from the OTel `chat` spans (input uncached / cache read / cache write / output). Both cover
  ONE population: the sessions this plugin launched (those with an OTel file, `<id>.jsonl` or the
  span's conversation id); plain-terminal Copilot sessions in `~/.copilot` are in neither. Credits
  count from the plugin's first launch of a session, so a terminal session resumed here brings no
  older spend, and a `/fork` counts only its own credits, not the parent's it copied. "The first
  launch" is the earlier of: the start event at or before the session's first span, and the first
  start at or after the launch's recorded `prepare()` (`launches.json`). Before any span is read,
  the record's cut counts only when it is earlier than the span file's birth/mtime guess (a later
  `--resume` record must not cut off a launch that left none of its own). Token spans
  are kept for 50 days (the hourly rows cover 45), so older days carry credits only. Every log is
  read to its end before the document is answered. Nothing on disk is `available: false` with a
  sentence, never zeros.
- **Context fill.** The whole prompt of the newest main model call, from the fresher of two of
  Copilot's records: `session.usage_checkpoint` (`promptCacheBreakState`, conversation `main`,
  `lastActiveModel` → `prompt_tokens`, `completed_at`), written right after `agentStop`; and the
  last OTel `chat` span's input tokens, which the exporter flushes seconds later (so at a turn's
  end it used to be the PREVIOUS turn's call). Both are the same number for the same call
  (fixture: 15533 = 15533). The window is not claimed (Copilot only prints it on `/context`).

## Not yet (and why)

| | status |
|---|---|
| Copilot's own "don't ask again" from the phone during the hold | the hook cannot persist one; the host's answer gate keeps a rule for the exact command, in this session (above; needs a daemon with standing rules — `api.ruleAllows`) |
| A typed reason with "No" past the hold | measured (S3b: `3`, the reason, a separate Return); offered only on a host with `supports.dialogKeysThenTyped` — until then Esc stops the turn |
| Answering `ask_user` from the phone | a pick: measured (S3c) — the highlight must be on screen as measured and within 7 rows, else refused in words; typed words and free-text or multi-field forms never (the words land in the composer) |
| Terminal dialogs for URL / path / sandbox-bypass requests | not answered from the phone (refused in words); MCP, memory and extension-tool dialogs are answered from the 1.0.91 source's shape, not measured |
| A turn aborted while nobody watches | its end comes from the `abort` line, which is read while a phone watches the session; otherwise the host's own fallback ends it |
| Model list | the binary's own, per account: `copilot --acp --stdio` → `session/new` → `models.availableModels` (models.mjs), asked once per host boot; the throwaway session is closed and its dir removed. `auto` is an alias, every id hosted. Any failure ⇒ empty ⇒ the free-text field |
| `--no-remote` | exists on 1.0.91 but not passed: remote control is off by default (`remoteSteerable: false`) and no config key turns it on |
| `--plan`, `--allow-tool=write`, `--continue` | accepted by the 1.0.91 parser; their effect on a session was not exercised. `--reasoning-effort` too (S4b: ignored under Auto), and is not passed |
| `--allow-all` | measured 2026-10-31 (1.0.91 TUI / 1.0.98): Copilot still fires `permissionRequest` for ordinary shell calls and file edits; the plugin answers them `allow` at once unless an ask rule names them (above). Not measured: whether Copilot would run the call on a `{}` answer under `--allow-all`, and what an ask-rule hold that expires unanswered (`{}`) then does there |

## Measured on 1.0.91

`node scripts/probe.mjs --spend` (WP4d, 2026-10-01): the real `copilot` 1.0.91 through the main
repo's real host (free loopback port, temp root/config, tmux off) and this plugin, Auto model, a
temp `COPILOT_HOME` signed in through `COPILOT_GITHUB_TOKEN` read at run time (`~/.copilot` only
read). Two spending runs (4 prompts, then 1), plus free `--launch-only` runs for the resume.
Spent **0.68 AIC** in all (0.47 + 0.21, `session.usage_checkpoint` = the footer = the ledger);
`/usage` showed `1 / 200 AIC` before and after.

| check | result |
|---|---|
| backend listed, wire caps derived from the sources (hooks, promptBoxes, transcript true) | pass |
| session `hooked` + `sideChannel` up before any prompt (session lock) | pass, 3.3–4.8 s after create (incl. the trust dialog) |
| first prompt on a cold first hook delivered | pass: ack `ok` in 1.4 s, not `unsubmitted` (1 of 1; 4 of 4 prompts in the run) |
| a turn ends exactly once (`agentStop`) | pass: edges `[active, idle]` |
| `tool.execution_start` on disk before the hook | **no**: it lands just after the hook arrives (first run: the box went out under a minted id). Fixed: the hook waits for it up to `TOOLCALL_WAIT_MS` (1.2 s) — second run: the box's id is the `toolCallId`, the line seen 17 ms before the box. A box that still misses it learns the id late (same box id) |
| permission → box → tap inside the hold (allow) → command ran | pass: tap acked 153 ms after the box, file created, `resolvedByHook: true`, box retired |
| permission → hold expires (8.2 s) → Copilot's own dialog → tap → host types `1` (`{keys}`) | pass: `permission.completed {decisionSource: "human_response", result: approved}`, box retired, command ran |
| deny inside the hold | pass: `permission.completed {kind: "denied-by-permission-request-hook", message: <ours>}`, nothing ran; the model answered "I can't run that command because the permission request was denied…" and the turn ended normally |
| `GET /api/transcript` | pass: the events.jsonl fold, one turn per prompt |
| `GET /api/tokenstats/copilot` | pass: credits (= checkpoint, to the nano) + tokens per model (Auto picked `mai-code-1.1-flash` in one run, `gpt-6-luna` in the other) |
| `--no-remote` | exists (WP4a was wrong); remote is off by default — not passed |
| resume by `--session-id` shows the history | pass |
| resumed session `hooked` before a prompt | **failed, fixed**: a resume of a session WITH history writes no `inuse.<pid>.lock`. The channel now also reads the live pid's `logs/process-<ms>-<pid>.log` (`Workspace initialized: <id>`, last one wins); re-checked through the host (free, seeded history): up |

### Effort and plan mode (spike S4 + S4b, 2026-10-22)

`node scripts/spike-v2.mjs --step S4` (0 credits) and `--spend --step S4b` (one prompt), real
`copilot` 1.0.91, Copilot Free (Auto is the only model), isolated `COPILOT_HOME`. Judged by the
footer row and `events.jsonl` fields, never by the prompt's own text. Quota (`gh api
/copilot_internal/user`, chat): `quota_remaining` 189.9 before, 189.6 after S4b — **0.3 AIC, one
request**.

| check | result |
|---|---|
| plan / effort flags | `--plan`, `--mode interactive\|plan\|autopilot`, `--autopilot`; `--reasoning-effort none\|minimal\|low\|medium\|high\|xhigh\|max`; config `defaultMode`, `effortLevel`. `--auto-tier efficiency\|balance\|intelligence` is Auto's routing profile, not effort (the `/model` picker's `← Balance →` is that) |
| plan mode on screen | footer segment, before any prompt: `· Interactive ·` without flags, `· Plan ·` under `--plan`. Shift+Tab cycles Interactive → Plan → Autopilot (footer changed each time; Autopilot drops `? help`) |
| plan mode in events | yes, from the first turn: `session.mode_changed {previousMode: "interactive", newMode: "plan"}`, and `user.message.agentMode: "plan"`. Nothing before a prompt: Copilot writes no `events.jsonl` until the first model turn (a `!true` shell command wrote none), so a Shift+Tab before the first prompt is footer-only |
| `/plan`, `/effort` commands | **absent**: the `/` list filtered on `plan`, `effort`, `reason` shows only `/model` |
| effort set by `--reasoning-effort low` under Auto | **not applied**: `session.start` has no `reasoningEffort`/`selectedModel` key, `session.model_change {cause: "initial_resolution", newModel: "auto", reasoningEffort: null}`, and the turn ran at `user.message.responsesReasoning {model: "gpt-6-luna", initialEffort: "medium", effort: "medium"}` |
| effort observable | yes, per turn: `user.message.responsesReasoning.effort` (+ `initialEffort`, `model`). Older non-Auto sessions in `~/.copilot/session-state` (read only) also carry `session.start.reasoningEffort`, `session.model_change.reasoningEffort`, the checkpoint's `promptCacheBreakState…reasoning_effort` / `session_mode`, and a ladder `reasoning_effort: ["none","low","medium","high","xhigh"]` on `model.turn_started` — none of those appeared on this Auto turn |
| effort settable | **not shown on this account**: Auto ignored `low`. Whether an explicit model honours the flag needs a non-Auto model, which Copilot Free does not offer |
| plan turn behaviour | under `--plan` the model opened an `ask_user` form ("Reply ok only" / "Create a plan…") instead of answering; the turn never ended, so no `session.usage_checkpoint` was read in S4b |

## Measured on 1.0.98 (contract 2.2 slots, 2026-10-23)

Copilot 1.0.98 is the newest release past the 7-day release-age rule (1.0.99+ were younger). It is a
standalone binary installed BESIDE the Homebrew cask, never over it: the release's
`copilot-darwin-arm64.tar.gz` (SHA-256 checked against `SHA256SUMS.txt`) unpacked to
`~/.local/share/copilot-cli/1.0.98/copilot`; point the daemon at it with `COPILOT_CLI_BIN`. Pinned: the
plugin always launches with `COPILOT_AUTO_UPDATE=false`, under which the launcher runs its BUILT-IN
version (measured: the 1.0.91 cask binary stays 1.0.91 with 1.0.98 in the package cache; the 1.0.98
binary stays 1.0.98). Undo = unset `COPILOT_CLI_BIN`, delete that dir and
`~/Library/Caches/copilot/pkg/darwin-arm64/1.0.98`. Side effect: the first run unpacked 1.0.98 into
that cache, so a plain-terminal `copilot` with auto-update on (newest cached) now runs 1.0.98 too.

One live session in a private tmux server, isolated `COPILOT_HOME`, Auto (`--model auto
--auto-tier efficiency`), the generated hooks dir posting to a local sink. Quota (`gh api
/copilot_internal/user`, chat): 189.6 before, 188.6 after — **1.0 AIC for 4 prompts** (smoke,
`/compact`, a plan, `/fleet`). Events: `test/fixtures/copilot-1.0.98/` (redacted), replayed by
`test/v22.test.mjs`.

| probe | result |
|---|---|
| smoke | hooks `userPromptSubmitted` → `sessionStart` → `agentStop`, checkpoint after, as on 1.0.91 |
| window | `/context`: `gpt-6-luna · 17k/272k`; `usage_record.maxPromptTokens` 272000 and `compaction_start.tokenLimit` 272000 agree; `model.turn_started` said gpt-4o-mini 128000 (wrong model under Auto) |
| `/compact` | `session.compaction_start {currentTokens 16887, tokenLimit, trigger "manual"}`, `session.compaction_complete {success, preCompactionTokens 45, postCompactionTokens 309}` (conversation only), `preCompact` hook; one model call, no usage_record for it (the checkpoint counts it) |
| plan | Shift+Tab → `session.mode_changed`; the turn wrote `plan.md` and called `exit_plan_mode {summary}`; dialog rows: 1 Accept → Autopilot, 2 Accept → Interactive, 3 Exit without running, 4 Suggest changes; `2` → `session.mode_changed plan→interactive`, `human_response.recorded {responseKind exit_plan_mode, planContent}`, the call completed "Plan approved!" |
| mode cycle | three Shift+Tabs: three `session.mode_changed` lines at once, footer `Plan` / `Autopilot` / `Interactive` |
| `/fork` | no model call; new dir + `session.info {infoType:"fork"}` naming the new id; later hooks carry the FORK's id |
| `/fleet` | `subagent.started` ×2 / `subagent.completed` ×2 in the log, `subagentStart`/`subagentStop` hooks (parent's sessionId, `agentId`), each subagent also fires `userPromptSubmitted`/`agentStop` under its OWN id; checkpoint includes the subagents |
| wall | not seen (quota never ran out). Capture when it does: the screen text and any `session.error`/`session.warning`/`model.turn_failed` line |

## Measured on 1.0.91 — fix/known-limits

`PROBE_STEPS=rule,write,nolate node scripts/probe.mjs --spend` (2026-10-02), two runs: the first
found the non-shell matching gap (hook `edit`, call `apply_patch`) and stopped; the second ran
clean. **0.72 AIC in all** (0.26 + 0.47, `session.usage_checkpoint`). The second run's events are
`test/fixtures/copilot-1.0.91/known-limits-1091.jsonl`, replayed by `test/knownlimits.test.mjs`.

| check | result |
|---|---|
| hook output can persist a rule | **no**: the 1.0.91 bundle's hook output is allow/deny + message + interrupt; `permissionSuggestions` arrives empty; the identical command fires the hook again |
| option 2 inside the hold → a rule | pass (then kept by the plugin; since moved into the host's answer gate, checked only against the fake CLI + the gate's own e2e): allowed, badge `allows: touch probe-rule.txt`; the same command again answered `allow` by the rule in 86 ms, no box, `resolvedByHook` |
| file write past the hold | pass: box under the call's id, re-worded to `Do you want to create …?`; `1` typed → `approved`, `human_response`, file created. Dialog on screen: `1. Yes` / `2. Yes, and don't ask again for file operations when in this repo (…)` / `3. No, and tell Copilot what to do differently (Esc to stop)` |
| "No" past the hold | Esc typed → `permission.completed {cancelled, "Session aborted"}`, `abort`, checkpoint, **no agentStop**; nothing ran |
| checkpoint after agentStop / abort | 1–11 ms; its main-conversation `prompt_tokens` = this turn's (14148, 14267, 14465, 14529) |
| context fill at the turn's end | pass for every agentStop turn: the host's turn-end read published this turn's number (e.g. 14267 after 14148). The Esc turn in that run read the previous one; the `abort` end edge was added after it and is pinned by the fake e2e and the fixture, not re-run on the real CLI |

## Verdict

**Ship-ready** for the installer's catalogue on Copilot 1.0.91, with the two fixes above (both
from this probe, both re-checked against the real binary). Every path a person takes from the
phone — launch, deliver, turn edges, permission allow / deny inside the hold, the terminal dialog
answered by a tap past it, transcript, AI credits, resume — worked end to end through the real
host. Caveats, said rather than hidden: the permission modes are parsed but, except `--allow-all`
(its permission hooks, above), their effect was not exercised; the folder-trust dialog is answered by a tap on the phone (since
2026-10-31, above) or at the terminal. The three limits this verdict used to list are fixed and measured below
("fix/known-limits").

## Layout

| file | what |
|---|---|
| `waterplane-plugin.json` | the manifest: id `copilot`, `backends: ["copilot"]`, the env names, the hold setting |
| `host.mjs` | `activate(api)`: hooks dir, `api.onHook`, `api.backend` (caps, facts, sources) |
| `launch.mjs` | binary resolution, argv, env, the instructions file, `askRulesVia` |
| `hooks.mjs`, `hook/post.mjs` | the generated `--plugin-dir` plugin and the runner its hooks invoke |
| `delivery.mjs` | the composer / trust / slash literals |
| `trust.mjs` | the folder-trust dialog read off the screen, its options and keys (posed by `dialogs.mjs`) |
| `slots.mjs`, `turns.mjs`, `channel.mjs`, `paths.mjs` | one slot per session and which a hook belongs to (`api.bindConversation`); turn edges (the end held for its usage checkpoint); channel health off the session lock |
| `dialogs.mjs` | the permission dialog source (the held hook, its fall-through, the typed No, option 2's `remember`) and the `ask_user` question source, off the `events.jsonl` tail |
| `transcript.mjs`, `ledger.mjs`, `context.mjs`, `otel.mjs`, `jsonl.mjs` | the fold + delivery proof, the AI-credit ledger (its document also carries `hourly`, the last 45 days of local-hour rows, and the caps carry `spendUnit: "AI credits"` — both additive for API 2.3, ignored by a 2.2 host), the context sample (checkpoint or span, the fresher), the OTel `chat` span reader, `api.tail` with a reset callback |
| `scripts/probe.mjs` | the opt-in real-binary check (`--spend`; `--launch-only` and `PROBE_STEPS` spend less or nothing) |
| `fake/copilot.mjs` | a fake `copilot` for tests: session dir + locks, the hooks from `--plugin-dir`, events built from the fixture, a `❯` composer, `run: <cmd>` / `write: <file>` raising a permission hook that blocks on the sink until `timeoutSec`, the numbered dialog (a digit commits a row, the last row's digit only opens its reason field, Esc aborts the turn with no agentStop), a checkpoint at once and the OTel span 2.5 s later; `ask: <q>` drawing S3's `ask_user` form; which `AGENTS.md` it was pointed at |

## Tests

```bash
node --test                 # unit, the measured fixtures, and the fake CLI driving the generated hooks; the plugin testkit is vendored (test/vendor/), so a fresh clone runs it
node scripts/e2e-host.mjs   # a real daemon from the main repo (MAIN_REPO, built; the rule checks need standing rules), this plugin, the fake copilot
node scripts/probe.mjs --spend   # the REAL copilot through a real daemon: spends ~0.7 AI credits
PROBE_STEPS=rule,write,nolate node scripts/probe.mjs --spend   # the fix/known-limits checks: ~0.47
```

`e2e-host.mjs` boots the main repo's built host on a free loopback port with a temp root, a temp
config dir and a temp `COPILOT_HOME`, tmux and the preflight off — never port 8770, never your
config, never `~/.copilot`. `MAIN_REPO=<path>` points it (and two checks in `test/host.test.mjs`) at
another checkout; without a build they skip and say so. `WATERPLANE_REPO` (or `MAIN_REPO`) also
points `node --test` at that checkout's live testkit instead of the vendored one;
`npm run sync:testkit` re-pins the vendored copy.

## Releasing

Unit tests pass against fixtures; the bugs a release shipped with (a mode set from plan to default
that stopped in autopilot) only showed with the real binary. So before a release:

```bash
npm run release:check   # npm test, then probe.mjs --launch-only, then copilot-drift.mjs
```

It needs `copilot` installed and signed in (the probe reads the token from `~/.copilot`, only
reading), and the main waterplane checkout built (`MAIN_REPO`, default `~/dev/usmc`) for the real
host. `--launch-only` sends no prompt: launch, hook, `/usage`, three Shift+Tab presses around the
mode cycle (checked only when the log names the modes; otherwise noted as not checked), kill and
resume. It spends 0 AI credits and exits non-zero on any FAIL. `copilot-drift` compares the installed
`copilot` with the versions measured here, but it does NOT fail on drift (it exits non-zero only when
it cannot assess), so read its output: if it reports more than 0, measure the new version first (fixtures under `test/fixtures/copilot-<ver>/`) before releasing.

Rules this plugin must answer exactly as the host does — the ask-rule matcher and the gate's words,
the typed-reason check, the composer anchors, the key, hold and command-list bounds — are copies,
each marked `twin: <name>` in a source comment and bound by a check in `test/twins.mjs` that runs
on both sides: the copy against recorded host answers (`test/fixtures/host-twins.json`) or the
vendored contract, and the built host against the same record. A new copy gets a marker and a
check; `node scripts/twins.mjs` lists them (`--reading` is the `unpinnedTwins` health reading).
When the host changes one of these rules, the host-side twin test fails: re-record the fixture
from the host and fix the copy.

Then bump `version` in `package.json` and `waterplane-plugin.json`, commit with the probe's result
line (`10/11 pass` style) in the message, and tag `v<version>`. `--spend` (about 4 prompts) is the
fuller check when the permission path changed.
