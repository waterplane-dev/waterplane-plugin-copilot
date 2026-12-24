/**
 * The `conversations` slot: Copilot's saved sessions for one directory, and deleting one.
 *
 * Measured on 1.0.91 (paths.mjs header, plus the B2 delete-safety check in README):
 *  - every session is `<home>/session-state/<uuid>/`; `workspace.yaml` names its `cwd` and, once
 *    Copilot has named it (auto or `/rename`), its `name`; `events.jsonl` appears with the first
 *    prompt, its `user.message` lines carry `data.content`. A dir with no `events.jsonl` was never
 *    prompted (`--resume` refuses it), so it is not a conversation yet and is not listed.
 *  - `<home>` is the PERSON's Copilot home, shared with plain-terminal sessions, so the list is every
 *    Copilot session for that cwd — each resumable with `--session-id` — not only this plugin's.
 *  - Copilot's own delete (the sessions dialog's x x, `sessionsApi.delete`) removes exactly the
 *    session directory; no code in 1.0.91 deletes the matching `session-store.db` rows, so a row
 *    without a dir is a state Copilot itself leaves. Removing the one dir here does the same.
 *
 * `list` answers null only when `<home>/session-state` cannot be read (ABSENT, never an empty
 * archive); `[]` when it exists and nothing matches.
 */
