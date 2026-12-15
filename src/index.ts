import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { config } from "./config.js";
import { Service } from "./service.js";
import { httpApp, remoteConfig } from "./http.js";

function startup() {
  try {
    const mode = process.argv[2] ?? "stdio";
    if (!["stdio", "http"].includes(mode)) throw Error("启动参数仅支持 stdio 或 http");
    return { service: new Service(config()), remote: mode === "http" ? remoteConfig() : undefined };
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
const { service, remote } = startup();
if (remote) {
  httpApp(service, remote).listen(remote.port, "127.0.0.1", () =>
    console.error(
      "MCP HTTP listening on loopback",
      remote.port,
      "auth",
      remote.mode,
      "writes",
      service.cfg.writes,
    ),
  );
} else await service.tools().server().connect(new StdioServerTransport());
