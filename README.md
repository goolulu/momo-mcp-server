# 墨墨个人 MCP Server

Node.js 24，TypeScript。一个部署只服务本人。[墨墨开放 API](https://open.maimemo.com/#/) 的背单词与记忆卡共用同一个服务。无需模型 API Key。学习内容会进入调用端对话，工具返回的个人文本只能当数据使用。

## Codex CLI 本地启动

1. 在墨墨背单词 App 的「我的 → 更多设置 → 实验功能 → 开放 API」获取凭证。开启自动同步，每日先打开 App 初始化。公测数据可能延迟，今日空列表不能证明已完成。
2. 在本项目目录执行以下命令。将令牌放进专用的本地环境文件，避免写进聊天、命令行参数、Codex 配置或源码。只给自己读取权限。

```bash
npm ci
npm run build
umask 077
cp -n .env.example .env
chmod 600 .env
```

3. 在本地编辑器填写 `.env` 中的 `MAIMEMO_TOKEN`，保持 `MAIMEMO_ENABLE_WRITES=false`。用绝对路径注册服务，Node 直接读取环境文件。每个部署独立配置。已有同名注册时先核对配置。

```bash
codex mcp add maimemo -- "$(node -p process.execPath)" "--env-file=$PWD/.env" "$PWD/dist/index.js"
codex mcp get maimemo
```

重启 Codex 会话，在 `/mcp` 中查看工具。停用用 `codex mcp remove maimemo`，关闭已启动的会话。凭证泄露时还需从墨墨撤销。独立运行可用 `node --env-file=.env dist/index.js`，进程会等待 stdio 协议消息。

## 练习与计划

- “今天背了多久，还有多少词？” 使用 `get_study_progress`，学习时长单位毫秒。
- “从今天没学完的词里按顺序考我五个，先别告诉我答案。” 使用 `get_today_items`，传 `{"is_finished":false,"limit":5}`，答错后才按词 ID 用 `get_word_materials` 取本人创建的例句或助记。缺少资料时请给 AI 补充内容标明来源。
- “北京时区明天要复习多少个词？” 使用 `query_study_records` 和带偏移的闭区间、`as_count=true`。查询具体拼写或 ID 时不能混传筛选条件。列表默认 50，最多 1000，可能截断。
- 单个拼写用 `get_vocabulary`，批查用 `lookup_vocabulary`。以上六个都是查询工具。

如需改动，先核对客户端有人工确认环节，再将服务环境的 `MAIMEMO_ENABLE_WRITES` 设为 `true` 并重启、刷新工具。模型不能单凭自己生成的布尔值证明用户同意，没有确认保障时请保持只读。

1. “预览把 red、blue 加入计划，不提前。” 调用 `preview_study_change`，参数 `{"action":"ADD","spellings":["red","blue"]}`。展示词表、去重、目标和影响。加词同时提前传 `advance:true`，独立提前用 `ADVANCE`，后者需要墨墨 10 级。
2. 用户说“取消”就停止，不调用执行工具。明确同意后才使用预览返回的 `execute_with` 工具，参数仅含原 `preview_id` 和 `confirmed:true`。预览单次有效，五分钟过期，重启即失效。只报告成功数量。
3. 遇到 `OUTCOME_UNKNOWN` 先查记录或到 App 核对，不能重复提交。关闭写开关并重启可停用变更工具，无法撤销已提交的改动。

## 验证

`npm test` 先编译，再使用合成数据运行测试，无需真实凭证。实际账号验收与自动化结果分开记录。运行日志走 stderr，只记录内部请求号、工具、阶段、耗时和结果类别。

## 云词本与本人资料

用 `list_notepads` 按 ID 列表或 offset、limit 浏览，用 `get_notepad` 按 ID 获取原文及章节。可以说“把这篇文章导入未发布的词本，先展示预览”，调用 `preview_notepad_change`。

```json
{"action":"CREATE","fields":{"title":"阅读笔记","content":"# 第一章\nred\nblue","brief":"","tags":[]}}
```

文本模式支持保留 `//` 前缀。只改标题传 `{"action":"UPDATE","id":"词本ID","fields":{"title":"新标题"}}`（示例中的 ID 替换为实际值）。先确认后调用 `apply_content_change`。删除使用 DELETE 动作和目标 ID，经单独确认使用 `apply_content_delete`。如果回复“不要删除”，停止在预览阶段。预览后目标变化需重新读取，服务不能消除墨墨端的并发写入风险。

单词下的资料用 `preview_interpretation_change`、`preview_note_change`、`preview_phrase_change`。均需 voc_id，修改和删除另传内容 id。新建释义需 interpretation 和 tags，云词本及释义默认 UNPUBLISHED，可显式 PUBLISHED。助记需 note_type 和 note，例句需 phrase、interpretation、tags、origin。助记和例句可能公开。创建三类资料合计每日 600 条。删除后无响应体时服务会回查，不确定则先到 App 核对。

## 墨墨记忆卡

先列出分组和自建牌组，再按 ID 查询章节，必要时传 with_cards 获取卡片。没有牌组需在 App 建立。编辑历史仅支持自建牌组且需要 Plus 及查看权限。翻页使用上一次返回的 next_page_token，变更筛选条件时从第一页开始。无法通过此服务删除卡片、删除章节或恢复历史。

示例请求：“选一个今天忘记的单词，按自建牌组 English 的 today 章节预览一张挖空卡。” 查询后把真实 ID 及 GV3 正文传给 `preview_markji_card_change`，如 `{"deck":"d","chapter":"a","action":"CREATE","content":"A [F#1#red] car."}`。服务发送数字版本 3。普通问答、挖空、选择与媒体示例见[官方制卡指南](https://open.maimemo.com/#/)。编辑需提供完整正文。移动需同牌组、指定源章节和目标章节。章节排序需完整顺序，版本变化请重新预览。

上传用 `preview_markji_upload`，传 filename、mime、base64 和可选 deck_id。只用明确授权、可放进对话的文件，不能给服务器路径或 URL。上限默认 1 MiB，可配置为 1 到 16777216 字节，客户端也有限制。确认目标、可见性和摘要后执行 `apply_markji_change`。媒体引用用真实文件 ID，另行预览确认建卡。临时链接不可分享，查询有效期 expires 单位秒，默认 30 天。multipart 按接口文字说明实现，模拟测试核对字段和字节，尚无真人账号上传验收。

## 固定 Token 远程接入

适用于 Codex CLI 等支持自定义 Bearer 请求头的客户端。每个 HTTP 进程只启用一种认证方式，省略 `MCP_AUTH_MODE` 时沿用 OAuth。需要 ChatGPT OAuth 授权的部署按[下一节](#chatgpt-远程入口)配置。stdio 不受此设置影响。

1. 按[本地启动](#codex-cli-本地启动)的前两步安装、构建并准备服务端 `.env`。在本机用 `openssl rand -hex 32` 生成独立的随机令牌，安全保存到服务端的 `MCP_FIXED_TOKEN` 和客户端的密钥管理器。服务端配置如下，两个空值分别填入对应凭证。此模式无需 `MCP_ISSUER`、`MCP_JWKS_URI` 或 `MCP_SUBJECT`。

```dotenv
MAIMEMO_TOKEN=
MAIMEMO_ENABLE_WRITES=false
MCP_AUTH_MODE=token
MCP_FIXED_TOKEN=
MCP_RESOURCE=https://mcp.example.com/mcp
PORT=3000
```

2. 将域名替换为自己的 HTTPS 域名。执行 `node --env-file=.env dist/index.js http`，用同机反向代理将 `/mcp` 转发到 `127.0.0.1:3000`，保留 Host、Authorization 和 Origin，关闭凭证和请求正文日志。可复用下节的 Caddy 示例。若客户端发送 Origin，请在 `MCP_ORIGINS` 中列出允许的 HTTPS 来源，用逗号分隔。
3. 客户端每次请求都要带 `Authorization: Bearer <固定令牌>`，禁止将令牌放进 URL。以 Codex CLI 为例，将固定令牌原值注入启动 Codex 的环境变量 `MAIMEMO_MCP_TOKEN`，然后注册并重启客户端。客户端无需接触墨墨凭证。

```bash
codex mcp add maimemo-remote --url https://mcp.example.com/mcp --bearer-token-env-var MAIMEMO_MCP_TOKEN
```

4. 在 `/mcp` 检查默认的 19 个只读工具。缺失或错误的令牌返回 401。固定令牌至少需要 32 个 [Bearer 字符](https://www.rfc-editor.org/rfc/rfc6750.html#section-2.1)（不计末尾填充符），不能与 `MAIMEMO_TOKEN` 相同。所有持有者共享同一个身份，开启 `MAIMEMO_ENABLE_WRITES=true` 后均可访问全部 31 个工具，写入仍需预览和确认。
5. 令牌不会自动过期。轮换时替换服务端 `MCP_FIXED_TOKEN` 并重启服务，确认旧值返回 401，再更新客户端环境变量并重启客户端。执行 `codex mcp remove maimemo-remote` 只会移除本机注册。要立即停止访问，可关停服务。

## ChatGPT 远程入口

使用本人控制的域名、受信任 TLS 证书和外部身份服务。官方说明见 [OAuth](https://developers.openai.com/apps-sdk/build/auth/) 和 [添加自定义 MCP](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt/)。本服务只充当资源服务器，不收集登录密码，也不提供身份服务。要求账号允许添加自定义 MCP。

1. 在身份服务配置 OAuth 授权码 + PKCE S256，预注册 ChatGPT 客户端，按管理页实际显示的回调地址精确放行。允许 resource 指向完整的 HTTPS /mcp 地址。身份服务应提供授权服务器发现文档及 JWKS，签发 RS256 或 ES256 签名的短期 JWT access token，包含 exp、iss、sub、aud 和空格分隔的 scope。只授权本人，读取需 study.read，写入再加 study.write。不要将墨墨凭证作为 OAuth 凭证。
2. 用独立的环境文件配置 `.env.example` 中的公共项和 OAuth 项，保持 `MCP_AUTH_MODE=oauth`。MCP_RESOURCE 必须匹配 aud（如 https://mcp.example.com/mcp），MCP_ISSUER 精确匹配 iss，保留尾部斜杠差异。MCP_JWKS_URI 指向身份服务公钥，MCP_SUBJECT 是本人的固定 sub，MCP_ORIGINS 用逗号分隔允许的 HTTPS 来源。保持默认只读。运行 `node --env-file=.env dist/index.js http`，只监听 127.0.0.1，默认端口 3000。预览、限流和游标要求同一进程。
3. 在同机配置反向代理，保留 Host、Authorization 和 Origin，禁止记录请求正文和令牌。以下 Caddy 示例需换成实际域名。不要将本项目目录作为静态目录提供。

```caddyfile
mcp.example.com {
    @mcp path /mcp /.well-known/oauth-protected-resource /.well-known/oauth-protected-resource/mcp
    reverse_proxy @mcp 127.0.0.1:3000
}
```

4. 访问 `/.well-known/oauth-protected-resource/mcp` 核对 resource 和 authorization_servers。匿名 `curl -i https://mcp.example.com/mcp` 应返回 401 和 WWW-Authenticate。授权后的 /mcp 使用 Streamable HTTP POST，GET 不提供独立事件流。
5. 在 ChatGPT 插件管理页添加自定义 MCP，填写完整 /mcp URL，选择 OAuth 和预注册客户端，完成本人授权并核对工具。服务只读时 19 项，开启写入且有两种权限时共 31 项。权限改变后重新授权、刷新工具，必要时重新连接。先只读尝试今日进度、词本及自建牌组查询。
6. 停用时断开 ChatGPT 连接并在身份服务撤销客户端授权。已有自包含 JWT 在到期前可能仍然有效，需要立即停用时关停服务或代理。验证新授权被拒绝、到期令牌返回 401。撤销授权不会撤回墨墨侧已完成的变更。

详细测试范围和两项实际账号验收见[验收记录](docs/verification.md)。
