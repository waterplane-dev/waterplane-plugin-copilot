/** The shape of the modules: no import cycle, and no per-session cache that only grows. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { recent } from "../jsonl.mjs";

test("the plugin's modules import each other without a cycle", () => {
  const root = new URL("../", import.meta.url);
  const deps = new Map(readdirSync(root).filter((f) => f.endsWith(".mjs"))
    .map((f) => [f, [...readFileSync(new URL(f, root), "utf8").matchAll(/^(?:import|export)\b[^;]*?from "\.\/([\w-]+\.mjs)";/gm)].map((m) => m[1])]));
  assert.ok(deps.get("host.mjs").includes("setup.mjs"), "the imports were read");
  const walk = (f, path) => {
    assert.ok(!path.includes(f), `import cycle: ${[...path, f].join(" → ")}`);
    for (const d of deps.get(f) ?? []) walk(d, [...path, f]);
  };
  for (const f of deps.keys()) walk(f, []);
});

test("recent: keeps the entries asked for last, closes the one it drops, makes it afresh when asked again", () => {
  const cache = new Map(), closed = [];
  let made = 0;
  const get = (k) => recent(cache, k, () => { made++; return { k, tail: { close: () => closed.push(k) } }; }, 2);
  const a = get("a");
  get("b");
  assert.equal(get("a"), a, "kept, and now the newest");
  get("c");
  assert.deepEqual([closed, [...cache.keys()], made], [["b"], ["a", "c"], 3]);
  assert.notEqual(get("b"), undefined);
  assert.deepEqual([closed, made], [["b", "a"], 4]);
});
