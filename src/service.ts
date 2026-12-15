import { registerMarkji, Pages } from "./markji.js";
import { registerContent } from "./content.js";
import { registerStudy, registerPlan } from "./study.js";
import { Api } from "./api.js";
import { type Config, HttpAuthMode } from "./config.js";
import { Tools, Previews } from "./tools.js";

/** Verified identity and permissions for one HTTP request. Never carry the credential into tools. */
interface Caller {
  mode: HttpAuthMode;
  subject: string;
  canWrite: boolean;
}

/** Keep quotas and short-lived actions across stateless HTTP requests. */
export class Service {
  private pages = new Pages();
  private actions = new Previews();
  constructor(
    readonly cfg: Config,
    private api = new Api(cfg),
  ) {}
  tools(caller?: Caller) {
    const tools = new Tools(
      this.api,
      this.actions,
      caller?.subject ?? "local",
      this.cfg.writes && (!caller || caller.canWrite),
      caller?.mode === HttpAuthMode.OAuth,
    );
    registerStudy(tools);
    registerPlan(tools);
    registerContent(tools);
    registerMarkji(tools, this.pages, this.cfg.maxBytes);
    return tools;
  }
}
