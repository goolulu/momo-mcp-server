import test from "node:test";
import assert from "node:assert/strict";
import { mock } from "./helpers.mjs";
import { Previews } from "../dist/tools.js";
const word = { voc_id: "w", voc_spelling: "red" };
test("today, count, date range, validation, lookup", async () => {
  const { call, calls, tools } = mock(({ path, body }) => {
    switch (path) {
      case "memo/study/get_study_progress":
        return { progress: { finished: 1, total: 7, study_time: 90000 } };
      case "memo/study/get_today_items":
        return {
          today_items: body.is_new
            ? []
            : Array.from({ length: body.limit }, (_, i) => ({
                ...word,
                order: 5 - i,
                is_finished: false,
                is_new: false,
              })),
        };
      case "memo/study/query_study_records":
        return body.as_count
          ? { records: [], count: 27 }
          : {
              records: Array(50).fill({ ...word, study_count: 2, tags: "STICKING", add_date: "2026-11-15" }),
            };
      case "memo/vocabulary":
        return { voc: { id: "r", spelling: "red" } };
      case "memo/vocabulary/query":
        return {
          voc: [
            { id: "b", spelling: "blue" },
            { id: "r", spelling: "red" },
          ],
        };
      case "memo/phrases":
        return { phrases: [] };
      case "memo/notes":
        throw new DOMException("oops", "TimeoutError");
    }
  }, false);
  assert.ok(tools.list().every((t) => t.annotations.readOnlyHint));
  assert.equal((await call("get_study_progress")).study_time_ms, 90000);
  const result = await call("get_today_items", { is_finished: false, limit: 5 });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.at(-1).body, { is_finished: false, limit: 5 });
  assert.deepEqual(
    result.today_items.map((x) => x.order),
    [1, 2, 3, 4, 5],
  );
  assert.ok((await call("get_today_items", { is_new: true })).notice.includes("同步"));
  for (const args of [
    { limit: 1001 },
    { spellings: ["w"], is_new: true },
    { voc_ids: ["w"], spellings: ["red"] },
    { voc_ids: Array(1001).fill("w") },
  ])
    await call("get_today_items", args, "INVALID_INPUT");
  await call(
    "query_study_records",
    { next_study_date: { start: "2026-01-02T00:00:00Z", end: "2026-01-01T00:00:00Z" } },
    "INVALID_INPUT",
  );
  assert.equal(calls.length, 3);
  assert.deepEqual(
    await call("query_study_records", { next_study_date: { end: "2026-01-01T00:00:00Z" }, as_count: true }),
    { count: 27 },
  );
  assert.equal(calls.at(-1).body.next_study_date.end, "2026-01-01T08:00:00.000+08:00");
  assert.equal((await call("query_study_records", { tags: "STICKING" })).possibly_truncated, true);
  assert.equal(calls.at(-1).body.limit, 50);
  assert.equal((await call("get_vocabulary", { spelling: "red" })).voc.id, "r");
  const lookup = await call("lookup_vocabulary", { spellings: ["red", "blue", "black"] });
  assert.deepEqual(lookup.missing, ["black"]);
  assert.equal(lookup.voc[0].id, "r");
  const mats = await call("get_word_materials", { voc_id: "w", kinds: ["phrases", "notes"] });
  assert.equal(mats.materials.phrases.state, "EMPTY");
  assert.equal(mats.materials.notes.code, "TIMEOUT");
  assert.ok(!calls.some((x) => x.path.includes("interpretations")));
  await call("apply_study_change", {}, "FORBIDDEN");
});
test("single-use, subject and TTL", async () => {
  let now = 0;
  const store = new Previews(() => now);
  let n = 0;
  const put = () => store.put("x", "op", async () => ({ n: ++n }));
  const k = put();
  await assert.rejects(store.apply("y", "op", k));
  await assert.rejects(new Previews().apply("x", "op", k));
  const both = await Promise.allSettled([store.apply("x", "op", k), store.apply("x", "op", k)]);
  assert.equal(n, 1);
  assert.equal(both[1].status, "rejected");
  const k2 = put();
  now = 300000;
  await assert.rejects(store.apply("x", "op", k2));
});
test("plan preflight, counts, rejection, no retries", async () => {
  let status = 200;
  const { call, apply, calls } = mock(({ path, body }) => {
    if (path.endsWith("/query"))
      return {
        voc: [
          { id: "a", spelling: "red" },
          { id: "b", spelling: "blue" },
          { id: "c", spelling: "tie" },
          { id: "d", spelling: "tie" },
        ],
      };
    if (status === 0) throw Error("secret");
    if (status === 403) return new Response("", { status });
    return path.endsWith("add_words") ? { added_count: 1 } : { advanced_count: 2 };
  });
  const preview = (action = "ADD", spellings = ["red", "red", "blue"]) =>
    call("preview_study_change", { action, spellings });
  assert.ok(!(await preview("ADD", ["tie", "miss"])).preview_id);
  const p = await preview();
  assert.equal(p.duplicates, 1);
  assert.equal(p.advance, false);
  await call(p.execute_with, { preview_id: p.preview_id }, "INVALID_INPUT");
  await call(p.execute_with, { preview_id: p.preview_id, confirmed: true, ids: ["z"] }, "INVALID_INPUT");
  assert.ok(calls.every((x) => x.path.endsWith("query")));
  assert.equal((await apply(p)).partial, true);
  assert.deepEqual(calls.at(-1).body, { words: [{ id: "a" }, { id: "b" }], advance: false });
  await apply(p, "INVALID_PREVIEW");
  assert.equal((await apply(await preview("ADVANCE"))).advanced_count, 2);
  assert.deepEqual(calls.at(-1).body, { voc_ids: ["a", "b"] });
  const also = await call("preview_study_change", { action: "ADD", advance: true, ids: ["a"] });
  assert.match(also.impact, /无等级/);
  await apply(also);
  assert.equal(calls.at(-1).body.advance, true);
  status = 403;
  assert.match((await apply(await preview("ADVANCE"), "FORBIDDEN")).message, /10/);
  status = 0;
  const last = await preview();
  const prev = calls.length;
  await apply(last, "OUTCOME_UNKNOWN");
  await apply(last, "INVALID_PREVIEW");
  assert.equal(calls.length, prev + 1);
});
