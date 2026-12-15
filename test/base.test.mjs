import test from "node:test";
import assert from "node:assert/strict";
import { config } from "../dist/config.js";
test("configuration is fail closed", () => {
  assert.throws(() => config({}), /MAIMEMO_TOKEN/);
  assert.equal(config({ MAIMEMO_TOKEN: "fake" }).writes, false);
  assert.throws(() => config({ MAIMEMO_TOKEN: "fake", MAIMEMO_MAX_UPLOAD_BYTES: "0" }));
});
import { Api, Limits, Product, Code } from "../dist/api.js";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawnSync } from "node:child_process";
const cfg = { token: "SECRET-fake", writes: true };
test("stdio MCP session, fail closed startup and safe diagnostics", async () => {
  const missing = spawnSync(process.execPath, ["dist/index.js"], { env: {}, encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /MAIMEMO_TOKEN/);
  const client = new Client({ name: "test", version: "1" });
  const tr = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    env: { MAIMEMO_TOKEN: cfg.token },
    stderr: "pipe",
  });
  let logs = "";
  tr.stderr.on("data", (x) => (logs += x));
  try {
    await client.connect(tr);
    assert.ok((await client.listTools()).tools);
    const result = await client.callTool({
      name: "get_today_items",
      arguments: { privateText: "SENSITIVE" },
    });
    assert.ok(result.isError);
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(logs.includes(result.structuredContent.request_id));
    assert.doesNotMatch(logs + JSON.stringify(result), /SECRET|SENSITIVE/);
  } finally {
    await client.close();
  }
});
test("three sliding windows, product separation and daily reservations", () => {
  let now = 0;
  const m = Product.Memo,
    c = Product.Cards,
    q = new Limits(() => now);
  for (let i = 0; i < 20; i++) q.take(m);
  assert.throws(() => q.take(c), { retryAfterSeconds: 10 });
  now = 10000;
  for (let i = 0; i < 20; i++) q.take(m);
  now += 10000;
  assert.throws(() => q.take(m), { retryAfterSeconds: 40 });
  for (let i = 1; i < 50; i++) {
    now = i * 60000;
    for (let j = 0; j < 40; j++) {
      if (j === 20) now += 10000;
      q.take(m);
    }
  }
  now += 60000;
  assert.throws(() => q.take(m), { code: Code.Limit });
  q.take(c);
  now = 18000000;
  q.take(m);
  for (let i = 0; i < 600; i++) q.reserve();
  assert.throws(() => q.reserve(), { code: Code.Quota });
  q.take(m);
  now += 86400000;
  q.reserve();
});
test("Bearer, fixed endpoint, no redirects or retries, envelope, timeout, quota and schema", async () => {
  const responses = [
    new Response('{"success":true,"data":{"list":[]}}'),
    new Response("{}"),
    new Response('{"success":false}'),
    new Response(null, { status: 429, headers: { "Retry-After": "14" } }),
    new Response(null, { status: 401 }),
    // A read hitting a generic daily limit is not a personal-content creation.
    new Response("daily quota", { status: 429 }),
    new DOMException("SENSITIVE", "TimeoutError"),
  ];
  const api = new Api(cfg, async (url, options) => {
    assert.equal(url.href, "https://open.maimemo.com/open/api/v1/memo/notes?voc_id=one");
    assert.equal(options.headers.get("authorization"), "Bearer " + cfg.token);
    assert.equal(options.redirect, "error");
    const x = responses.shift();
    if (x instanceof Error) throw x;
    return x;
  });
  const read = () =>
    api.read(Product.Memo, "/notes", { voc_id: "one" }, z.object({ list: z.array(z.string()) }));
  assert.deepEqual(await read(), { list: [] });
  for (const code of [Code.Bad, Code.Failed, Code.Limit, Code.Auth, Code.Limit, Code.Timeout])
    await assert.rejects(read(), { code });
  assert.equal(responses.length, 0);
});
test("600 creates share a single quota without blocking reads, notebooks or cards", async () => {
  const limits = new Limits();
  for (let i = 0; i < 600; i++) limits.reserve();
  let sent = 0;
  const api = new Api(
    cfg,
    async () => {
      sent++;
      return Response.json({});
    },
    limits,
  );
  for (const resource of ["/notes", "/phrases", "/interpretations"])
    await assert.rejects(api.write(Product.Memo, resource, {}, z.object({})), { code: Code.Quota });
  assert.equal(sent, 0);
  await api.read(Product.Memo, "/notes", {}, z.object({}));
  await api.write(Product.Memo, "/notepads", {}, z.object({}));
  await api.write(Product.Cards, "/files", {}, z.object({}));
  assert.equal(sent, 3);
});
test("correlated diagnostics do not leak upstream bodies, private words, authorization or media URLs", async () => {
  const { mock } = await import("./helpers.mjs");
  const { call } = mock(
    () => new Response("SECRET-ERROR https://example.invalid/secret-file", { status: 403 }),
  );
  const chunks = [];
  const write = process.stderr.write;
  process.stderr.write = (msg) => {
    chunks.push(msg);
    return true;
  };
  try {
    const result = await call("get_vocabulary", { spelling: "secret-word" }, "FORBIDDEN");
    assert.doesNotMatch(JSON.stringify(result) + chunks.join(""), /secret|mock-upstream/i);
    const events = chunks.map((x) => JSON.parse(x));
    assert.ok(events.some((e) => e.code === "HTTP_403"));
    assert.ok(events.every((e) => e.requestId === result.request_id));
  } finally {
    process.stderr.write = write;
  }
});
