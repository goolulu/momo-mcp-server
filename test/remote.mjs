import { SignJWT, generateKeyPair, exportJWK, createRemoteJWKSet, customFetch } from "jose";
import { httpApp, remoteConfig } from "../dist/http.js";
import { createServer } from "node:http";
import { once } from "node:events";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";

async function listener(context) {
  const host = createServer();
  host.listen(0, "127.0.0.1");
  await once(host, "listening");
  context.after(() => {
    host.close();
    host.closeAllConnections();
  });
  const base = "http://127.0.0.1:" + host.address().port;
  const resource = base.replace("http:", "https:") + "/mcp";
  async function connect(token) {
    const client = new Client({ name: "local-test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
        requestInit: { headers: { Authorization: "Bearer " + token } },
      }),
    );
    context.after(() => client.close());
    return client;
  }
  return { host, base, resource, connect };
}

export const fixedToken = "test-only-credential-for-fixed-token-mode";
export async function fixedRemote(service, context) {
  const { host, base, resource, connect } = await listener(context);
  const cfg = remoteConfig({
    MCP_RESOURCE: resource,
    MCP_AUTH_MODE: "token",
    MCP_FIXED_TOKEN: fixedToken,
  });
  host.on("request", httpApp(service, cfg));
  return { base, connect: () => connect(fixedToken) };
}

export async function remote(service, context) {
  const { host, base, resource, connect: connectWithToken } = await listener(context);
  const issuer = "https://issuer.test/";
  const cfg = remoteConfig({
    MCP_RESOURCE: resource,
    MCP_ISSUER: issuer,
    MCP_JWKS_URI: issuer + "jwks",
    MCP_SUBJECT: "owner",
  });
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const pub = await exportJWK(publicKey);
  const jwks = createRemoteJWKSet(cfg.keys, {
    [customFetch]: async (url) => {
      if (String(url) !== cfg.keys.href) throw new Error("untrusted issuer");
      return Response.json({ keys: [pub] });
    },
  });
  const app = httpApp(service, cfg, jwks);
  host.on("request", app);
  async function sign(overrides = {}, key = privateKey) {
    return new SignJWT({
      scope: "study.read study.write",
      aud: resource,
      sub: "owner",
      iss: issuer,
      exp: Math.floor(Date.now() / 1000) + 120,
      ...overrides,
    })
      .setProtectedHeader({ alg: "ES256" })
      .sign(key);
  }
  const connect = async (scope) => connectWithToken(await sign(scope ? { scope } : {}));
  return { base, issuer, resource, connect, sign };
}
