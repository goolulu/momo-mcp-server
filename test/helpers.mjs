import { Api, Limits } from "../dist/api.js";
import { Service } from "../dist/service.js";
import assert from "node:assert/strict";
export function mock(handler, writes = true) {
  const cfg = { token: "mock-upstream", writes, maxBytes: 1024 };
  const calls = [];
  let now = 0;
  const api = new Api(
    cfg,
    async (url, { body, method, headers }) => {
      const req = {
        path: url.pathname.split("/api/v1/")[1],
        query: url.searchParams,
        method,
        body: typeof body === "string" ? JSON.parse(body) : body,
        headers,
      };
      calls.push(req);
      const response = await handler(req);
      if (response instanceof Response) return response;
      return Response.json(response);
    },
    new Limits(() => (now += 2000)),
  );
  const service = new Service(cfg, api);
  const tools = service.tools();
  const call = async (name, args = {}, error) => {
    const result = await tools.call(name, args);
    const data = result.structuredContent;
    if (error) assert.equal(data.code, error, JSON.stringify(data));
    else assert.ok(!result.isError, JSON.stringify(data));
    return data;
  };
  const apply = (p, error) => call(p.execute_with, { preview_id: p.preview_id, confirmed: true }, error);
  return { tools, calls, call, apply, service };
}
