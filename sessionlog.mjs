/**
 * One fold per Copilot session over its `events.jsonl` for the contract 2.2 slots — every reading
 * here is a line Copilot wrote, measured on 1.0.98 (probe 2026-10-23, fixtures in
 * `test/fixtures/copilot-1.0.98/`). Nothing is guessed: no line ⇒ null / absent.
 *
 *   mode        `session.mode_changed {previousMode, newMode}` — written AT the Shift+Tab once the
 *               session has an events.jsonl (measured: three presses, three lines, cycle
 *               interactive → plan → autopilot → interactive). interactive ⇒ "default",
 *               plan ⇒ "plan", autopilot ⇒ "bypassPermissions" (the nearest PermissionMode, read so the
 *               phone sees it and can step out of it; Copilot's permissions are their own axis,
 *               `/permissions` / `/allow-all`, so `set` never presses INTO it). Also each main-agent
 *               `user.message.agentMode` / `permission.requested.agentMode` (same names, the mode it
 *               ran in; a prompt's is absent in interactive and autopilot is unmeasured, so an
 *               absent one says nothing). A new process on the same log (`session.start` / `session.resume`, neither
 *               names a mode) or a `session.shutdown` makes it unknown again until the next of those
 *               lines; a /fork's own resume (right after "Forked from") is the same TUI and keeps it.
 *   window      `session.usage_record.usage.maxPromptTokens` for the model that call used — the
 *               number Copilot's own `/context` prints ("gpt-6-luna · 17k/272k") and
 *               `session.compaction_start.tokenLimit` repeats. NOT `model.turn_started.modelInfo`:
 *               under Auto that names another model (gpt-4o-mini, 128000) than the one used.
 *   compactions `session.compaction_start {currentTokens, trigger}` then
 *               `session.compaction_complete {success}`; preTok = currentTokens (the whole fill,
 *               Copilot's count), postTok absent (`postCompactionTokens` counts the conversation
 *               only, not the fill), auto=false only for trigger "manual".
 *   spend       `session.usage_checkpoint` (running total of the Copilot session, written after
 *               agentStop; it carries across a resume, and a fork's file starts with copies of the
 *               parent's at their own times — measured): tokens = Σ accountingSnapshot.tokenDetails,
 *               credits = totalNanoAiu / 1e9. The HOST session's spend is the last checkpoint minus
 *               the last one at or before its launch (`spendOf(f, since)`). Subagent calls are
 *               inside that total (measured to the token); their own `session.usage_record` lines
 *               carry a top-level `agentId`, so agentTok = Σ of those in the same window and
 *               tok = Δtotal − agentTok. Credits are not stated per subagent: native.amount is the
 *               whole delta, agentAmount absent. A total that went DOWN (never seen) gives no figure.
 *   agents      `subagent.started` / `subagent.completed` / `subagent.failed` (top-level agentId).
 *   plan        `tool.execution_start` of tool `exit_plan_mode` (posed; the plan file is
 *               `<session-state>/<id>/plan.md`), closed by that call's `tool.execution_complete`,
 *               an `abort`, or `human_response.recorded {responseKind: "exit_plan_mode"}`.
 *   runs        events.jsonl is appended across process runs (1.0.91: three `session.shutdown`,
 *               two `session.resume` in one file). A shutdown/resume/start closes what the old
 *               process left open: the posed plan (its dialog died with the TUI) and running
 *               subagents (ended at that line's time).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { follow, FOLDS_MAX, recent } from "./jsonl.mjs";
import { copilotIdResolver, eventsPath, SESSION_ID_RE } from "./paths.mjs";
import { readFailed } from "./warn.mjs";

const WANT = ["session.info", "session.mode_changed", "session.start", "session.resume", "session.shutdown", "\"agentMode\"", "session.compaction_", "session.usage_record", "session.usage_checkpoint",
  "subagent.", "exit_plan_mode", "tool.execution_complete", "\"abort\""];
const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
const ts = (e) => { const t = Date.parse(e?.timestamp); return Number.isFinite(t) ? t : undefined; };

/**
 * Shift+Tab's cycle, measured (probe-main-1098 06:30:35–39). A `set` presses up to length-1
 * times: within the host's `SOURCE_KEYS_MAX`. twin: modeKeysMax
 */
export const MODE_CYCLE = Object.freeze(["interactive", "plan", "autopilot"]);

