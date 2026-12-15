import express from "express";
import { randomUUID } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { log } from "./config.js";
import type { Service } from "./service.js";

function secureUrl(value: string | undefined, key: string) {
  const u = value && URL.canParse(value) ? new URL(value) : undefined;
  if (!u || u.protocol !== "https:" || u.username || u.password || u.hash || u.search)
    throw Error("缺少或无效的 HTTPS 配置 " + key);
  return u;
}
export function remoteConfig(env = process.env) {
  const resource = secureUrl(env.MCP_RESOURCE, "MCP_RESOURCE");
  if (resource.pathname !== "/mcp" || resource.href !== env.MCP_RESOURCE)
    throw Error("MCP_RESOURCE 必须是规范的 HTTPS /mcp 地址");
  secureUrl(env.MCP_ISSUER, "MCP_ISSUER");
  const keys = secureUrl(env.MCP_JWKS_URI, "MCP_JWKS_URI");
  const subject = env.MCP_SUBJECT?.trim();
  if (!subject) throw Error("缺少 MCP_SUBJECT");
  const origins = (env.MCP_ORIGINS || "https://chatgpt.com")
    .split(",")
    .map((s) => secureUrl(s.trim(), "MCP_ORIGINS").origin);
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("PORT 无效");
  return { resource, keys, issuer: env.MCP_ISSUER!, subject, origins, port };
}
export function httpApp(
  service: Service,
  cfg: ReturnType<typeof remoteConfig>,
  resolveKey: JWTVerifyGetKey = createRemoteJWKSet(cfg.keys),
) {
  const app = express();
  app.disable("x-powered-by");
  const metadata = "/.well-known/oauth-protected-resource/mcp";
  const challenge = 'Bearer resource_metadata="' + cfg.resource.origin + metadata + '"';
  const scopes = service.cfg.writes ? ["study.read", "study.write"] : ["study.read"];
  app.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (
      req.headers.host !== cfg.resource.host ||
      (req.headers.origin !== undefined && !cfg.origins.includes(req.headers.origin))
    ) {
      res.sendStatus(403);
      return;
    }
    next();
  });
  app.get([metadata, "/.well-known/oauth-protected-resource"], (_, res) => {
    res.json({
      resource: cfg.resource.href,
      authorization_servers: [cfg.issuer],
      scopes_supported: scopes,
      bearer_methods_supported: ["header"],
    });
  });
  app.all("/mcp", async (req, res) => {
    const requestId = randomUUID();
    let canWrite = false;
    try {
      const token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? "")?.[1];
      if (!token) throw Error();
      // Trust only keys configured by the owner. Never use a token-supplied key URL.
      const { payload } = await jwtVerify(token, resolveKey, {
        issuer: cfg.issuer,
        audience: cfg.resource.href,
        algorithms: ["RS256", "ES256"],
        requiredClaims: ["exp", "sub"],
      });
      const granted = typeof payload.scope === "string" ? payload.scope.split(" ") : [];
      if (payload.sub !== cfg.subject || !granted.includes("study.read")) {
        log("auth", requestId, "http", 0, "DENIED");
        res
          .set("WWW-Authenticate", challenge + ', error="insufficient_scope", scope="study.read"')
          .sendStatus(403);
        return;
      }
      canWrite = granted.includes("study.write");
    } catch {
      log("auth", requestId, "http", 0, "UNAUTHENTICATED");
      res.set("WWW-Authenticate", challenge + ', scope="' + scopes.join(" ") + '"').sendStatus(401);
      return;
    }
    if (req.method !== "POST") {
      res.set("Allow", "POST").sendStatus(405);
      return;
    }
    // No remote session can inherit the permissions of an earlier request.
    const server = service.tools(cfg.subject, canWrite).server();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: Math.ceil((service.cfg.maxBytes * 4) / 3) + 65536,
    });
    res.on("close", () => void server.close());
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      log("transport", requestId, "http", 0, "HTTP_FAILED");
      if (!res.headersSent) res.sendStatus(500);
      else res.end();
    }
  });
  return app;
}
