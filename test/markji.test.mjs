import test from "node:test";
import assert from "node:assert/strict";
import { mock } from "./helpers.mjs";
const deck = { id: "d", name: "English", revision: 2, is_private: true };
const ch = { id: "a", deck_id: "d", revision: 1, name: "today", card_ids: ["c", "e"] };
const dest = { ...ch, id: "b", card_ids: [] };
const set = { id: "s", deck_id: "d", revision: 3, chapter_ids: ["a", "b"] };
const card = { id: "c", deck_id: "d", revision: 1, content: "red", grammar_version: 3 };
const file = {
  id: "f",
  mime: "image/png",
  size: 4,
  url: "https://example.invalid/temp",
  expire_time: "2027-01-01",
};
function data({ path, body, method }) {
  if (method === "GET") {
    if (path === "markji/decks/d") return { deck };
    if (path.endsWith("/chapters")) return { chapterset: set, chapters: [ch, dest] };
    if (path.endsWith("/chapters/a")) return { chapter: ch };
    if (path.endsWith("/chapters/b")) return { chapter: dest };
    if (path.endsWith("/cards/c")) return { card };
  }
  if (path.endsWith("/sort")) return { chapterset: { ...set, chapter_ids: body.chapter_ids } };
  if (path.endsWith("/chapters/a")) return { chapter: { ...ch, name: body.name } };
  if (path.endsWith("/chapters")) return { chapter: { ...ch, id: "n" }, chapterset: set };
  if (path.endsWith("/move")) return { old_chapter: ch, new_chapter: dest };
  if (path.endsWith("/files")) return { file };
  if (path.endsWith("/files/query")) return { files: [file] };
  if (path.endsWith("/get_today_items"))
    return {
      today_items: [{ voc_id: "w", voc_spelling: "red", order: 1, is_finished: false, is_new: true }],
    };
  return { card: { ...card, ...body.card }, chapter: ch };
}
test("groups, deck, history cursors and chapter filters", async () => {
  const { call, calls } = mock((req) => {
    const { path, query } = req;
    if (path.endsWith("/folders")) return { folders: [{ id: "g" }] };
    if (path.endsWith("/decks"))
      return query.get("offset") === "1" ? { decks: [deck], total: 2 } : { decks: [], total: 0 };
    if (path.endsWith("/summary")) return new Response(null, { status: 403 });
    if (path.endsWith("/versions")) return { versions: [{ deck_revision: 1 }], next_page_token: "cursor" };
    if (path.endsWith("/records")) return { revision: 1, records: [{ snapshot_id: "s" }] };
    if (path.endsWith("/records/s"))
      return { detail: { snapshot_id: "s", deck_id: "d", operation: "DELETE", after: null } };
    return data(req);
  }, false);
  assert.equal((await call("list_markji_folders")).folders[0].id, "g");
  assert.ok((await call("list_markji_decks")).notice);
  assert.equal((await call("list_markji_decks", { offset: 1, folder_id: "g", limit: 1 })).total, 2);
  assert.equal(calls.at(-1).query.get("folder_id"), "g");
  const a = { deck: "d" };
  await call("get_markji_deck", { ...a, with_root: true });
  assert.equal(calls.at(-1).query.get("with_root"), "true");
  assert.match((await call("get_markji_history_summary", a, "FORBIDDEN")).message, /Plus/);
  await call("list_markji_versions", { ...a, limit: 101 }, "INVALID_INPUT");
  await call("list_markji_versions", { ...a, keyword: "v1" });
  await call("list_markji_versions", { ...a, keyword: "v1", page_token: "cursor" });
  assert.equal(calls.at(-1).query.get("page_token"), "cursor");
  await call("list_markji_versions", { ...a, keyword: "v2", page_token: "cursor" });
  assert.equal(calls.at(-1).query.has("page_token"), false);
  await call("list_markji_records", { ...a, revision: 1, operation: "DELETE", object_class: "CARD" });
  assert.equal(calls.at(-1).query.get("limit"), "20");
  assert.equal((await call("get_markji_record", { ...a, snapshot: "s" })).detail.after, null);
  const chapters = await call("list_markji_chapters", {
    ...a,
    updated_time: "2026-01-01T00:00:00Z",
    with_cards: false,
  });
  assert.deepEqual(chapters.chapterset.chapter_ids, ["a", "b"]);
  assert.equal(calls.at(-1).query.get("with_cards"), "false");
  assert.equal((await call("get_markji_chapter", { ...a, chapter: "b" })).chapter.id, "b");
  assert.equal((await call("get_markji_card", { ...a, card: "c" })).card.grammar_version, 3);
});
test("chapter insert, rename, sort, stale revision", async () => {
  let stale = false;
  const { call, calls, apply } = mock((req) => {
    const r = data(req);
    if (stale && r.chapterset) return { ...r, chapterset: { ...set, revision: 4 } };
    return r;
  });
  const preview = (a, code) => call("preview_markji_chapter_change", { deck: "d", ...a }, code);
  for (const a of [
    { action: "CREATE", name: "new", order: 0 },
    { action: "RENAME", chapter: "a", name: "title" },
    { action: "SORT", chapter_ids: ["b", "a"] },
  ]) {
    await apply(await preview(a));
    const body = calls.at(-1).body;
    assert.equal(body.deck, "d");
    if (a.action === "CREATE") assert.equal(body.order, 0);
    else assert.equal(body.revision, a.action === "RENAME" ? 1 : 3);
  }
  await preview({ action: "SORT", chapter_ids: ["a"] }, "INVALID_INPUT");
  await preview({ action: "SORT", chapter_ids: ["a", "a"] }, "INVALID_INPUT");
  const p = await preview({ action: "SORT", chapter_ids: ["a", "b"] });
  stale = true;
  await apply(p, "CONFLICT");
  assert.equal(calls.filter((x) => x.method === "POST").length, 3);
});
test("study to cloze card, edit GV3 and move", async () => {
  const { call, calls, apply } = mock(data);
  const word = (await call("get_today_items", { limit: 1 })).today_items[0].voc_spelling;
  const preview = (a, err) => call("preview_markji_card_change", { deck: "d", ...a }, err);
  const content = "A [F#1#" + word + "] car.\n[Pic#ID/f#]";
  const p = await preview({ action: "CREATE", chapter: "a", content });
  assert.equal(calls.filter((x) => x.method === "POST").length, 1);
  const result = await apply(p);
  assert.equal(result.card.content, content);
  assert.deepEqual(calls.at(-1).body, { deck: "d", chapter: "a", card: { content, grammar_version: 3 } });
  const choice = "[Choice#fixed#\n* red\n- blue\n]";
  await apply(await preview({ action: "UPDATE", card: "c", content: choice }));
  assert.deepEqual(calls.at(-1).body, {
    deck_id: "d",
    card_id: "c",
    card: { content: choice, grammar_version: 3 },
  });
  const move = { action: "MOVE", chapter: "a", to_chapter_id: "b", card_ids: ["c", "e"], order: 0 };
  await apply(await preview(move));
  assert.equal(calls.at(-1).body.order, 0);
  await preview({ ...move, card_ids: ["other"] }, "INVALID_INPUT");
  assert.equal(calls.filter((x) => x.path.startsWith("memo/")).length, 1);
});
test("multipart bytes, target, expiry and invalid sources", async () => {
  const { call, calls, apply } = mock(data);
  const input = { filename: "pic.png", base64: "QUJD", mime: "image/png", deck_id: "d" };
  const p = await call("preview_markji_upload", input);
  assert.doesNotMatch(JSON.stringify(p), /QUJD/);
  await apply(p);
  const form = calls.at(-1).body;
  assert.equal(form.get("deck_id"), "d");
  assert.equal(await form.get("file").text(), "ABC");
  assert.equal(form.get("file").name, "pic.png");
  for (const args of [
    { path: "/tmp/a" },
    { url: "https://example.invalid" },
    { base64: "??" },
    { base64: Buffer.alloc(1025).toString("base64") },
  ]) {
    await call("preview_markji_upload", { ...input, ...args }, "INVALID_INPUT");
  }
  assert.equal((await call("query_markji_files", { ids: ["f"], expires: 120 })).files[0].size, 4);
  assert.equal(calls.at(-1).body.expires, 120);
});
test("multipart serialization includes boundary, deck, field name and bytes, card cannot cross decks", async () => {
  const { call, apply, calls } = mock((req) =>
    req.path.endsWith("/chapters/b") ? { chapter: { ...dest, deck_id: "other" } } : data(req),
  );
  await call(
    "preview_markji_card_change",
    { action: "MOVE", deck: "d", chapter: "a", to_chapter_id: "b", card_ids: ["c"] },
    "CONFLICT",
  );
  await apply(
    await call("preview_markji_upload", {
      filename: "a.png",
      mime: "image/png",
      deck_id: "d",
      base64: "QUJD",
    }),
  );
  const { body, headers } = calls.at(-1);
  const req = new Request("https://example.invalid", { method: "POST", headers, body });
  assert.match(req.headers.get("Content-Type"), /^multipart\/form-data; boundary=/);
  const parts = await req.formData();
  assert.equal(await parts.get("file").text(), "ABC");
  assert.equal(parts.get("deck_id"), "d");
});