/** Copilot's mode name → the PermissionMode it reads as, or null (unknown). Autopilot runs without
 *  asking, so it reads as the most permissive mode rather than hiding behind null. */
export function modeOf(name) {
  return name === "interactive" ? "default" : name === "plan" ? "plan" : name === "autopilot" ? "bypassPermissions" : null;
}

export function emptyFold() {
  return { mode: null, windows: new Map(), lastModel: null, compactions: [], pending: null, checkpoint: null, checkpoints: [],
    agentRecs: [], agents: new Map(), plan: null, planClosed: null, forkTo: null, forkedIn: false };
}

/** Apply one events.jsonl record to a fold (exported for tests: replay a fixture). */
export function applyEvent(f, e) {
  const d = e?.data ?? {};
  const at = ts(e);
  switch (e?.type) {
    case "session.info": {
      // `/fork`, in THIS session's log: "Forked this session into "<name>" (<new id>)." (1.0.98). The
      // fork's own log says "Forked from … (<parent>)" instead — never read as a target.
      const m = d.infoType === "fork" && typeof d.message === "string" && d.message.startsWith("Forked this session into")
        ? /\(([0-9a-fA-F-]{36})\)\.?\s*$/.exec(d.message) : null;
      if (m && SESSION_ID_RE.test(m[1])) f.forkTo = m[1].toLowerCase();
      // A fork's log COPIES its parent's history (fork lines included) and then says "Forked from":
      // whatever came before is the parent's, not a fork this session made.
      else if (d.infoType === "fork") {
        f.forkTo = null;
        // …and its `session.resume` right after is the same TUI going on under the new id (measured:
        // 2 ms apart, the parent's last Shift+Tab copied just before): the mode carries over.
        if (typeof d.message === "string" && d.message.startsWith("Forked from")) f.forkedIn = true;
      }
      break;
    }
    case "session.mode_changed":
      if (typeof d.newMode === "string") f.mode = d.newMode;
      break;
    case "user.message":
    case "permission.requested":
      // The main agent's prompt or permission prompt names the mode it ran in; a subagent's
      // (top-level `agentId`) is not the TUI's. An ABSENT agentMode is not read: measured only in
      // interactive (plan always writes "plan"), but no autopilot prompt was ever measured.
      if (!e.agentId && typeof d.agentMode === "string" && d.agentMode) f.mode = d.agentMode;
      break;
    case "session.start":
    case "session.resume":
    case "session.shutdown": {
      // Another process run on this log: the old TUI's mode, plan dialog and subagents are gone —
      // except the mode across a /fork's own resume (same process).
      const forked = e.type === "session.resume" && f.forkedIn;
      f.forkedIn = false;
      if (!forked) f.mode = null;
      // A fork line from an earlier run (or a copied history) is stale: only this run's /fork may move a slot.
      if (e.type !== "session.shutdown") f.forkTo = null;
      if (f.plan) { f.planClosed = f.plan.id; f.plan = null; }
      for (const a of f.agents.values()) if (a.endedAt == null) a.endedAt = at != null && at >= a.startedAt ? at : a.startedAt;
      break;
    }
    case "session.usage_record": {
      const u = d.usage ?? {};
      if (typeof u.model === "string" && u.model) {
        const w = num(u.maxPromptTokens);
        if (w && Number.isInteger(w) && w > 0) f.windows.set(u.model, w);
        if (!e.agentId) f.lastModel = u.model;
      }
      const n = (num(u.inputTokens) ?? NaN) + (num(u.outputTokens) ?? NaN);
      if (typeof e.agentId === "string" && Number.isFinite(n) && at != null) f.agentRecs.push({ at, n });
      break;
    }
    case "session.compaction_start":
      f.pending = { currentTokens: num(d.currentTokens), trigger: d.trigger };
      break;
    case "session.compaction_complete":
      if (d.success === true && at != null) {
        const c = { at };
        if (f.pending?.currentTokens != null) c.preTok = f.pending.currentTokens;
        if (f.pending?.trigger === "manual") c.auto = false;
        f.compactions.push(c);
      }
      f.pending = null;
      break;
    case "session.usage_checkpoint": {
      const td = d.accountingSnapshot?.tokenDetails;
      let tok;
      if (td && typeof td === "object") {
        const parts = Object.values(td).map((v) => num(v?.tokenCount));
        tok = parts.length && parts.every((v) => v != null) ? parts.reduce((a, b) => a + b, 0) : undefined;
      }
      const nano = num(d.totalNanoAiu);
      if (at != null && (tok != null || nano != null)) { f.checkpoint = { at, tok, credits: nano != null ? nano / 1e9 : undefined }; f.checkpoints.push(f.checkpoint); }
      break;
    }
    case "subagent.started":
    case "subagent.completed":
    case "subagent.failed": {
      const id = typeof e.agentId === "string" ? e.agentId : null;
      if (!id || at == null) break;
      const a = f.agents.get(id) ?? { id, startedAt: at };
      const name = typeof d.agentDisplayName === "string" && d.agentDisplayName ? d.agentDisplayName : typeof d.agentName === "string" && d.agentName ? d.agentName : undefined;
      if (name) a.name = name;
      if (e.type !== "subagent.started") a.endedAt = at;
      f.agents.set(id, a);
      break;
    }
    case "tool.execution_start":
      if (d.toolName === "exit_plan_mode" && typeof d.toolCallId === "string" && at != null) {
        const s = typeof d.arguments?.summary === "string" ? d.arguments.summary : "";
        f.plan = { id: d.toolCallId, summary: s, at };
      }
      break;
    case "tool.execution_complete":
      if (f.plan && d.toolCallId === f.plan.id) { f.planClosed = f.plan.id; f.plan = null; }
      break;
    case "human_response.recorded":
      if (f.plan && d.response?.responseKind === "exit_plan_mode") { f.planClosed = f.plan.id; f.plan = null; }
      break;
    case "abort":
      if (f.plan) { f.planClosed = f.plan.id; f.plan = null; }
      break;
  }
  return f;
}

