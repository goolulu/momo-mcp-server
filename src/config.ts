import { AsyncLocalStorage } from "node:async_hooks";

/** Select exactly one credential type for the HTTP listener. */
export enum HttpAuthMode {
  OAuth = "oauth",
  Token = "token",
}

/** Process-local settings. Never serialize this object to a log or a tool response. */
export interface Config {
  token: string;
  writes: boolean;
  maxBytes: number;
}
export function config(env = process.env): Config {
  const token = env.MAIMEMO_TOKEN?.trim();
  if (!token || /\s/.test(token)) throw Error("请在服务环境配置 MAIMEMO_TOKEN");
  const maxBytes = Number(env.MAIMEMO_MAX_UPLOAD_BYTES ?? 1048576);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 16777216)
    throw Error("MAIMEMO_MAX_UPLOAD_BYTES 应为 1 至 16777216");
  return { token, writes: env.MAIMEMO_ENABLE_WRITES === "true", maxBytes };
}
/** Only internal identifiers and counters are permitted, never input or exception text. */
export function log(stage: string, requestId: string, tool: string, ms: number, code: string) {
  process.stderr.write(JSON.stringify({ stage, requestId, tool, ms, code }) + "\n");
}

// Correlate each upstream exchange with the tool call, including partial failures.
export const trace = new AsyncLocalStorage<{ requestId: string; tool: string }>();
export function upstream(stage: string, ms: number, code: string) {
  const context = trace.getStore();
  if (context) log(stage, context.requestId, context.tool, ms, code);
}
