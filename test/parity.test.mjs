import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixedRemote, remote } from "./remote.mjs";
import { fixture, materials } from "./fixture.mjs";
import routes from "./openapi-routes.json" with { type: "json" };

async function session(client, write) {
  const specs = (await client.listTools()).tools.map(({ name, description, inputSchema, annotations }) => ({
    name,
    description,
    inputSchema,
    annotations,
  }));
  assert.equal(specs.length, write ? 31 : 19);
  const outputs = [],
    used = new Set();
  async function call(name, args = {}, error) {
    used.add(name);
    const result = await client.callTool({ name, arguments: args });
    const data = result.structuredContent;
    if (error) assert.equal(data.code, error);
    else assert.ok(!result.isError, name + JSON.stringify(data));
    const { request_id, preview_id, ...stable } = data;
    outputs.push([name, stable]);
    if (preview_id) await call(data.execute_with, { preview_id, confirmed: true });
    return data;
  }
  await call("get_study_progress");
  await call("get_today_items", { is_finished: false, limit: 5 });
  await call("get_today_items", { limit: 1001 }, "INVALID_INPUT");
  await call("query_study_records", { as_count: true });
  await call("get_vocabulary", { spelling: "red" });
  await call("lookup_vocabulary", { ids: ["w"] });
  await call("get_word_materials", { voc_id: "w", kinds: ["notes", "phrases", "interpretations"] });
  await call("list_notepads", { ids: ["r"] });
  await call("get_notepad", { id: "r" });
  const d = { deck: "d" };
  await call("list_markji_folders");
  await call("list_markji_decks", { folder_id: "g" });
  await call("get_markji_deck", d);
  await call("get_markji_history_summary", d);
  await call("list_markji_versions", d);
  await call("list_markji_records", { ...d, revision: 1 });
  await call("get_markji_record", { ...d, snapshot: "v" });
  await call("list_markji_chapters", d);
  await call("get_markji_chapter", { ...d, chapter: "a" });
  await call("get_markji_card", { ...d, card: "c" });
  await call("query_markji_files", { ids: ["f"] });
  if (write) {
    for (const action of ["ADD", "ADVANCE"]) await call("preview_study_change", { action, ids: ["w"] });
    for (const [kind, fields] of Object.entries(materials)) {
      const name = "preview_" + kind + "_change";
      const scope = kind === "notepad" ? {} : { voc_id: "w" };
      await call(name, { ...scope, action: "CREATE", fields });
      await call(name, {
        ...scope,
        action: "UPDATE",
        id: "r",
        fields: { [Object.keys(fields)[0]]: "edited" },
      });
      await call(name, { ...scope, action: "DELETE", id: "r" });
    }
    for (const args of [
      { action: "CREATE", name: "new" },
      { action: "RENAME", chapter: "a", name: "new" },
      { action: "SORT", chapter_ids: ["b", "a"] },
    ])
      await call("preview_markji_chapter_change", { ...d, ...args });
    for (const args of [
      { action: "CREATE", chapter: "a", content: "red" },
      { action: "UPDATE", card: "c", content: "new" },
      { action: "MOVE", chapter: "a", card_ids: ["c"], to_chapter_id: "b" },
    ])
      await call("preview_markji_card_change", { ...d, ...args });
    await call("preview_markji_upload", {
      filename: "a.png",
      mime: "image/png",
      base64: "QUJD",
      deck_id: "d",
    });
  }
  assert.deepEqual(used, new Set(specs.map((x) => x.name)));
  return { specs, outputs };
}
for (const write of [false, true])
  test("stdio and HTTP contract parity " + (write ? "42/42" : "read-only"), async (ctx) => {
    const dir = mkdtempSync(join(tmpdir(), "momo-mcp-"));
    const trace = join(dir, "calls.jsonl");
    const local = new Client({ name: "test", version: "1" });
    const tr = new StdioClientTransport({
      command: process.execPath,
      args: ["test/fixture.mjs", write ? "write" : "read", trace],
      stderr: "ignore",
    });
    ctx.after(async () => {
      await local.close();
      rmSync(dir, { recursive: true, force: true });
    });
    await local.connect(tr);
    const actual = await session(local, write);
    const captured = readFileSync(trace, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    for (const start of [remote, fixedRemote]) {
      const seen = [];
      const { service } = fixture(write, (x) => seen.push(JSON.parse(JSON.stringify(x))));
      const { connect } = await start(service, ctx);
      assert.deepEqual(await session(await connect(), write), actual);
      assert.deepEqual(seen, captured);
    }
    const visited = new Set(captured.map((r) => r.route));
    if (write) assert.deepEqual(visited, new Set(Object.keys(routes)));
    else assert.equal(visited.size, 21);
    const writes = captured.filter(
      (r) =>
        !r.route.startsWith("GET ") &&
        !/\/(query|get_today_items|query_study_records|get_study_progress)$/.test(r.route),
    );
    assert.equal(writes.length, write ? 21 : 0);
  });