/**
 * What the session launched at `since` (ms) has spent: the last checkpoint minus the last one
 * written before `since` (measured: the totals carry across a resume, and a fork's file starts
 * with the parent's checkpoints at their own times). Null when no checkpoint was written since
 * (cannot say yet: a turn may be running). Without `since`, the running total.
 */
export function spendOf(f, since) {
  const cp = f.checkpoint;
  if (!cp) return null;
  const from = Number.isFinite(since) ? since : -Infinity;
  // a checkpoint stamped AT the launch is the earlier process's (a launch's first one follows a turn)
  if (cp.at <= from) return null;
  let base = null;
  for (const c of f.checkpoints) if (c.at <= from) base = c; // file order: the copies, then this launch's
  const out = { at: cp.at };
  const after = base ? base.at : -Infinity;
  const agentTok = f.agentRecs.filter((r) => r.at > after && r.at <= cp.at).reduce((a, r) => a + r.n, 0);
  const tok = cp.tok == null ? null : base ? (base.tok == null ? null : cp.tok - base.tok) : cp.tok;
  if (tok != null && tok >= 0) {
    if (agentTok > 0 && agentTok <= tok) { out.tok = tok - agentTok; out.agentTok = agentTok; }
    else if (agentTok === 0) out.tok = tok;
  }
  const credits = cp.credits == null ? null : base ? (base.credits == null ? null : cp.credits - base.credits) : cp.credits;
  if (credits != null && credits >= 0) out.native = { amount: credits, unit: "AI credits" };
  return out.tok != null || out.native ? out : null;
}

/**
 * createSessionLog({ home, idOf, tail }) → { fold(ss), planText(ss, plan) } — one tail per
 * Copilot id, filtered to the lines above, re-read from the start when the file is replaced.
 */
export function createSessionLog({ home, idOf, tail }) {
  const homeDir = () => (typeof home === "function" ? home() : home);
  const folds = new Map();
  const idFor = copilotIdResolver(idOf);
  function fold(ss) {
    const id = idFor(ss);
    const h = homeDir();
    if (!id || !h) return null;
    const c = recent(folds, id, () => {
      const n = { f: emptyFold(), id };
      n.tail = follow(tail, eventsPath(h, id), (e) => applyEvent(n.f, e), {
        filter: (l) => WANT.some((w) => l.includes(w)), onReset: () => { n.f = emptyFold(); },
      });
      return n;
    }, FOLDS_MAX);
    c.tail.advance();
    return c.f;
  }
  /** The plan as Copilot wrote it: plan.md when present (the file `exit_plan_mode` presents), else the summary. */
  function planText(ss, plan) {
    const id = idFor(ss), h = homeDir();
    let file = "";
    try { if (id && h) file = readFileSync(join(h, "session-state", id, "plan.md"), "utf8").trim(); } catch (e) { readFailed(e, "reading the session plan", h); /* none */ }
    return file || plan.summary;
  }
  /** The id this session's own log says it was forked into, or null. */
  const forkOf = (ss) => fold(ss)?.forkTo ?? null;
  return { fold, planText, idFor, forkOf };
}

