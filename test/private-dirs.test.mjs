// The plugin's dirs are this user's only, even when they already existed 0755 (an earlier version,
// or a host that made the data dir with the umask): mkdirSync's mode applies only to a dir it makes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writePluginDir } from "../hooks.mjs";
import { buildLaunch } from "../launch.mjs";
import { makeFakeApi } from "./fakeapi.mjs";
import * as host from "../host.mjs";

const mode = (p) => statSync(p).mode & 0o777;
const posix = process.platform !== "win32";

test("an existing 0755 plugin dir, span dir and data dir are left 0700", { skip: !posix && "POSIX modes only" }, () => {
  const d = mkdtempSync(join(tmpdir(), "copilot-private-"));
  try {
    const plugin = join(d, "plugin"), otel = join(d, "otel");
    for (const p of [plugin, otel]) { mkdirSync(p); chmodSync(p, 0o755); }
    writePluginDir(plugin, { node: process.execPath, sink: "http://127.0.0.1:1/h", holdMs: 1000 });
    assert.equal(mode(plugin), 0o700, "the hooks plugin dir");
    assert.equal(mode(join(plugin, "hook.key")), 0o600, "the key file");
    buildLaunch({ launch: {} }, { pluginDir: plugin, otelDir: otel });
    assert.equal(mode(otel), 0o700, "the span dir Copilot writes 0644 files into");

    const api = makeFakeApi({ dataDir: join(d, "data"), env: { COPILOT_CLI_BIN: process.execPath, COPILOT_HOME: join(d, "home") } });
    mkdirSync(api.dataDir, { recursive: true }); chmodSync(api.dataDir, 0o755);
    mkdirSync(join(api.dataDir, "otel")); chmodSync(join(api.dataDir, "otel"), 0o755);
    host.activate(api);
    assert.equal(mode(api.dataDir), 0o700, "the data dir, at activate");
    assert.equal(mode(join(api.dataDir, "otel")), 0o700, "its span dir, at activate");
  } finally { rmSync(d, { recursive: true, force: true }); }
});
