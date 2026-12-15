import express from "express";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { HttpAuthMode, log } from "./config.js";
import type { Service } from "./service.js";

function secureUrl(value: string | undefined, key: string) {
  const u = value && URL.canParse(value) ? new URL(value) : undefined;
  if (!u || u.protocol !== "https:" || u.username || u.password || u.hash || u.search)
    throw Error("缺少或无效的 HTTPS 配置 " + key);
  return u;
}

// Compare fixed-size digests even when the supplied credential has a different length.
function tokenDigest(token: string) {
  return createHash("sha256").update(token).digest();
}

export function remoteConfig(env = process.env) {
  const resource = secureUrl(env.MCP_RESOURCE, "MCP_RESOURCE");
  if (resource.pathname !== "/mcp" || resource.href !== env.MCP_RESOURCE)
    throw Error("MCP_RESOURCE 必须是规范的 HTTPS /mcp 地址");
  const origins = (env.MCP_ORIGINS || "https://chatgpt.com")
    .split(",")
    .map((s) => secureUrl(s.trim(), "MCP_ORIGINS").origin);
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("PORT 无效");
  const mode = env.MCP_AUTH_MODE ?? HttpAuthMode.OAuth;
  if (mode === HttpAuthMode.Token) {
    const token = env.MCP_FIXED_TOKEN;
    if (!token || !/^[A-Za-z0-9._~+\/-]{32,}=*$/.test(token))
      throw Error("MCP_FIXED_TOKEN 需使用至少 32 个有效的 Bearer 字符，建议使用 openssl rand -hex 32");
    if (token === env.MAIMEMO_TOKEN?.trim()) throw Error("MCP_FIXED_TOKEN 不能复用 MAIMEMO_TOKEN");
    return { resource, origins, port, mode, digest: tokenDigest(token), subject: "fixed-token" } as const;
  }
  if (mode !== HttpAuthMode.OAuth) throw Error("MCP_AUTH_MODE 仅支持 oauth 或 token");
  secureUrl(env.MCP_ISSUER, "MCP_ISSUER");
  const keys = secureUrl(env.MCP_JWKS_URI, "MCP_JWKS_URI");
  const subject = env.MCP_SUBJECT?.trim();
  if (!subject) throw Error("缺少 MCP_SUBJECT");
  return { resource, origins, port, mode, keys, issuer: env.MCP_ISSUER!, subject } as const;
}

type RemoteConfig = ReturnType<typeof remoteConfig>;
enum Access {
  Denied,
  Read,
  Write,
}

// Select once at startup. A failed authentication must never fall back to the other mode.
function createVerifier(cfg: RemoteConfig, resolveKey?: JWTVerifyGetKey) {
  if (cfg.mode === HttpAuthMode.Token) {
    return (token: string) => {
      if (!timingSafeEqual(tokenDigest(token), cfg.digest)) throw Error("Invalid bearer token");
      // The single owner can only use writes enabled by the service-wide switch.
      return Access.Write;
    };
  }
  // Trust only keys configured by the owner. Never use a token-supplied key URL.
  const keys = resolveKey ?? createRemoteJWKSet(cfg.keys);
  return async (token: string) => {
    const { payload } = await jwtVerify(token, keys, {
      issuer: cfg.issuer,
      audience: cfg.resource.href,
      algorithms: ["RS256", "ES256"],
      requiredClaims: ["exp", "sub"],
    });
    const granted = typeof payload.scope === "string" ? payload.scope.split(" ") : [];
    if (payload.sub !== cfg.subject || !granted.includes("study.read")) return Access.Denied;
    return granted.includes("study.write") ? Access.Write : Access.Read;
  };
}

export function httpApp(service: Service, cfg: RemoteConfig, resolveKey?: JWTVerifyGetKey) {
  const app = express();
  app.disable("x-powered-by");
  const verify = createVerifier(cfg, resolveKey);
  const metadata = "/.well-known/oauth-protected-resource/mcp";
  const scopes = service.cfg.writes ? ["study.read", "study.write"] : ["study.read"];
  const challenge =
    cfg.mode === HttpAuthMode.OAuth
      ? 'Bearer resource_metadata="' + cfg.resource.origin + metadata + '"'
      : 'Bearer realm="maimemo"';
  const unauthorized =
    cfg.mode === HttpAuthMode.OAuth ? challenge + ', scope="' + scopes.join(" ") + '"' : challenge;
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
  if (cfg.mode === HttpAuthMode.OAuth) {
    app.get([metadata, "/.well-known/oauth-protected-resource"], (_, res) => {
      res.json({
        resource: cfg.resource.href,
        authorization_servers: [cfg.issuer],
        scopes_supported: scopes,
        bearer_methods_supported: ["header"],
      });
    });
  }
  app.all("/mcp", async (req, res) => {
    const requestId = randomUUID();
    let access: Access;
    try {
      const token = /^Bearer +([^\s]+)$/i.exec(req.headers.authorization ?? "")?.[1];
      if (!token) throw Error();
      access = await verify(token);
    } catch {
      log("auth", requestId, "http", 0, "UNAUTHENTICATED");
      res.set("WWW-Authenticate", unauthorized).sendStatus(401);
      return;
    }
    if (access === Access.Denied) {
      log("auth", requestId, "http", 0, "DENIED");
      res
        .set("WWW-Authenticate", challenge + ', error="insufficient_scope", scope="study.read"')
        .sendStatus(403);
      return;
    }
    if (req.method !== "POST") {
      res.set("Allow", "POST").sendStatus(405);
      return;
    }
    // No remote session can inherit the permissions of an earlier request.
    const server = service
      .tools({ mode: cfg.mode, subject: cfg.subject, canWrite: access === Access.Write })
      .server();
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