/** The 2.2 sources over one session log. `caps` = the descriptor's caps (for the mode set). */
/**
 * `sinceOf(ss)`: when the host session's launch ran (ms) — its spend counts from there.
 * `inFront(ss)`: the name of another dialog open in the terminal, which could take a plan's key, or null.
 */
export function createLogSources(log, { pollMs = 500, sinceOf = (ss) => ss?.spawnedAt, inFront = () => null } = {}) {
  const mode = {
    current(ss) { const f = log.fold(ss); return f ? modeOf(f.mode) : null; },
    async set(ss, target) {
      if (target !== "default" && target !== "plan") return { ok: false, reason: "Copilot switches only between Interactive and Plan here; this mode is a launch flag." };
      const f = log.fold(ss);
      const now = f ? f.mode : null;
      if (now == null) return { ok: false, reason: "Copilot's mode is not readable yet in this run (its log names it at a Shift+Tab, a plan-mode prompt or a permission prompt); switch it at the terminal (Shift+Tab)." };
      if (modeOf(now) === target) return { ok: true };
      // Every press the cycle needs, in ONE answer: plan → default is two (plan → autopilot →
      // interactive). One press would stop in autopilot, and a request for the SAFER mode would
      // leave the most autonomous one.
      const from = MODE_CYCLE.indexOf(now), to = MODE_CYCLE.indexOf(target === "plan" ? "plan" : "interactive");
      if (from < 0) return { ok: false, reason: `Copilot reports a mode this plugin does not know ("${now}"); switch it at the terminal (Shift+Tab).` };
      return { keys: "\x1b[Z".repeat((to - from + MODE_CYCLE.length) % MODE_CYCLE.length) };
    },
  };
  const context = {
    compactions(ss) { const f = log.fold(ss); return f ? f.compactions.map((c) => ({ ...c })) : null; },
    windowFor(ss, model) { const f = log.fold(ss); return f && model ? f.windows.get(model) : undefined; },
  };
  const tokens = {
    session(ss) {
      const f = log.fold(ss);
      if (!f) return null;
      let since;
      try { since = sinceOf(ss); } catch { since = undefined; }
      return spendOf(f, since);
    },
  };
  const agents = {
    list(ss) {
      const f = log.fold(ss);
      if (!f) return null;
      return [...f.agents.values()].map((a) => ({ id: a.id, ...(a.name ? { name: a.name } : {}), startedAt: a.startedAt, ...(a.endedAt != null ? { endedAt: a.endedAt } : {}) }));
    },
  };
  const plan = {
    watch(ss, on) {
      let shown = null;
      const tick = () => {
        const f = log.fold(ss);
        if (!f) return;
        if (shown && (!f.plan || f.plan.id !== shown)) { const id = shown; shown = null; on.closed(id); }
        if (f.plan && f.plan.id !== shown) {
          const id = shown = f.plan.id;
          on.posed({
            id, text: log.planText(ss, f.plan),
            // "2. Accept plan and continue in Interactive execution mode (Manual Approval…)" — a digit
            // commits the row (measured); never row 1, which would switch to Autopilot.
            // Asked again at the tap: the box is up to a poll behind the log, and a `2` typed after
            // the plan was answered at the desk would land in whatever is there now — at a
            // permission dialog it is "Yes, and don't ask again".
            approve: async () => {
              if (log.fold(ss)?.plan?.id !== id) return { ok: false, reason: "that plan is no longer open — it was answered or withdrawn" };
              const other = inFront(ss);
              if (other) return { ok: false, reason: `${other} is open as well, so the phone cannot tell which one the key would reach — answer the plan at the terminal` };
              return { keys: "2" };
            },
            keepPlanning: async () => ({ ok: false, reason: "Copilot's \"Suggest changes\" row was not measured from the phone; answer it at the terminal." }),
          });
        }
      };
      tick();
      const t = setInterval(tick, pollMs);
      t.unref?.();
      return () => clearInterval(t);
    },
  };
  return { mode, context, tokens, agents, plan };
}
