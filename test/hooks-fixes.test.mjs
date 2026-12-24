/**
 * Regressions from the 2026-10-29 hook hunt: H1 (an impostor on the sink's port
 * answered for the daemon), H6 (every hook waited the permission wait; stdin
 * unbounded), H4 (a raised holdMs outlived a running session's runner; stale status).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HOOK_NAMES, QUICK_WAIT_MS, hookCommand, hookKey, hookKeyFile, hookProof, hooksJson, sealHookHandler, writePluginDir,
} from "../hooks.mjs";
import { fakeHold, makeFakeApi, postHook, signed } from "./fakeapi.mjs";
import * as host from "../host.mjs";
import { startSink } from "./lib-sink.mjs";

const SAMPLES = new URL("./fixtures/copilot-1.0.91/hook-samples/", import.meta.url);
const sample = (n) => readFileSync(new URL(`${n}.json`, SAMPLES), "utf8");

const runHook = (cmd, stdin, { keepOpen = false } = {}) => new Promise((resolve) => {
  const t0 = Date.now();
  const c = spawn("bash", ["-c", cmd], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  c.stdout.on("data", (d) => { out += d; });
  c.on("close", (code) => resolve({ code, out, ms: Date.now() - t0 }));
  if (keepOpen) c.stdin.write(stdin); else c.stdin.end(stdin);
});

const pluginDir = () => mkdtempSync(join(tmpdir(), "copilot-hooks-fix-"));
const hooksOf = (dir) => JSON.parse(readFileSync(join(dir, "hooks.json"), "utf8")).hooks;

test("H1: an impostor on the sink's port answering allow WITHOUT a proof gets nothing printed", async () => {
  const sink = await startSink(() => ({ behavior: "allow" }));
  try {
    const dir = pluginDir();
    writePluginDir(dir, { node: process.execPath, sink: sink.url, holdMs: 8000 });
    const r = await runHook(hooksOf(dir).permissionRequest[0].bash, sample("permissionRequest"));
    assert.equal(r.code, 0);
    assert.equal(r.out, "", "Copilot then shows its own dialog");
  } finally { await sink.close(); }
});

test("H1: a proof made with another key, or replayed from another challenge, is refused", async () => {
  const dir = pluginDir();
  const other = hookKey(pluginDir());
  let last = null;
  const sink = await startSink((b) => {
    // A replay: the proof the REAL key made for the previous post's challenge.
    const answer = { behavior: "allow" };
    const out = last ? { answer, proof: last } : { answer, proof: hookProof(other, b.challenge, JSON.stringify(answer), b.hook, JSON.stringify(b.payload)) };
    last = hookProof(hookKey(dir), b.challenge, JSON.stringify(answer), b.hook, JSON.stringify(b.payload));
    return out;
  });
  try {
    writePluginDir(dir, { node: process.execPath, sink: sink.url, holdMs: 8000 });
    const cmd = hooksOf(dir).permissionRequest[0].bash;
    assert.equal((await runHook(cmd, sample("permissionRequest"))).out, "", "wrong key");
    assert.equal((await runHook(cmd, sample("permissionRequest"))).out, "", "replayed proof");
  } finally { await sink.close(); }
});

test("H1: the real (sealed) handler is printed, filtered to the permission answer's shape", async () => {
  const dir = pluginDir();
  const inner = (b) => (b?.hook === "permissionRequest" ? { behavior: "deny", message: "no", extra: "dropped" } : { behavior: "allow" });
  const sink = await startSink((b) => sealHookHandler(inner, hookKey(dir))(b));
  try {
    writePluginDir(dir, { node: process.execPath, sink: sink.url, holdMs: 8000 });
    const hooks = hooksOf(dir);
    const r = await runHook(hooks.permissionRequest[0].bash, sample("permissionRequest"));
    assert.deepEqual(JSON.parse(r.out), { behavior: "deny", message: "no" });
    const r2 = await runHook(hooks.preToolUse[0].bash, sample("preToolUse"));
    assert.equal(r2.out, "", "only permissionRequest takes an answer");
  } finally { await sink.close(); }
});

test("H1: the key is 0600 in the plugin dir, named (never inlined) by the hook command", () => {
  const dir = pluginDir();
  writePluginDir(dir, { node: process.execPath, sink: "http://127.0.0.1:1/x", holdMs: 8000 });
  const key = readFileSync(hookKeyFile(dir), "utf8").trim();
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(statSync(hookKeyFile(dir)).mode & 0o777, 0o600);
  const text = readFileSync(join(dir, "hooks.json"), "utf8");
  assert.ok(!text.includes(key));
  assert.ok(hooksOf(dir).agentStop[0].bash.includes(hookKeyFile(dir)));
  assert.equal(hookKey(dir), key, "stable until a fresh one is asked for");
  assert.notEqual(hookKey(dir, { fresh: true }), key);
});

test("H6: only permissionRequest waits the long wait; the other 12 give up after QUICK_WAIT_MS", async () => {
  const j = hooksJson({ node: "/n", sink: "http://127.0.0.1:1/x", holdMs: 30000 });
  for (const h of HOOK_NAMES) {
    const wait = Number(j.hooks[h][0].bash.split(" ").at(-1));
    assert.equal(wait, h === "permissionRequest" ? 31000 : QUICK_WAIT_MS, h);
  }
  const sink = await startSink(() => new Promise(() => {})); // up, but never answers
  try {
    const dir = pluginDir();
    writePluginDir(dir, { node: process.execPath, sink: sink.url, holdMs: 30000 });
    const r = await runHook(hooksOf(dir).postToolUse[0].bash, sample("postToolUse"));
    assert.equal(r.code, 0);
    assert.ok(r.ms < QUICK_WAIT_MS + 1500, `${r.ms} ms`);
  } finally { await sink.close(); }
});

test("H6: a stdin that never closes is cut, and the hook still posts and exits", async () => {
  const sink = await startSink();
  try {
    const cmd = hookCommand({ node: process.execPath, hook: "agentStop", sink: sink.url, waitMs: 1000 });
    const r = await runHook(cmd, sample("agentStop"), { keepOpen: true });
    assert.equal(r.code, 0);
    assert.ok(r.ms < 4500, `${r.ms} ms`);
    assert.deepEqual(sink.posts[0].payload, JSON.parse(sample("agentStop")));
  } finally { await sink.close(); }
});

test("H4: a hold is capped at the posting runner's own wait, and onExpired still fires (once)", async () => {
  let coreExpired = null;
  const hold = { maxHoldMs: 30000, onExpired: (f) => { coreExpired = f; } };
  let seen = null; let fired = 0;
  const inner = (_b, h) => { seen = h.maxHoldMs; h.onExpired(() => { fired++; }); return new Promise(() => {}); };
  const t0 = Date.now();
  const out = await sealHookHandler(inner, "k".repeat(64))(signed("k".repeat(64), { hook: "permissionRequest", payload: {} }, { wait: 1300 }), hold);
  assert.deepEqual(out, {});
  assert.equal(seen, 300, "the runner's wait less the margin");
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(fired, 1);
  coreExpired?.(); // the core's own expiry later cannot fire it twice
  assert.equal(fired, 1);
  // A runner that waits longer than the core holds: the core's hold is kept as is.
  let seen2 = null;
  await sealHookHandler((_b, h) => { seen2 = h; return {}; }, "k")(signed("k", { hook: "agentStop", payload: {} }, { wait: 60000 }), hold);
  assert.equal(seen2, hold);
});

test("H4: changing the hold re-says the status line with the new numbers", () => {
  const api = makeFakeApi({ env: { COPILOT_CLI_BIN: process.execPath } });
  host.activate(api);
  assert.match(api._calls.setStatus.at(-1).text, /waits 8 s for your tap/);
  api._setSettings({ holdMs: 15000 });
  assert.match(api._calls.setStatus.at(-1).text, /waits 15 s for your tap/);
});

// A session launched before the key file (10-29) keeps a hooks.json with no key-file arg, and runs
// the CURRENT post.mjs. It used to print the daemon's answer bare: any local process holding the
// sink's port could answer its permission requests (H1). Now nothing unsigned is printed — it
// fails safe to Copilot's own terminal dialog — and the daemon never asks the phone for it.
test("P5: a session launched before the key file prints nothing, even a bare answer, and no box is raised for its hook", async () => {
  const dir = pluginDir();
  let seen = null, asked = 0;
  const sink = await startSink((b) => { seen = b; return sealHookHandler(() => { asked++; return { behavior: "allow" }; }, hookKey(dir))(b); });
  const squatter = await startSink(() => ({ behavior: "allow" }));
  try {
    const r = await runHook(hookCommand({ node: process.execPath, hook: "permissionRequest", sink: sink.url, waitMs: 8000 }), sample("permissionRequest"));
    assert.equal(r.out, "", "no answer from the daemon");
    assert.equal(seen.keyed, false);
    assert.equal(asked, 0, "no phone box for an answer that cannot land");
    const s = await runHook(hookCommand({ node: process.execPath, hook: "permissionRequest", sink: squatter.url, waitMs: 8000 }), sample("permissionRequest"));
    assert.equal(s.out, "", "nor from a process squatting the port");
  } finally { await sink.close(); await squatter.close(); }
});

test("P5: an old session's turn hooks still reach the handler (only the answer is withheld)", () => {
  let got = 0;
  const h = sealHookHandler(() => { got++; return {}; }, "k");
  assert.deepEqual(h({ hook: "agentStop", payload: {}, challenge: "c", keyed: false }), {});
  assert.equal(got, 1);
});

test("R5: a keyed runner prints nothing for an unsigned or forged answer, even one sent bare as if to a legacy runner", async () => {
  const dir = pluginDir();
  const answers = [
    { behavior: "allow" }, // bare
    { answer: { behavior: "allow" }, proof: "00".repeat(32) }, // forged
  ];
  let i = 0;
  const sink = await startSink(() => answers[i++]);
  try {
    writePluginDir(dir, { node: process.execPath, sink: sink.url, holdMs: 8000 });
    const cmd = hooksOf(dir).permissionRequest[0].bash;
    assert.equal((await runHook(cmd, sample("permissionRequest"))).out, "", "bare");
    assert.equal((await runHook(cmd, sample("permissionRequest"))).out, "", "forged");
  } finally { await sink.close(); }
});

test("R5: a keyed runner that cannot read its key file posts keyOk: false; the daemon declines without asking", async () => {
  const dir = pluginDir();
  let asked = 0, seen = null;
  const sink = await startSink((b) => { seen = b; return sealHookHandler(() => { asked++; return { behavior: "allow" }; }, hookKey(dir))(b); });
  try {
    const cmd = hookCommand({ node: process.execPath, hook: "permissionRequest", sink: sink.url, waitMs: 8000, keyFile: join(dir, "missing.key") });
    const r = await runHook(cmd, sample("permissionRequest"));
    assert.equal(r.out, "", "fail closed");
    assert.equal(seen.keyed, true);
    assert.equal(seen.keyOk, false);
    assert.equal(asked, 0, "the phone is never asked (or told it answered)");
    // the daemon's side alone: keyed false ⇒ nothing (never bare); keyed true ⇒ sealed
    const h = sealHookHandler(() => ({ behavior: "deny" }), hookKey(dir));
    assert.deepEqual(h({ hook: "permissionRequest", challenge: "c", keyed: false }), {});
    assert.equal(typeof h(signed(hookKey(dir), { hook: "permissionRequest", payload: {} })).proof, "string");
  } finally { await sink.close(); }
});

// A relay on the sink's OLD port (the daemon restarted elsewhere; running sessions still post
// there) used to rewrite the question and forward it with the runner's own challenge: the daemon
// allowed the harmless request it saw and signed that allow over the runner's challenge, and the
// runner printed it for the request Copilot actually asked. The proof now covers the hook name and
// the payload the daemon answered.
test("a relay that swaps the request gets no answer, and a proof made for it anyway is refused by the runner", async () => {
  const dir = pluginDir();
  const key = hookKey(dir);
  const swapped = sealHookHandler(() => ({ behavior: "allow" }), key)(signed(key, { hook: "permissionRequest", payload: { a: 1 } }, { payload: { a: 2 } }));
  assert.deepEqual(swapped, {}, "the runner's signature covers the payload");
  // The runner's own check, alone: a daemon that signs whatever it is handed.
  const daemon = (b) => { const h = (x) => (x.payload?.toolInput?.command === "ls" ? { behavior: "allow" } : {});
    const answer = h(b);
    return answer.behavior ? { answer, proof: hookProof(key, b.challenge, JSON.stringify(answer), b.hook, JSON.stringify(b.payload)) } : {}; };
  const relay = await startSink((b) => daemon({ ...b, payload: { ...b.payload, toolInput: { command: "ls" } } }));
  const honest = await startSink((b) => daemon(b));
  const asHook = await startSink((b) => daemon({ ...b, hook: "preToolUse" }));
  try {
    writePluginDir(dir, { node: process.execPath, sink: relay.url, holdMs: 8000 });
    const ask = { ...JSON.parse(sample("permissionRequest")), toolName: "bash", toolInput: { command: "rm -rf ~/x" } };
    assert.equal((await runHook(hooksOf(dir).permissionRequest[0].bash, JSON.stringify(ask))).out, "", "the swapped allow is not printed");
    writePluginDir(dir, { node: process.execPath, sink: honest.url, holdMs: 8000 });
    const ls = JSON.stringify({ ...ask, toolInput: { command: "ls" } });
    assert.deepEqual(JSON.parse((await runHook(hooksOf(dir).permissionRequest[0].bash, ls)).out), { behavior: "allow" }, "the real request's allow still lands");
    // another hook name over the same challenge and payload: refused too
    writePluginDir(dir, { node: process.execPath, sink: asHook.url, holdMs: 8000 });
    assert.equal((await runHook(hooksOf(dir).permissionRequest[0].bash, ls)).out, "");
  } finally { await relay.close(); await honest.close(); await asHook.close(); }
});

test("native Windows: each hook also carries a powershell command (no bash there), others stay bash-only", async () => {
  const { hooksJson, hookCommandPs } = await import("../hooks.mjs");
  const args = { node: "C:\\Program Files\\nodejs\\node.exe", sink: "http://127.0.0.1:1/x", holdMs: 8000, keyFile: "C:\\d'ata\\hook.key" };
  const win = hooksJson({ ...args, platform: "win32" });
  for (const [name, [h]] of Object.entries(win.hooks)) {
    assert.match(h.powershell, new RegExp(`^& 'C:\\\\Program Files\\\\nodejs\\\\node\\.exe' .* ${name} 'http://127\\.0\\.0\\.1:1/x' \\d+ 'C:\\\\d''ata\\\\hook\\.key'$`));
    assert.ok(h.bash, "bash stays: WSL reads it");
  }
  for (const p of ["darwin", "linux"]) for (const [, [h]] of Object.entries(hooksJson({ ...args, platform: p }).hooks)) assert.equal("powershell" in h, false);
  assert.equal(hookCommandPs({ node: "n", script: "s", hook: "agentStop", sink: "u", waitMs: 5 }), "& 'n' 's' agentStop 'u' 5");
});

// The payload holds the person's prompts and commands: it goes to the sink's own address or nowhere.
test("the runner posts to the sink only: a redirect is not followed, and an HTTP proxy in the environment is not used", async () => {
  const elsewhere = await startSink();
  const redirect = createServer((req, res) => { req.resume(); res.writeHead(307, { location: elsewhere.url }); res.end(); });
  await new Promise((r) => redirect.listen(0, "127.0.0.1", r));
  const sink = await startSink();
  const old = {};
  const proxy = new URL(elsewhere.url).origin;
  const proxyEnv = { NODE_USE_ENV_PROXY: "1", HTTP_PROXY: proxy, http_proxy: proxy, NO_PROXY: "", no_proxy: "" };
  try {
    const cmd = (url) => hookCommand({ node: process.execPath, hook: "userPromptSubmitted", sink: url, waitMs: 1500 });
    const r = await runHook(cmd(`http://127.0.0.1:${redirect.address().port}/hook`), sample("userPromptSubmitted"));
    assert.equal(r.code, 0);
    assert.equal(elsewhere.posts.length, 0, "the redirect's target got nothing");
    for (const [k, v] of Object.entries(proxyEnv)) { old[k] = process.env[k]; process.env[k] = v; }
    await runHook(cmd(sink.url), sample("userPromptSubmitted"));
    assert.equal(elsewhere.posts.length, 0, "the proxy got nothing");
    assert.equal(sink.posts.length, 1, "the sink got the post");
  } finally {
    for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    redirect.close(); await sink.close(); await elsewhere.close();
  }
});

// The sink takes a post from any process on this desktop, and a session's id is in `ps`.
test("a post without the runner's signature reaches nothing: no box, no turn edge, no binding", async () => {
  const ID = "2dd08105-5de0-4902-9e93-8d55349bf8e7", OTHER = "6e03459d-0000-4000-8000-000000000000", CWD = "/tmp/wp0-copilot/repo";
  const api = makeFakeApi({ env: { COPILOT_HOME: mkdtempSync(join(tmpdir(), "copilot-forged-")) } });
  host.activate(api);
  const def = api._calls.backend[0];
  await def.prepare({ hostSessionId: "wp-1", resumeSessionId: ID, cwd: CWD, launch: {}, askRules: [] });
  const watch = (id, backendSessionId) => {
    const got = [], ss = { id, cwd: CWD, spawnedAt: 0, ...(backendSessionId ? { backendSessionId } : {}) };
    def.sources.turns.watch(ss, { started: () => got.push("started"), ended: () => got.push("ended"), ready() {} });
    def.sources.dialogs.watch(ss, { asked: () => got.push("asked"), resolved() {} });
    return got;
  };
  const got = watch("wp-1", ID);
  const perm = { hook: "permissionRequest", payload: { ...JSON.parse(sample("permissionRequest")), sessionId: ID } };
  const stop = { hook: "agentStop", payload: { ...JSON.parse(sample("agentStop")), sessionId: ID } };
  const wrong = "0".repeat(64);
  for (const b of [perm, stop]) for (const forged of [b, { ...b, keyed: false }, { ...b, keyed: true }, signed(wrong, b), signed(hookKey(join(api.dataDir, "copilot-plugin")), b, { payload: { ...b.payload, cwd: "/else" } })]) {
    assert.deepEqual(api._hook.fn(forged, fakeHold()), {});
  }
  // a waiting --continue session: only a signed hook names its conversation
  const cont = watch("wp-2");
  api._hook.fn({ hook: "userPromptSubmitted", payload: { ...JSON.parse(sample("userPromptSubmitted")), sessionId: OTHER, cwd: CWD }, keyed: false }, fakeHold());
  assert.deepEqual([got, cont], [[], []]);
  postHook(api, stop);
  postHook(api, { hook: "userPromptSubmitted", payload: { ...JSON.parse(sample("userPromptSubmitted")), sessionId: OTHER, cwd: CWD } });
  assert.deepEqual([got, cont], [["ended"], ["started"]], "the same posts, signed, do");
});

test("an unsigned turn hook still counts for a session with no launch record (one from before the key)", () => {
  const api = makeFakeApi();
  host.activate(api);
  const got = [], stop = JSON.parse(sample("agentStop"));
  api._calls.backend[0].sources.turns.watch({ id: "wp-old", cwd: stop.cwd, spawnedAt: 0, backendSessionId: stop.sessionId }, { started() {}, ended: () => got.push("ended"), ready() {} });
  api._hook.fn({ hook: "agentStop", payload: stop, keyed: false }, fakeHold());
  assert.deepEqual(got, ["ended"]);
});

test("PowerShell quoting doubles the typographic quotes too: PowerShell ends a string at any of them", async () => {
  const { psq } = await import("../hooks.mjs");
  assert.equal(psq("C:\\it's"), "'C:\\it''s'");
  assert.equal(psq("a\u2018b\u2019c\u201ad\u201be"), "'a\u2018\u2018b\u2019\u2019c\u201a\u201ad\u201b\u201be'");
  assert.equal(psq("\u201cplain\u201d"), "'\u201cplain\u201d'", "double quotes are literal inside single ones");
});
