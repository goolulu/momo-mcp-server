import { z } from "zod";
import { upstream, type Config } from "./config.js";

export enum Product {
  Memo = "memo",
  Cards = "markji",
}
export enum Code {
  Invalid = "INVALID_INPUT",
  Auth = "UPSTREAM_AUTH",
  Denied = "FORBIDDEN",
  Missing = "NOT_FOUND",
  Limit = "RATE_LIMIT",
  Timeout = "TIMEOUT",
  Bad = "INVALID_RESPONSE",
  Failed = "UPSTREAM_FAILED",
  Unknown = "OUTCOME_UNKNOWN",
  Conflict = "CONFLICT",
  Preview = "INVALID_PREVIEW",
  Quota = "DAILY_QUOTA",
}
export class Failure extends Error {
  constructor(
    public code: Code,
    message: string,
    public retryAfterSeconds?: number,
  ) {
    super(message);
  }
}
export function check(condition: unknown, message: string, code = Code.Invalid): asserts condition {
  if (!condition) throw new Failure(code, message);
}
export function uncertain(): never {
  throw new Failure(Code.Unknown, "结果未知，请先核对墨墨中的目标或记录，不要重复提交。");
}
export const id = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
export const str = z.string().trim().min(1);
export const uint = z.int().nonnegative();
export const list = (item: z.ZodString) => z.array(item).min(1).max(1000);
export const opt = z.boolean().optional();
export const item = z.looseObject({ id });
export const same = (actual: unknown, expected: unknown) =>
  check(actual === expected, "目标或版本不匹配，请刷新并重新预览", Code.Conflict);