import { open, readdir, realpath, rm, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { liveHolder, logHolder, SESSION_ID_RE, workspaceFields } from "./paths.mjs";
import { readFailed } from "./warn.mjs";

export const LIST_LIMIT = 200;
/** Only the head of `events.jsonl` is read for a listing: the first prompt is near the top. */
export const HEAD_BYTES = 64 * 1024;
/** …but after a `system.message` that grows with custom instructions (45-53 KB measured), so the
 *  head grows in HEAD_BYTES steps until a `user.message` line is in it, up to this bound. */
export const HEAD_MAX = 1024 * 1024;
const PROMPT_MAX = 120;

const oneLine = (s, max) => {
  const t = String(s).replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
};

const real = async (p) => {
  if (typeof p !== "string" || !p) return null;
  try { return await realpath(p); } catch (e) { readFailed(e, "resolving a real path", p); return p; }
};

/** The complete JSON lines in the head of a file — through the first `user.message` line, within
 *  HEAD_MAX (a cut last line is dropped). */
async function headLines(path) {
  let fh;
  try { fh = await open(path, "r"); } catch (e) { readFailed(e, "opening a conversation log", path); return []; }
  try {
    let buf = Buffer.alloc(0), full = false;
    while (buf.length < HEAD_MAX) {
      const chunk = Buffer.alloc(Math.min(HEAD_BYTES, HEAD_MAX - buf.length));
      const { bytesRead } = await fh.read(chunk, 0, chunk.length, buf.length);
      buf = Buffer.concat([buf, chunk.subarray(0, bytesRead)]);
      if (bytesRead < chunk.length) { full = true; break; }
      // Raw-byte test: the big line need not parse to know the prompt is not in yet.
      const cut = buf.lastIndexOf(10);
      if (cut >= 0 && /"type":\s*"user\.message"/.test(buf.toString("latin1", 0, cut))) break;
    }
    const text = buf.toString("utf8");
    const lines = text.split("\n");
    if (!full) lines.pop();
    const out = [];
    for (const l of lines) {
      if (!l.trim()) continue;
      try { out.push(JSON.parse(l)); } catch { /* not a line we can read */ }
    }
    return out;
  } finally { await fh.close(); }
}

/** `{ cwd, name, remote, firstPrompt }` for one session dir, off workspace.yaml and the log's head. */
async function describe(dir, opts) {
  const ws = workspaceFields(dir, opts);
  const head = await headLines(join(dir, "events.jsonl"));
  let cwd = ws?.cwd || null;
  if (!cwd) {
    const start = head.find((e) => e?.type === "session.start");
    const c = start?.data?.context?.cwd;
    cwd = typeof c === "string" && c ? c : null;
  }
  const msg = head.find((e) => e?.type === "user.message" && typeof e?.data?.content === "string" && e.data.content.trim());
  return {
    cwd,
    name: ws?.name ? oneLine(ws.name, PROMPT_MAX) : undefined,
    remote: !!(ws?.mc_task_id || ws?.mc_session_id),
    firstPrompt: msg ? oneLine(msg.data.content, PROMPT_MAX) : undefined,
  };
}

/** A file's identity and content stamp; "-" when it is absent. */
const stampOf = (st) => (st ? `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}` : "-");

/**
 * dir → `{ stamp, d }`: `describe` reads up to HEAD_MAX of every session's log, and a person's
 * store holds hundreds of sessions (937 measured, 430 ms a listing), so a listing re-reads only
 * the dirs whose `events.jsonl` or `workspace.yaml` changed since. Pruned to the dirs the last
 * listing of that store saw. Only the listing uses it: `removeConversation` always reads afresh.
 */
const described = new Map();

async function describeCached(dir, eventsStat) {
  let ws = null;
  try { ws = await stat(join(dir, "workspace.yaml")); } catch (e) { readFailed(e, "statting a session's workspace.yaml", dir); }
  const stamp = `${stampOf(eventsStat)}|${stampOf(ws)}`;
  const hit = described.get(dir);
  if (hit && hit.stamp === stamp) return hit.d;
  const d = await describe(dir);
  described.set(dir, { stamp, d });
  return d;
}

/** Copilot's sessions for `cwd`, newest first, capped. Null = the store cannot be read (ABSENT). */
export async function listConversations(home, cwd, { limit = LIST_LIMIT } = {}) {
  const root = join(home, "session-state");
  let names;
  try { names = await readdir(root); } catch (e) { readFailed(e, "reading the session list", root); return null; }
  const want = await real(cwd);
  if (!want) return [];
  const rows = [];
  const seen = new Set();
  /** Many sessions share one cwd: each distinct one is resolved once per listing. */
  const reals = new Map();
  const realOnce = async (p) => { if (!reals.has(p)) reals.set(p, await real(p)); return reals.get(p); };
  // stat every session at once (the threadpool overlaps them); the logs are then read one by one
  const ids = names.filter((id) => SESSION_ID_RE.test(id));
  const stats = await Promise.all(ids.map((id) => stat(join(root, id, "events.jsonl"))
    .catch((e) => { readFailed(e, "statting a session's events log", join(root, id)); return null; }))); // null: never prompted
  for (const [i, id] of ids.entries()) {
    const dir = join(root, id);
    const st = stats[i];
    if (!st?.isFile()) continue;
    seen.add(dir);
    const d = await describeCached(dir, st);
    if (!d.cwd || (await realOnce(d.cwd)) !== want) continue;
    rows.push({ id, updatedAt: st.mtimeMs, ...(d.name ? { title: d.name } : {}), ...(d.firstPrompt ? { firstPrompt: d.firstPrompt } : {}) });
  }
  for (const dir of described.keys()) if (dir.startsWith(root + sep) && !seen.has(dir)) described.delete(dir);
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  return rows.slice(0, Math.max(0, limit));
}

/**
 * Delete one session dir, or refuse in words. Refused: a malformed id; a dir that is not strictly
 * inside `<home>/session-state` once symlinks are resolved (or is itself a symlink); a different
 * cwd; a session synced to GitHub (mc_task_id / mc_session_id); one a Copilot process holds (lock or process log);
 * one this host has routed to a live session (`held`); one whose files or Copilot's logs cannot be
 * read, since they are what says whether it is synced or open. Deletes THAT ONE DIR only.
 */
export async function removeConversation(home, cwd, id, { alive, held = () => false } = {}) {
  if (typeof id !== "string" || !SESSION_ID_RE.test(id)) return { ok: false, reason: "that is not a Copilot session id" };
  const root = join(home, "session-state");
  const dir = join(root, id);
  let realRoot, realDir;
  try { realRoot = await realpath(root); realDir = await realpath(dir); } catch (e) { readFailed(e, "resolving a conversation's real path", dir); return { ok: false, reason: "no such conversation" }; }
  if (realDir !== join(realRoot, id) || !realDir.startsWith(realRoot + sep)) {
    return { ok: false, reason: "that conversation's folder is not inside Copilot's session-state folder, so it is left alone" };
  }
  const cannotTell = (e) => ({ ok: false, reason: `Copilot's files could not be read (${e?.code ?? "error"}), so it is not known whether that conversation is in use; it is left alone` });
  let d;
  try { d = await describe(realDir, { strict: true }); } catch (e) { return cannotTell(e); }
  const want = await real(cwd);
  if (!d.cwd || !want || (await real(d.cwd)) !== want) return { ok: false, reason: "that conversation belongs to a different folder" };
  if (d.remote) return { ok: false, reason: "that conversation is synced to GitHub; delete it in Copilot, which removes the synced copy too" };
  const lid = id.toLowerCase();
  if (held(lid)) return { ok: false, reason: "that conversation is open in a session on this host — close it first" };
  let holder;
  try { holder = liveHolder(realDir, alive, { strict: true }) ?? logHolder(home, lid, alive, { strict: true }); } catch (e) { return cannotTell(e); }
  if (holder !== null) {
    return { ok: false, reason: "that conversation is open in a Copilot process on this desktop — close it there first" };
  }
  try { await rm(realDir, { recursive: true, force: false }); } catch (e) { readFailed(e, "deleting a conversation", realDir); return { ok: false, reason: `delete failed (${e?.code ?? "error"})` }; }
  return { ok: true };
}

/** The descriptor's `sources.conversations`. `held(id)` = this host has that Copilot id routed. */
export function createConversationSource({ home, held = () => false, alive } = {}) {
  const h = () => (typeof home === "function" ? home() : home);
  return {
    list: (cwd) => listConversations(h(), cwd),
    remove: (cwd, id) => removeConversation(h(), cwd, id, { held, alive }),
  };
}
