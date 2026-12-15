import { fixedRemote, fixedToken, remote } from "./remote.mjs";
import { mock } from "./helpers.mjs";
import { generateKeyPair } from "jose";
import { remoteConfig } from "../dist/http.js";
import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
test("OAuth discovery, signed identity, scopes, origins and stateless MCP", async (ctx) => {
  assert.throws(() => remoteConfig({}), /MCP_RESOURCE/);
  const { service, calls } = mock(() => ({ progress: { finished: 1, total: 5, study_time: 1000 } }));
  const { base, connect, sign, issuer, resource } = await remote(service, ctx);
  const url = base + "/mcp";
  const anon = await fetch(url);
  assert.equal(anon.status, 401);
  const metadata = anon.headers.get("www-authenticate").match(/resource_metadata="([^"]+)"/)[1];
  const doc = await (await fetch(base + new URL(metadata).pathname)).json();
  assert.equal(doc.resource, resource);
  assert.deepEqual(doc.authorization_servers, [issuer]);
  assert.equal((await fetch(url, { headers: { Origin: "https://evil.invalid" } })).status, 403);
  assert.equal(
    await new Promise((resolve) => {
      request(url, { headers: { host: "evil.invalid" } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).end();
    }),
    403,
  );
  const fake = await generateKeyPair("ES256");
  for (const [claims, status, key] of [
    [{ sub: "other" }, 403],
    [{ scope: "study.write" }, 403],
    [{ iss: "other" }, 401],
    [{ exp: 1 }, 401],
    [{ aud: "other" }, 401],
    [{}, 401, fake.privateKey],
  ]) {
    const res = await fetch(url, { headers: { Authorization: "Bearer " + (await sign(claims, key)) } });
    assert.equal(res.status, status);
  }
  const read = await connect("study.read");
  const { tools } = await read.listTools();
  assert.equal(tools.length, 19);
  assert.deepEqual(tools[0]._meta.securitySchemes, [{ type: "oauth2", scopes: ["study.read"] }]);
  for (const name of [
    "apply_study_change",
    "preview_notepad_change",
    "apply_content_delete",
    "apply_markji_change",
    "preview_markji_upload",
  ]) {
    assert.ok((await read.callTool({ name, arguments: {} })).isError);
  }
  assert.equal(calls.length, 0);
  const result = await read.callTool({ name: "get_study_progress", arguments: {} });
  assert.equal(result.structuredContent.study_time_ms, 1000);
  assert.equal(calls[0].headers.get("authorization"), "Bearer mock-upstream");
  const full = await connect();
  assert.equal((await full.listTools()).tools.length, 31);
});

test("fixed token mode is explicit and requires a separate credential", () => {
  const shared = { MCP_RESOURCE: "https://mcp.example.com/mcp", MCP_FIXED_TOKEN: fixedToken };
  assert.throws(() => remoteConfig(shared), /MCP_ISSUER/);
  assert.throws(() => remoteConfig({ ...shared, MCP_AUTH_MODE: "off" }), /MCP_AUTH_MODE/);
  const env = { ...shared, MCP_AUTH_MODE: "token" };
  for (const token of [undefined, "", "short", fixedToken + " invalid", fixedToken + "\n"]) {
    assert.throws(() => remoteConfig({ ...env, MCP_FIXED_TOKEN: token }), /MCP_FIXED_TOKEN/);
  }
  assert.throws(() => remoteConfig({ ...env, MAIMEMO_TOKEN: fixedToken }), /MAIMEMO_TOKEN/);
  assert.ok(!JSON.stringify(remoteConfig(env)).includes(fixedToken));
});

test("fixed bearer auth rejects unauthenticated calls and preserves read-only access", async (ctx) => {
  const { service, calls } = mock(() => ({ progress: { finished: 1, total: 5, study_time: 1000 } }), false);
  const { base, connect } = await fixedRemote(service, ctx);
  const url = base + "/mcp";
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    assert.equal((await fetch(base + path)).status, 404);
  }
  const headers = { Authorization: "Bearer " + fixedToken };
  assert.equal((await fetch(url, { headers })).status, 405);
  assert.equal((await fetch(url, { headers: { ...headers, Origin: "https://evil.invalid" } })).status, 403);
  for (const credential of [
    null,
    "Basic " + fixedToken,
    "Bearer mock-upstream",
    "Bearer " + fixedToken.toUpperCase(),
  ]) {
    const res = await fetch(credential ? url : url + "?access_token=" + fixedToken, {
      method: "POST",
      headers: credential ? { Authorization: credential } : {},
    });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("www-authenticate"), 'Bearer realm="maimemo"');
    assert.ok(!(await res.text()).includes(fixedToken));
  }
  const client = await connect();
  const { tools } = await client.listTools();
  assert.equal(tools.length, 19);
  assert.ok(tools.every((t) => !t._meta?.securitySchemes));
  assert.ok(
    (await client.callTool({ name: "preview_study_change", arguments: { action: "ADD", ids: ["w"] } }))
      .isError,
  );
  assert.equal(calls.length, 0);
  const result = await client.callTool({ name: "get_study_progress", arguments: {} });
  assert.equal(result.structuredContent.study_time_ms, 1000);
  assert.equal(calls[0].headers.get("authorization"), "Bearer mock-upstream");
  assert.ok(!JSON.stringify({ tools, result }).includes(fixedToken));
});
