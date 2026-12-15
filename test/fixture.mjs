import { mock } from "./helpers.mjs";
import routes from "./openapi-routes.json" with { type: "json" };
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

export const materials = {
  note: { note_type: "story", note: "a red box" },
  phrase: { phrase: "red car", interpretation: "红车", origin: "test", tags: [] },
  interpretation: { interpretation: "红色", tags: [] },
  notepad: { title: "Colors", content: "# Colors\nred", tags: [], brief: "" },
};
const voc = { id: "w", spelling: "red" };
const deck = { id: "d", revision: 1, name: "colors", is_private: true };
const chapterset = { id: "s", deck_id: "d", revision: 1, chapter_ids: ["a", "b"] };
const chapter = { id: "a", deck_id: "d", revision: 1, name: "A", card_ids: ["c"] };
const other = { ...chapter, id: "b", card_ids: [] };
const card = { id: "c", deck_id: "d", revision: 1, content: "red", grammar_version: 3 };
const file = {
  id: "f",
  url: "https://example.invalid/file",
  mime: "image/png",
  size: 4,
  expire_time: "2099-01-01",
};
const root = "markji/decks/d";
const templates = Object.keys(routes).sort((a, b) => a.split("{").length - b.split("{").length);
function validate({ path, method, query, body }) {
  const actual = method + " " + path;
  const route = templates.find((s) => new RegExp("^" + s.replace(/\{\w+\}/g, "[^/]+") + "$").test(actual));
  assert.ok(route, actual);
  const params =
    method === "GET"
      ? Object.fromEntries(query)
      : body instanceof FormData
        ? Object.fromEntries(body)
        : (body ?? {});
  const { allowed, required } = routes[route];
  for (const key of required) assert.ok(key in params, route + " required " + key);
  for (const key of Object.keys(params)) assert.ok(allowed.includes(key), route + " unexpected " + key);
  for (const segment of route.matchAll(/\{(\w+)\}/g)) {
    const key = segment[1];
    if (key in params)
      assert.equal(
        String(params[key]),
        actual.split("/")[route.slice(0, segment.index).split("/").length - 1],
      );
  }
  return { route, params };
}
export function fixture(writes, trace) {
  const deleted = new Set();
  return mock((req) => {
    const { route, params } = validate(req);
    trace({ route, params });
    const { path, method, body } = req;
    if (path.startsWith("memo/")) {
      switch (path.slice(5)) {
        case "vocabulary":
          return { voc };
        case "vocabulary/query":
          return { voc: [voc] };
        case "study/get_study_progress":
          return { progress: { total: 5, finished: 2, study_time: 4500 } };
        case "study/get_today_items":
          return { today_items: [] };
        case "study/query_study_records":
          return { records: [], count: 0 };
        case "study/add_words":
          return { added_count: 1 };
        case "study/advance_study":
          return { advanced_count: 1 };
      }
      const [, collection, id] = path.split("/");
      const kind = collection.slice(0, -1);
      const row = {
        id: "r",
        status: "UNPUBLISHED",
        ...materials[kind],
        ...(kind === "notepad" ? { type: "NOTEPAD", list: [] } : {}),
      };
      if (method === "GET") return id ? { [kind]: row } : { [collection]: deleted.has(kind) ? [] : [row] };
      if (method === "DELETE") {
        deleted.add(kind);
        return ["note", "interpretation"].includes(kind)
          ? new Response(null, { status: 204 })
          : { [kind]: { ...row, status: "DELETED" } };
      }
      return { [kind]: { ...row, ...body[kind] } };
    }
    if (method === "GET") {
      switch (path) {
        case "markji/decks/folders":
          return { folders: [{ id: "g" }] };
        case "markji/decks":
          return { decks: [deck], total: 1 };
        case root:
          return { deck };
        case root + "/history/summary":
          return {
            stats: { deck_id: "d", total_record_count: 1, total_version_count: 1 },
            filters: { operations: [], object_classes: [] },
          };
        case root + "/history/versions":
          return { versions: [{ deck_revision: 1 }] };
        case root + "/history/versions/1/records":
          return { revision: 1, records: [{ snapshot_id: "v" }] };
        case root + "/history/records/v":
          return { detail: { snapshot_id: "v", deck_id: "d", operation: "CREATE", before: null } };
        case root + "/chapters":
          return { chapterset, chapters: [chapter, other] };
        case root + "/chapters/a":
          return { chapter };
        case root + "/chapters/b":
          return { chapter: other };
        case root + "/cards/c":
          return { card };
      }
    }
    switch (path) {
      case root + "/chapters":
        return { chapter, chapterset };
      case root + "/chapters/a":
        return { chapter: { ...chapter, name: body.name } };
      case root + "/chapters/sort":
        return { chapterset: { ...chapterset, chapter_ids: body.chapter_ids } };
      case root + "/chapters/a/cards":
        return { card: { ...card, ...body.card }, chapter };
      case root + "/cards/c":
        return { card: { ...card, ...body.card } };
      case root + "/chapters/a/cards/move":
        return { old_chapter: chapter, new_chapter: other };
      case "markji/files":
        return { file };
      case "markji/files/query":
        return { files: [file] };
    }
    throw new Error("Unmapped fixture route");
  }, writes);
}
if (import.meta.main) {
  const { service } = fixture(process.argv[2] === "write", (rec) =>
    appendFileSync(process.argv[3], JSON.stringify(rec) + "\n"),
  );
  await service.tools().server().connect(new StdioServerTransport());
}
