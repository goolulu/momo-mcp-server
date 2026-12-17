import test from "node:test";
import assert from "node:assert/strict";
import { mock } from "./helpers.mjs";
export const docs = {
  notepad: { title: "test", content: "# A\nred\n// blue", brief: "", tags: [] },
  interpretation: { interpretation: "红色", tags: ["1"] },
  phrase: { phrase: "red car", interpretation: "红车", origin: "self", tags: [] },
  note: { note_type: "test", note: "red" },
};
for (const [kind, fields] of Object.entries(docs)) {
  test(kind + " create, edit without data loss, stale guard and delete", async () => {
    const path = "memo/" + kind + "s";
    const book = kind === "notepad";
    const input = book ? {} : { voc_id: "word" };
    let row = {
        id: "content",
        ...fields,
        status: "PUBLISHED",
        updated_time: "a",
        ...(book ? { list: [], type: "NOTEPAD" } : {}),
      },
      deleted = false;
    const { calls, call, apply, tools } = mock((req) => {
      if (req.method === "GET")
        return book && req.path !== path ? { notepad: row } : { [kind + "s"]: deleted ? [] : [row] };
      if (req.method === "POST") return { [kind]: row };
      deleted = true;
      return ["note", "interpretation"].includes(kind)
        ? new Response(null, { status: 204 })
        : { [kind]: { ...row, status: "DELETED" } };
    });
    assert.equal(
      tools.list().find((x) => x.name === "apply_content_delete").annotations.destructiveHint,
      true,
    );
    if (book) {
      const args = { offset: 10, limit: 10, ids: ["content", "other"] };
      assert.equal((await call("list_notepads", args)).notepads.length, 1);
      assert.deepEqual(calls.at(-1).query.getAll("ids"), args.ids);
      assert.equal(calls.at(-1).query.get("offset"), "10");
      assert.equal((await call("get_notepad", { id: "content" })).notepad.content, fields.content);
    }
    const preview = (action, options = {}, code) =>
      call("preview_" + kind + "_change", { action, ...input, ...options }, code);
    const p = await preview("CREATE", { fields });
    assert.equal(calls.filter((x) => x.method !== "GET").length, 0);
    await call("apply_content_delete", { preview_id: p.preview_id, confirmed: true }, "INVALID_PREVIEW");
    await apply(p);
    assert.equal(calls.at(-1).path, path);
    const created = calls.at(-1).body[kind];
    if (book || kind === "interpretation") assert.equal(created.status, "UNPUBLISHED");
    else {
      assert.match(p.visibility, /可能公开/);
      assert.ok(!created.status);
    }
    if (!book) assert.equal(created.voc_id, "word");
    const patch = { id: "content", fields: { [Object.keys(fields)[0]]: "changed" } };
    const stale = await preview("UPDATE", patch);
    row = { ...row, updated_time: "b" };
    await apply(stale, "CONFLICT");
    await apply(await preview("UPDATE", patch));
    const req = calls.at(-1);
    assert.equal(req.path, path + "/content");
    assert.deepEqual(req.body, {
      id: "content",
      [kind]: {
        ...fields,
        ...patch.fields,
        ...(book || kind === "interpretation" ? { status: "PUBLISHED" } : {}),
      },
    });
    await preview("DELETE", { id: "wrong" }, "CONFLICT");
    await apply(await preview("DELETE", { id: "content" }));
    assert.equal(calls.filter((x) => x.method === "DELETE").length, 1);
    assert.equal(calls.at(-1).method, ["note", "interpretation"].includes(kind) ? "GET" : "DELETE");
  });
}
test("unverified delete and remote creation quota", async () => {
  const { apply, call, calls } = mock((req) =>
    req.method === "GET"
      ? { notes: [{ id: "n", note: "red", note_type: "x" }] }
      : req.method === "DELETE"
        ? new Response(null, { status: 204 })
        : new Response("daily quota", { status: 429 }),
  );
  await apply(
    await call("preview_note_change", { action: "DELETE", id: "n", voc_id: "w" }),
    "OUTCOME_UNKNOWN",
  );
  await apply(
    await call("preview_note_change", { action: "CREATE", voc_id: "w", fields: docs.note }),
    "DAILY_QUOTA",
  );
  assert.equal(calls.filter((x) => x.method === "POST").length, 1);
});

test("notepad reads and update previews accept flat and legacy nested entries", async () => {
  const row = {
    id: "content",
    status: "UNPUBLISHED",
    type: "NOTEPAD",
    ...docs.notepad,
    list: [
      { type: "CHAPTER", chapter: "A" },
      { type: "WORD", chapter: "A", word: "red" },
      { type: "WORD", data: { chapter: "A", word: "blue" } },
    ],
  };
  const { calls, call } = mock(() => ({ notepad: row }));
  const { notepad } = await call("get_notepad", { id: row.id });
  assert.deepEqual(notepad.list, [
    { type: "CHAPTER", data: { chapter: "A" } },
    { type: "WORD", data: { chapter: "A", word: "red" } },
    { type: "WORD", data: { chapter: "A", word: "blue" } },
  ]);
  const preview = await call("preview_notepad_change", {
    action: "UPDATE",
    id: row.id,
    fields: { content: "# A\nred\nblue\ngreen" },
  });
  assert.ok(preview.preview_id);
  assert.ok(calls.every(({ method }) => method === "GET"));

  row.list = [{ type: "WORD", word: "missing chapter" }];
  await call("get_notepad", { id: row.id }, "INVALID_RESPONSE");
});
