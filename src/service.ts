import { registerMarkji, Pages } from "./markji.js";
import { registerContent } from "./content.js";
import { registerStudy, registerPlan } from "./study.js";
import { Api } from "./api.js";
import type { Config } from "./config.js";
import { Tools, Previews } from "./tools.js";

/** Keep quotas and short-lived actions across stateless HTTP requests. */
export class Service {
  private pages = new Pages();
  private actions = new Previews();
  constructor(
    readonly cfg: Config,
    private api = new Api(cfg),
  ) {}
  tools(subject?: string, canWrite = true) {
    const tools = new Tools(
      this.api,
      this.actions,
      subject ?? "local",
      canWrite && this.cfg.writes,
      subject !== undefined,
    );
    registerStudy(tools);
    registerPlan(tools);
    registerContent(tools);
    registerMarkji(tools, this.pages, this.cfg.maxBytes);
    return tools;
  }
}
