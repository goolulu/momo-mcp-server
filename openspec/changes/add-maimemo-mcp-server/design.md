# Design

## Context

仓库只有 OpenSpec 配置。本机可用 Node.js 24，已安装的 Codex CLI 的 `mcp add --help` 同时支持命令和 URL。[墨墨文档](https://open.maimemo.com/#/) 加载的 [OpenAPI v1 定义](https://open.maimemo.com/api_bundle.yaml) 将背单词置于 `/api/v1/memo`，将记忆卡单列为 Markji。覆盖背单词 24 项和 `/api/v1/markji` 下 18 项，共 42 个方法与路径组合（21 读、21 写）。本设计依据公开定义，尚无实账号响应样本。使用场景见 [proposal.md](proposal.md)。

## Goals / Non-Goals

**Goals**

- 同一组工具、相同的字段含义，可通过本地进程或远程 MCP 使用。能在没有真实凭证时用模拟服务完整验证。
- 一次请求只取练习所需的数据。将墨墨授权、远程调用者身份和用户对某次改动的意图分开处理。

**Non-Goals**

- 服务不运行另一个语言模型、不保存练习历史、不计算记忆曲线。客户端根据返回的词组织练习，无需为服务另配模型密钥。
- 首版每个部署仅绑定一个墨墨账号，不提供账号注册、公共插件分发或多副本状态同步。

## Decisions

### 1. 共用工具注册表，按启动方式选择传输

计划使用 Node.js 24、TypeScript、[官方 MCP SDK 和 Zod](https://developers.openai.com/apps-sdk/build/mcp-server/)。由参数模式生成工具描述并验证请求，避免手写两套 JSON-RPC 接口。传输层只处理会话和身份，工具层处理过滤、预览与结果，墨墨适配器集中处理 HTTP、超时、频控和响应校验。有限状态使用枚举，数据类型记录字段来源、时区和单位。

- **本地**　默认 stdio。按 [Codex MCP 配置](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) 启动已构建的入口，通过本地环境或密钥管理器注入 `MAIMEMO_TOKEN`。标准输出只放协议消息，日志写标准错误。无需开放端口。
- **远程**　显式启用 Streamable HTTP，单实例绑定回环地址，由反向代理提供固定的 HTTPS `/mcp`，校验 Host 和存在的 Origin。按 [ChatGPT 接入说明](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt/) 在允许自定义 MCP 的账号中添加。网页端无法读取本地 CLI 配置。选择 HTTPS 便于独立部署，具备 [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) 的环境也可另行评估私有接入，首版验收不依赖隧道。

### 2. 远程只允许本人访问

默认使用 OAuth，按 [OpenAI 鉴权指南](https://developers.openai.com/apps-sdk/build/auth/) 复用支持 OAuth 2.1 授权码、PKCE 和资源标识的外部身份服务，采用预注册客户端，提供受保护资源元数据及 401 challenge。配置固定 issuer、MCP resource URL、允许的 subject 和可信签名密钥来源。每次调用验证签名、有效期、issuer、audience、subject 和权限。读取要求 `study.read`，所有写操作的预览和执行再要求 `study.write`。工具元数据描述所需权限。身份配置不全时禁止远程启动。禁止用 URL 中的秘密参数替代授权。

对于能设置 Authorization 请求头的个人客户端，可显式配置 `MCP_AUTH_MODE=token`。启动时选择一种认证方式。固定令牌模式下使用独立的 `MCP_FIXED_TOKEN`，每次请求比较等长的 SHA-256 摘要，所有持有者共享同一主体，写权限由服务端写开关控制。此模式不加载 JWKS、不提供 OAuth 发现文档或工具权限声明。替换令牌并重启后旧值失效。

本地和远程各自在运行环境中保管墨墨令牌，仅发给固定生产地址 `https://open.maimemo.com/open/api/v1` 下的 `/memo` 与 `/markji` 固定路由，使用 Bearer 认证且不跟随跨域重定向。客户端令牌绝不透传给墨墨。禁止工具指定 URL、认证头或切换账户。日志仅记录内部请求号、工具、阶段、耗时、计数和错误类别，过滤异常对象中的请求配置与正文。

### 3. 按练习步骤设计工具

第 3、4 节的路径相对于生产地址下的 `/memo`。查询的只读属性由业务效果决定，部分墨墨查询使用 POST。

| 工具 | 上游请求 | 结果与约束 |
| --- | --- | --- |
| `get_study_progress` | POST `/study/get_study_progress` | 读取 `progress.finished/total/study_time`，时长显式命名为 `study_time_ms` |
| `get_today_items` | POST `/study/get_today_items` | 返回 `today_items`，保留顺序、新学、完成状态及可选首次反馈 |
| `query_study_records` | POST `/study/query_study_records` | 按下次学习时间或指定词查询，区分 `records` 与 `count` |
| `get_vocabulary` | GET `/vocabulary` | 传 `spelling`，返回单个 `voc` 对象，与批查数组分开校验 |
| `lookup_vocabulary` | POST `/vocabulary/query` | `spellings`、`ids` 二选一，单元素批查仍走此接口。按返回的 `voc` 匹配，显式给出未命中项 |
| `get_word_materials` | GET `/interpretations`、`/phrases`、`/notes` | 只按一个 `voc_id` 和指定类型读取本人创建的资料，逐类区分成功、为空和失败 |
| `list_notepads` | GET `/notepads` | 支持 `limit`、`offset`、`ids`，保留 `notepads` 摘要的类型、ID 和状态 |
| `get_notepad` | GET `/notepads/{id}` | 返回 `notepad` 详情，包括原文和解析列表 |
| `preview_study_change` | POST `/vocabulary/query` | 只解析词与生成预览，不改计划 |
| `apply_study_change` | POST `/study/add_words` 或 `/study/advance_study` | 仅执行有效预览中的单一动作 |

按学习顺序取词时可传 `is_new`、`is_finished`。记录范围使用含边界的北京时间，查询标签先支持请求定义中的 `STICKING`。列表默认 50，最大 1000，达到限制标记可能截断。按 `voc_ids` 或 `spellings` 定位学习数据时，上游会忽略其他条件，故拒绝混传范围、筛选、显式限制和计数模式。只计数时不把空数组解释为零。工具返回结构化结果和简短文字，个人文本仅作数据处理。

例如用户要求抽查五个未完成词，先调用 `get_today_items(is_finished=false, limit=5)`，只返回题目所需的词和状态。答错后再按词 ID 取例句或助记。这样避免为整批单词预取三类资料。若资料为空，客户端可另行生成并标注来源。回答对错不会触发墨墨写操作。

### 4. 个人内容的 12 项写入

下表每行三个方法。每类对象各有一个预览工具，动作取 `CREATE`、`UPDATE`、`DELETE`。确认后由 `apply_content_change` 提交创建或修改，由单独标为破坏性的 `apply_content_delete` 执行删除。通过预览类型和动作确定唯一请求，客户端不能指定路径或任意请求体。

| 预览工具 | 新增 | 更新 | 删除 | 请求对象和业务字段 |
| --- | --- | --- | --- | --- |
| `preview_interpretation_change` | POST `/interpretations` | POST `/interpretations/{id}` | DELETE `/interpretations/{id}` | `interpretation` 包含 `interpretation, tags, status` |
| `preview_note_change` | POST `/notes` | POST `/notes/{id}` | DELETE `/notes/{id}` | `note` 包含 `note_type, note` |
| `preview_phrase_change` | POST `/phrases` | POST `/phrases/{id}` | DELETE `/phrases/{id}` | `phrase` 包含 `phrase, interpretation, tags, origin` |
| `preview_notepad_change` | POST `/notepads` | POST `/notepads/{id}` | DELETE `/notepads/{id}` | `notepad` 包含 `status, content, title, brief, tags` |

- 释义、例句、助记新增时在嵌套对象中另带 `voc_id`。更新和删除通过词 ID 查询本人资料，匹配内容 ID，云词本直接查详情。更新时只合并用户明确指定的字段，形成完整的业务对象，路径和请求体顶层共用同一个 `id`。删除只传路径 ID。禁止把单词 ID 当成内容 ID。
- 云词本原文保留换行、章节起始符 `#` 和文本模式的 `//` 前缀，详情将原文与 `list` 中的 `CHAPTER`、`WORD` 分开。只改标题不重建正文。词本和释义新建时默认 `UNPUBLISHED`，修改保留原状态，显式支持 `PUBLISHED`。删除必须用删除动作。助记和例句写入没有可选私密字段，提示内容可能公开，不承诺私有。
- 预览展示对象标识、现有内容摘要、改动差异、可见性和删除影响。更新与删除执行前重读并比较已预览的内容和版本时间，变化或无法核对则停止。上游没有条件更新字段，最后一次读取到实际写入之间仍可能有并发变更。
- 创建和更新按资源单数键解析返回的对象与 ID。例句、云词本删除按文档读取返回对象并检查目标。释义、助记删除未定义响应体，成功状态且无明确业务错误时回查本人列表，确认目标消失或状态为 `DELETED` 后报告成功。无法确认统一返回 `OUTCOME_UNKNOWN`，不重发。
- 覆盖验收以 HTTP 方法与路径为准。3 个学习查询、2 个词汇查询、3 个个人资料查询和 2 个词本查询共 10 项，由 8 个查询工具提供。加词和提前复习加上表中 12 项共 14 项写入。背单词模块所有权限开启时共 16 个 MCP 工具（8 个查询、5 个预览、3 个执行）。预览可复用查询，不能计作新的上游操作。

### 5. 共用写入保护和学习计划规则

`MAIMEMO_ENABLE_WRITES` 默认关闭，所有预览与执行工具均不注册。启用后，学习计划预览接受 `ADD` 或 `ADVANCE`、拼写或 ID 列表，只有加词允许传 `advance`，默认 false。按 ID 去重并返回拼写、ID、数量、去重情况及影响。未命中或歧义时不发放可执行预览，用户可修正后重试。独立提前复习需墨墨 10 级，加词时一并提前不受此等级限制。

所有计划、内容、记忆卡和文件变更共用以下确认流程。服务在内存保存 5 分钟的随机预览 ID，绑定当前本地进程或远程主体、操作和解析后的完整参数。客户端展示预览并征求确认，执行工具只接收预览 ID 和显式 `confirmed=true`，拒绝附加参数。服务校验权限、归属和执行工具是否匹配后，在发送写请求前原子消费预览，重启后失效。客户端负责实际的人机确认，布尔值和工具注解不能证明人已同意。无法保证确认交互的环境应保持只读。

加词使用 `words: [{id}], advance`，提前复习使用 `voc_ids`。只按 `added_count` 或 `advanced_count` 报告，数量不足不推断具体失败词。请求发出后遇到超时或无法确认结果时返回 `OUTCOME_UNKNOWN`，提示查记录核对，禁止自动重放。相比直接提交拼写，此方案可降低改错词与重复提交风险。

### 6. 墨墨记忆卡 Markji

本节路径相对于生产地址下的 `/markji`。用独立适配器处理章、卡、文件的标识和版本，复用现有的本人授权、`study.read`、`study.write` 及写入预览。远程服务的权限不能替代墨墨权益。11 个查询工具逐一映射查询操作。7 个写操作按对象分成 3 个预览工具，确认后统一由 `apply_markji_change` 执行。两个模块合计 19 个只读查询工具，开启全部权限为 31 个工具。

| 工具或预览动作 | 上游请求 | 主要契约 |
| --- | --- | --- |
| `list_markji_folders` | GET `/decks/folders` | 返回分组列表 |
| `list_markji_decks` | GET `/decks` | 按 `folder_id`、`offset`、`limit` 查询自建牌组，保留总数 |
| `get_markji_deck` | GET `/decks/{deck}` | 按需传 `with_root`，保留版本与可见性 |
| `get_markji_history_summary` | GET `/decks/{deck}/history/summary` | 统计和筛选项 |
| `list_markji_versions` | GET `/decks/{deck}/history/versions` | 可按版本关键词、操作和对象类型筛选 |
| `list_markji_records` | GET `/decks/{deck}/history/versions/{revision}/records` | 指定版本，支持操作和对象类型筛选 |
| `get_markji_record` | GET `/decks/{deck}/history/records/{snapshot}` | 返回允许展示的前后快照，保留空值 |
| `list_markji_chapters` | GET `/decks/{deck}/chapters` | 章节集版本、有序章节及可选卡片 |
| `get_markji_chapter` | GET `/decks/{deck}/chapters/{chapter}` | 两个章节查询均支持 `updated_time` 和 `with_cards` |
| `get_markji_card` | GET `/decks/{deck}/cards/{card}` | 读取内容、语法版本、修订号及文件引用 |
| `query_markji_files` | POST `/files/query` | 按 `ids` 查文件，`expires` 单位秒，默认 30 天，返回外链与过期时间 |
| `preview_markji_chapter_change` / CREATE | POST `/decks/{deck}/chapters` | 名称和可选零基位置，缺省追加 |
| 同上 / RENAME | POST `/decks/{deck}/chapters/{chapter}` | 新名称和预览时的章节版本 |
| 同上 / SORT | POST `/decks/{deck}/chapters/sort` | 完整 `chapter_ids` 顺序和章节集 `revision` |
| `preview_markji_card_change` / CREATE | POST `/decks/{deck}/chapters/{chapter}/cards` | 目标章节、卡片正文和可选位置 |
| 同上 / UPDATE | POST `/decks/{deck_id}/cards/{card_id}` | 请求体同时带 `deck_id`、`card_id` 和 `card` |
| 同上 / MOVE | POST `/decks/{deck}/chapters/{chapter}/cards/move` | 源章节、`card_ids`、`to_chapter_id` 及可选零基位置 |
| `preview_markji_upload` / UPLOAD | POST `/files` | multipart 文件字段 `file` 和可选 `deck_id` |

- **从生词到卡片**　先取单词和可用例句，客户端生成 GV3 草稿，用户选择已有自建牌组和目标章节。预览展示目标、可见性、正文和媒体引用。确认后单独创建卡片，返回卡片 ID，不改背单词计划。后续移动、改写或上传需独立确认。无自建牌组时提示先在 App 建立。
- **历史**　四个历史查询需要记忆卡 Plus 和牌组历史查看权限。版本与记录分页默认 20、范围 1 至 100，原样转交 `next_page_token` 作为下次 `page_token`，切换牌组、版本或筛选时从首页开始。历史中的 DELETE、RESTORE 仅表示过去发生的操作。
- **写入一致性**　从同一组已验证的 ID 填充路径和请求体。排序校验章节集合一致且无重复；移动校验卡片归属、源章节及同牌组目标。执行前重读受影响对象并比对版本，冲突要求重新预览。仅在文档支持时提交 revision。卡片更新没有条件写入字段，重读后仍有并发窗口。
- **卡片内容**　新建和更新都提交 `card.content` 与数值 `card.grammar_version=3`，保留换行、转义和真实媒体 ID。按官方 GV3 指南准备普通问答、挖空、选择和媒体引用样例。避免静默改写旧版语法或提交虚构引用。
- **上传**　上游定义的请求类型与文字说明不一致，按明确的 multipart 说明构造请求，模拟验证分隔符和字段，获准联调后再确认实际响应。双端工具接收文件名、媒体类型和受大小限制的 Base64 文件内容，禁止读取任意本机路径或抓取 URL。预览前校验编码和配置上限，内存暂存解码字节，预览只回显文件信息、字节数、摘要及目标。执行使用同一份字节，消费或过期即释放。文件外链按敏感数据处理，不写日志。客户端传输限制可能影响大文件，超限需明确报错。

## Risks / Trade-offs

- **公测数据不稳定** → 提示开启自动同步并当日打开 App。今日数据附初始化提示，未提供可靠初始化标志时不自行推断状态。校验缺失字段，区分空列表、上游失败和无权限。
- **频率限制** → 每个进程对两个产品合计按 10 秒 20 次、60 秒 40 次限制，5 小时窗口分别限制背单词 2000 次、记忆卡 8000 次。跨进程共享账号仍可能触发限流，保留上游 429 及可用的重试时间，不忙等。每次外呼设置超时。
- **内容创建另有限额** → 释义、例句、助记每日合计最多创建 600 条。单进程记录已知创建数，不能将本地余量视为账号剩余额度。命中上游限额时提示停止创建，不自动改为其他写操作。
- **文档与实测响应可能不同** → 以公开成功模型建立样例。上线前用脱敏只读样本核对外层包装和错误格式，无法解析时显式报错，禁止兜底为空或成功。
- **远程运行增加信任边界** → 使用本人控制的主机和身份服务。仅记录必要诊断信息。验收分开记录本地、模拟远程和真实 ChatGPT 的结果。

## Migration Plan

1. 无既有数据迁移。先以模拟数据验证两个入口，再在 Codex CLI 只读模式核对当日进度与取词。
2. 配置远程域名、TLS、身份服务及本人授权，验证匿名和其他主体被拒绝后再从 ChatGPT 连接，复现同一练习并只读查询自建牌组。账号策略阻止接入时记录阻塞原因。
3. 写操作先跑模拟用例，仅在本人明确指定测试词或测试对象并同意对应影响时做真实验证。回退可关闭写开关并重启、断开客户端或撤销凭证。停服无法撤回已经提交到墨墨的计划或内容改动。
