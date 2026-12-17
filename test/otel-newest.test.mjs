// otel.last(id) keeps the newest span per conversation as spans arrive (BACKLOG P4) instead of
// scanning every kept span at each context sample. It must answer what the full scan answered:
// newest `at` wins, and on a tie the span later in file order (the scan's `>=`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeTail } from "./fakeapi.mjs";
import { createOtelReader, SPAN_KEEP_MS } from "../otel.mjs";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const span = (conv, ms, input) => JSON.stringify({ type: "span", endTime: [Math.floor(ms / 1000), (ms % 1000) * 1e6],
  attributes: { "gen_ai.operation.name": "chat", "gen_ai.conversation.id": conv, "gen_ai.usage.input_tokens": input } }) + "\n";

/** The rule `last` had before it was kept incrementally. */
const scan = (otel, id) => {
  let best = null;
  for (const c of otel.all()) if (c.conv === id && (!best || (c.at ?? 0) >= (best.at ?? 0))) best = c;
  return best;
};

test("last() answers what a full scan answers through new spans, ties across files, eviction, a reset and a removed file", () => {
  const dir = mkdtempSync(join(tmpdir(), "copilot-otel-newest-"));
  let clock = 100 * 86_400_000;
  const otel = createOtelReader(dir, { tail: fakeTail, now: () => clock });
  const f1 = join(dir, `${A}.jsonl`), f2 = join(dir, `${B}.jsonl`);
  const check = (why) => {
    otel.refresh();
    for (const id of [A, B]) assert.deepEqual(otel.last(id), scan(otel, id), `${why} (${id.slice(0, 1)})`);
  };
  try {
    writeFileSync(f1, span(A, clock - 5000, 1) + span(B, clock - 4000, 2));
    check("first read");
    appendFileSync(f1, span(A, clock - 1000, 3));
    check("a newer span appended");
    appendFileSync(f1, span(A, clock - 9000, 4));
    check("an older span appended");
    writeFileSync(f2, span(A, clock - 1000, 5));
    check("a tie in a second file");
    appendFileSync(f1, span(A, clock - 1000, 6));
    check("a tie in the first file again");
    assert.equal(otel.last(A).input, 5, "the tie goes to the later file in scan order");
    clock += SPAN_KEEP_MS - 2000;
    appendFileSync(f2, span(B, clock, 7));
    check("past the keep window for the oldest spans");
    writeFileSync(f1, span(A, clock - 100, 8)); // rewritten: smaller, the follower resets
    check("a file reset");
    unlinkSync(f2);
    check("a file removed");
    assert.equal(otel.last(A).input, 8);
    assert.equal(otel.last("cccccccc-cccc-4ccc-8ccc-cccccccccccc"), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
