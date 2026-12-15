# 墨墨 MCP 验收记录

2026-12-15，Node.js 24.12.0，npm 11.6.2，Codex CLI 0.177.4。对应 OpenSpec 变更 `add-maimemo-mcp-server`。

## 本地验证

| 项目 | 结果 | 证据和边界 |
| --- | --- | --- |
| 安装及编译 | 通过 | 运行 `npm ci`、`npm run build`，无须真实凭证 |
| 自动化 | 24/24 通过 | `npm test` 使用合成词条、文件和本地签名密钥，不请求真实墨墨账号 |
| 双端协议 | 通过 | `test/parity.test.mjs` 启动 stdio 子进程与 OAuth、固定 Token 两种回环 HTTP 服务，比较工具、结构化结果、参数和调用次数。只读 19 个工具、零写入，完整 31 个工具、21 次模拟写入 |
| 上游操作 | 42/42 模拟覆盖 | [墨墨文档](https://open.maimemo.com/api_bundle.yaml) 的方法、路径和顶层参数快照见 `test/openapi-routes.json`，背单词 24 项，记忆卡 18 项。核对了本地 multipart 编码和文件字节，真实上传格式仍待验证 |
| 远程访问控制 | 本地通过 | 模拟 JWKS，使用实际签名令牌验证 issuer、audience、有效期、本人身份、读写 scope、Host、Origin 和匿名 challenge。未接外部身份提供方，未测试公网 TLS 或 ChatGPT 回调 |
| 固定 Token | 本地通过 | 用合成凭证启动 HTTP 入口，临时 CODEX_HOME 注册 `--bearer-token-env-var`，Codex app-server 报告 `bearerToken` 并发现 19 个只读工具。更换令牌重启后旧值返回 401，服务日志未出现测试凭证。SDK 测试覆盖错误凭证、禁用 OAuth 发现、只读限制及模拟上游凭证隔离。未通过公网代理或真实账号测试 |
| Codex 客户端 | 模拟上游通过 | 使用临时 CODEX_HOME 注册只读测试服务，经本机 Codex app-server 发现 19 个工具。进度、今日词表、个人资料、词本列表、牌组列表和单卡查询均返回 content 与 structuredContent。已移除临时注册，未修改常用配置 |
| 规格 | 通过 | `openspec validate add-maimemo-mcp-server --strict`。36/38 项完成 |

## 尚待真人账号验收

### 7.2 Codex CLI

缺少配置好的墨墨凭证和可对照的 App 同步数据。按 [README](../README.md) 以只读方式注册正常入口。开启自动同步、当日打开 App 后，在同一时间窗口核对进度与时长、最多五个未完成词、任选一个词的本人资料、词本列表、自建牌组和一张已有卡片。记录时间、数量、单位、字段是否齐全和脱敏错误类别。若没有相应学习内容，标为无样本。不要写入或复制个人词表、令牌、正文和外链。

### 7.3 ChatGPT

缺少已配置的 HTTPS 入口、OAuth 身份提供方及本人客户端授权。按 [远程入口说明](../README.md#chatgpt-远程入口) 配置后，通过本人账号完成授权并复现 7.2 的只读查询，核对未授权工具不可用。记录实际发现数量、每项结果及断开连接、撤销授权后的验证情况。区分新授权失败和已发令牌到期后的拒绝。未执行真人写入或对外部署。
