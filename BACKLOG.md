# Backlog

Design work picked on 2026-11-01, after the design rounds `4816d66..ec4eff3`. Each item removes a
cause of bugs, not one bug. "Check" says how to tell it worked. Measure before building where
Copilot's behaviour is in question (see CLAUDE.md: measured, not assumed).

| # | What | Why | Cost | How to check it worked |
|---|---|---|---|---|
| P1 | One event-line classifier (`isSubagent`, `runBoundary`) used by every events.jsonl fold: sessionlog, transcript, dialogs, ledger, context | The folds read session.start/resume/shutdown 4 different ways. The subagent `agentId` rule is in transcript and part of sessionlog, but not in dialogs, ledger or context. Bug T1 was this rule missing in one fold. | First measure a subagent that asks, needs permission and aborts (`probe --spend`, ~1 credit). Then about 3 h. | A new fixture where every fold agrees, and a test that each fold applies the classifier. |
| P2 | dialogs reads events.jsonl through `jsonl.follow`, not its own fd reader | It is the last second line reader. Bug D4 lived only in it, and it lacks follow's inode/replace guarantees (S6). It needs the host's `api.tail` to start at the end, or accepting a full quiet catch-up. | A host contract change (cross-repo) plus about 2 h | `readLines` is deleted; the D4 and S6 tests run on the one reader. |
| P4 | Context: a subagent span carrying the parent's conversation id could become "the main context" (plausible, unmeasured — measure a subagent's span first). The per-sample cost landed 2026-12-17: `last()` is kept per conversation as spans arrive (11.4 → 0.13 ms a sample over 100k spans). | Prevents a wrong context reading | 1 h after a measurement | A subagent span fixture whose `last()` stays the main conversation's. |