/** Short windows are shared, long windows are per product. All timestamps use milliseconds. */
export class Limits {
  private windows = new Map<string, number[]>();
  private created = new Map<string, number>();
  constructor(private now = Date.now) {}
  take(product: Product) {
    const now = this.now();
    const limits: [string, number, number][] = [
      ["short", 10000, 20],
      ["minute", 60000, 40],
      [product, 18000000, product === Product.Memo ? 2000 : 8000],
    ];
    let wait = 0;
    const queues = limits.map(([key, ms, max]) => {
      const q = this.windows.get(key) ?? [];
      while (q.length && q[0] <= now - ms) q.shift();
      this.windows.set(key, q);
      if (q.length >= max) wait = Math.max(wait, q[0] + ms - now);
      return q;
    });
    if (wait) throw new Failure(Code.Limit, "调用过于频繁，请稍后重试", Math.ceil(wait / 1000));
    for (const q of queues) q.push(now);
  }
  // Reserve before awaiting the network so concurrent creates cannot exceed the quota.
  reserve() {
    const day = new Date(this.now() + 8 * 3600000).toISOString().slice(0, 10);
    const n = this.created.get(day) ?? 0;
    check(n < 600, quota, Code.Quota);
    this.created.set(day, n + 1);
    return () => this.created.set(day, this.created.get(day)! - 1);
  }
}
const quota = "释义、例句和助记每日合计最多创建 600 条，请停止创建";
type Params = Record<string, unknown>;
export class Api {
  constructor(
    private cfg: Config,
    private send: typeof fetch = fetch,
    readonly limits = new Limits(),
  ) {}
  read<T>(product: Product, path: string, params: Params, schema: z.ZodType<T>, post = false) {
    return this.request(product, path, post ? "POST" : "GET", params, schema, false);
  }
  async write<T>(
    product: Product,
    path: string,
    params: Params | FormData,
    schema: z.ZodType<T>,
    remove = false,
  ) {
    check(this.cfg.writes, "写入未启用", Code.Denied);
    const release =
      product === Product.Memo && ["/interpretations", "/notes", "/phrases"].includes(path)
        ? this.limits.reserve()
        : undefined;
    try {
      return await this.request(product, path, remove ? "DELETE" : "POST", params, schema, true);
    } catch (e) {
      if (e instanceof Failure && e.code !== Code.Unknown) release?.();
      throw e;
    }
  }
  private async request<T>(
    product: Product,
    path: string,
    method: string,
    params: Params | FormData,
    schema: z.ZodType<T>,
    write: boolean,
  ): Promise<T> {
    const url = new URL("https://open.maimemo.com/open/api/v1/" + product + path);
    const headers = new Headers({ Authorization: "Bearer " + this.cfg.token, Accept: "application/json" });
    let body: BodyInit | undefined;
    if (method === "GET") {
      for (const [key, val] of Object.entries(params)) {
        if (val !== undefined)
          for (const part of Array.isArray(val) ? val : [val]) url.searchParams.append(key, String(part));
      }
    } else if (method === "POST") {
      if (params instanceof FormData) body = params;
      else {
        headers.set("Content-Type", "application/json");
        body = JSON.stringify(params);
      }
    }
    this.limits.take(product);
    const signal = AbortSignal.timeout(15000);
    const started = Date.now();
    const stage = product + "." + method;
    upstream(stage, 0, "DISPATCH");
    try {
      const res = await this.send(url, { method, headers, body, signal, redirect: "error" });
      upstream(stage, Date.now() - started, "HTTP_" + res.status);
      if (res.status === 401) throw new Failure(Code.Auth, "检查墨墨开放 API 凭证");
      const raw = await res.text();
      if (
        product === Product.Memo &&
        write &&
        ["/interpretations", "/phrases", "/notes"].includes(path) &&
        /每日.{0,20}(600|上限)|daily.{0,15}(quota|limit)/i.test(raw) &&
        (!res.ok || /"success"\s*:\s*false/.test(raw))
      )
        throw new Failure(Code.Quota, quota);
      if (res.status === 429) {
        const after = res.headers.get("retry-after");
        const seconds =
          after === null
            ? NaN
            : /^\d+$/.test(after)
              ? Number(after)
              : Math.ceil((Date.parse(after) - Date.now()) / 1000);
        throw new Failure(
          Code.Limit,
          "墨墨限流，请稍后重试",
          Number.isFinite(seconds) ? Math.max(0, seconds) : undefined,
        );
      }
      if (res.status === 404) throw new Failure(Code.Missing, "未找到目标，请核对拼写或 ID");
      if (res.status === 409) throw new Failure(Code.Conflict, "数据冲突，请刷新后重试");
      if (write && (res.status >= 500 || res.status === 408)) uncertain();
      let json;
      try {
        json = raw.trim() ? JSON.parse(raw) : null;
      } catch {
        if (res.ok) {
          if (write) uncertain();
          throw new Failure(Code.Bad, "墨墨响应不是有效 JSON");
        }
      }
      if (!res.ok || json?.success === false || json?.error || json?.errors?.length) {
        const reason = path.includes("/history/")
          ? "检查记忆卡 Plus 和牌组历史查看权限"
          : path.endsWith("/advance_study")
            ? "检查是否已达到墨墨 10 级和单词是否已加入"
            : "检查账号权限、额度及参数";
        throw new Failure(
          res.status === 403 ? Code.Denied : Code.Failed,
          "墨墨拒绝或未完成请求，请" + reason,
        );
      }
      // Accept both the documented payload and the OpenAPI success/data envelope.
      const data = json?.success === true ? json.data : json;
      const result = schema.safeParse(data);
      if (!result.success) {
        if (write) uncertain();
        throw new Failure(Code.Bad, "墨墨响应格式异常，请核对接口版本");
      }
      return result.data;
    } catch (e) {
      upstream(stage, Date.now() - started, e instanceof Failure ? e.code : "TRANSPORT_FAILED");
      if (e instanceof Failure) throw e;
      if (write) uncertain();
      if (signal.aborted || (e instanceof Error && ["TimeoutError", "AbortError"].includes(e.name)))
        throw new Failure(Code.Timeout, "墨墨查询超时，请稍后重试");
      throw new Failure(e instanceof SyntaxError ? Code.Bad : Code.Failed, "请求失败，请检查网络与墨墨响应");
    }
  }
}
