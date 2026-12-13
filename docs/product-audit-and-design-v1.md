# Personal AI OS — 产品总纲、全栈审计与设计改进规范 V1

**范围：** 阶段 1 · 审计与设计规范。本文不代表修复已上线。**基线：** `93f3c91` → `cad781d`，工作分支 `feat/product-audit-and-ux-v1`。

## 1. 仓库真实基线复核

本轮通过 Git 确认目标基线，以前序审计交接中的代码位置和发现作为下文依据。未重新扫描全仓、复现漏洞、读取运行数据或运行浏览器测试。下文区分已有防护、待补边界和后续验收要求，不将设计值或风险推断算作运行时结果。

| 边界 | `cad781d` 已有防护 | 不应由此推断 |
| --- | --- | --- |
| 主机入口 | `TrustedHostMiddleware` 使用精确 Host 白名单，拒绝 `*` 通配符。 | Host 校验不是身份认证；公开部署仍需访问保护或仅所有者可用的身份代理。 |
| 浏览器写入 | `personal_ai_os_csrf` Cookie 使用 `SameSite=Strict`；写请求需携带 `X-Personal-AI-OS-CSRF`，并校验 `Origin`、拒绝 `Sec-Fetch-Site: cross-site`。 | CSRF 防护不替代对象级权限，也不允许客户端在过期后静默重放写请求。 |
| 会话和代理 | Session Cookie 的 `Secure` 判定只依据 ASGI `scheme`；容器默认 `FORWARDED_ALLOW_IPS=127.0.0.1`。 | 反向代理需要正确配置受信转发路径；客户端自行提供的协议头不能决定 Cookie 安全属性。 |
| MCP 出站网络 | `HTTPMCPTransport` 将已校验的 DNS 解析结果与实际连接 IP 绑定，防止连接时二次解析造成 DNS rebinding；拒绝私网及公私混合解析，设置 `follow_redirects=False`、`trust_env=False`。 | 此保障不是所有 Provider/Realtime 客户端的共同能力。IPv4 映射 IPv6 的审计项仍须补齐。 |
| MCP 执行授权 | 单次确认令牌绑定租户、用户、项目、连接器、工具、参数哈希及 TTL；确认和执行不可跨上下文复用。 | 许可某一次调用不是永久授权，也不是外部工作已按预期完成的证明。 |

**待补边界：** Windows 项目状态库迁移依赖硬链接；自定义端点及 MCP 解析需要统一对 IPv4 映射 IPv6 的分类；Provider 和 Realtime 需显式固定 HTTP 客户端策略并拒绝重定向响应。项目对账尚缺五态，项目、对话与成果的查询和保存未闭环。备份尚需处理输出目录嵌套、符号链接和跨平台归档路径；Web 缺少独立 lint 门禁，Windows 工具链回退不统一。冷调视觉、焦点管理、移动触控以及离线/会话过期等状态也需一并治理。详细证据、影响和验收方向见下表。

## 2. P0–P3 全栈问题清单

严重程度用于确定处理优先级，不等同于已证实可利用性：**P0** 优先关闭网络信任边界；**P1** 影响安全、可恢复性或主流程；**P2** 影响日常效率、无障碍或工程门禁；**P3** 为低风险表现与兼容性完善。

| 问题 | 代码/页面证据 | 用户与安全影响 | 严重程度 | 根因 | 解决方案 |
| --- | --- | --- | --- | --- | --- |
| Realtime 自定义目的地类别校验不完整 | [config.py](../apps/api/src/personal_ai_os/config.py) `_realtime_endpoint` | 连接可能偏离预期的公网边界；当前未做运行时验证。 | P0 | 主机文本校验没有覆盖解包后的 IP 分类。 | 拒绝 `localhost`；先解包 `ipv4_mapped`，再拒绝回环、私网、链路本地、组播、未指定、保留与其他非全局 IP 字面量。 |
| Ollama 本机例外没有与其他非公网目的地严格分离 | [config.py](../apps/api/src/personal_ai_os/config.py) `_ollama_endpoint` | 可能扩大本机专用配置的出站范围；误封会破坏本机 Ollama。 | P0 | 将本机例外与非公网地址分类混在一起。 | 先解包 IPv4 映射地址并拒绝链路本地、组播、未指定、保留地址；仅对 `localhost` 或回环地址保留本机例外，其余私网及非全局 IP 字面量拒绝。 |
| MCP 解析结果缺少映射地址的等价检查 | [transports.py](../packages/mcp/src/personal_ai_os_mcp/transports.py) `_resolve_endpoint` | 同一地址的不同表示可能被不一致地处理。 | P0 | 仅检查外层 IPv6 属性不保证与内部 IPv4 分类一致。 | 映射后同步校验 IPv4；任一结果不合法则拒绝整个候选集，保留原有 IP 绑定。 |
| 外部 HTTP 客户端未统一固定代理及重定向策略 | [routes.py](../apps/api/src/personal_ai_os/routes.py) `realtime_session`；[openai.py](../packages/providers/src/personal_ai_os_providers/openai.py)（含 `OllamaAdapter`）和 [anthropic.py](../packages/providers/src/personal_ai_os_providers/anthropic.py) `_post_json` / `_stream_payload` | 默认代理环境可能改变出站路径；重定向响应可能被当作正常载荷或流。 | P1 | `trust_env` 未关闭，重定向策略未显式固定；`is_error` 不覆盖 3xx。 | 显式禁用环境配置和跳转；在读取载荷或消费流前拒绝重定向及其余非预期 3xx。Provider 返回不可重试的 `unexpected_redirect`，Realtime 返回 502。 |
| Windows 硬链接迁移失败 | [project_state.py](../apps/api/src/personal_ai_os/project_state.py) `_copy_database_once` / `os.link` | 部分 Windows 环境报 `PermissionError: [WinError 5]`，项目状态可能无法打开。 | P1 | 把支持硬链接且权限充足视为前置条件。 | 保留 `FileExistsError` 早退；其他 `OSError` 用限时独占锁回退，锁内复查目标后原子替换，并清理己方锁和临时文件；不得覆盖已有状态库。 |
| 备份输出位于数据树内 | [backup-data.py](../scripts/backup-data.py) 输出目录初始化与遍历 | 归档可能包含既有或正在生成的备份，导致膨胀或失败。 | P1 | 未在建立输出目录前检查解析后的路径包含关系。 | 拒绝同目录或子目录，校验失败不创建输出目录。 |
| 备份穿过符号链接 | [backup-data.py](../scripts/backup-data.py) 文件遍历 | 归档可能超出授权范围，或不可移植。 | P1 | 遍历和写入未显式跳过符号链接。 | 跳过符号链接文件及目录，不归档链接目标；用隔离目录验证。 |
| ZIP 条目依赖宿主分隔符 | [backup-data.py](../scripts/backup-data.py) ZIP 写入和相对路径 | Windows 备份在不同平台恢复时可能无法按预期还原目录。 | P2 | 归档逻辑路径与宿主物理路径未分离。 | 对合法相对归档路径统一使用 `.as_posix()`。 |
| 对账缺少显式核验状态 | [project_reconciliation.py](../apps/api/src/personal_ai_os/project_reconciliation.py) 对账项和 `summary.by_label` | 已记录、已证实、过期及矛盾信息容易被当成同等可靠。 | P1 | `evidence_label` 承担证据描述与核验决策两种职责。 | 增量返回 `verification_status` 和五键统计，不改变原有标签和统计。 |
| Repository 无法按项目查询成果和时间线 | [db.py](../apps/api/src/personal_ai_os/db.py) 成果列表/时间线查询；[routes.py](../apps/api/src/personal_ai_os/routes.py) `GET /api/repository/artifacts`、`GET /api/repository/timeline` | 项目视图难以核对归属；客户端筛选不能替代租户和项目边界。 | P1 | 列表和时间线缺少服务端 `project_id` 过滤。 | 查询及 API 同步新增可选 `project_id`，先保留租户隔离，再筛选排序与限量；缺省兼容原行为。 |
| 控制中心未聚合成果，聊天回复不能直接保存成果 | [project_control_routes.py](../apps/api/src/personal_ai_os/project_control_routes.py) `GET /api/projects/{project_id}/control-center`；[ChatWorkspace](../apps/web/components/chat-workspace.tsx) 回复操作栏 | 人工拷贝易丢项目归属，恢复工作时需要来回切换。 | P2 | 成果写入、聚合读取和导航分别存在。 | 增加 `Save Outcome` 与 `outcomes_artifacts`；统一 `/repository?project=…` 和 `/chat?project=…` 的项目入口。 |
| 编辑覆盖原有元数据 | [ProjectControlCenter](../apps/web/components/project-control-center.tsx) 编辑保存 | 更新少量字段可能丢失未在表单显示的记录信息。 | P1 | 提交以表单字段替换既有对象。 | 合并 `...(editing?.value ?? {})` 和明确编辑的字段；验证既有元数据保留。 |
| 过期会话无集中重新解锁流程 | [api.ts](../apps/web/lib/api.ts) 请求层；[AccessGate](../apps/web/components/access-gate.tsx)；[ChatWorkspace](../apps/web/components/chat-workspace.tsx) 直接请求 | 写入失败后用户不知道应先重新解锁；分散请求容易遗漏 CSRF。 | P1 | `401` 各自处理，请求头构造不统一。 | 共用 `requestHeaders`；非登录 API `401` 派发 `personal-ai-os:auth-required`，保留草稿，不自动重放失败写入。 |
| 工具活动在终止后仍显示忙碌 | [ActivityPanel](../apps/web/components/activity-panel.tsx) `tool_start` / `tool_result` / 终止事件 | 用户易误判动作仍在运行，或人为重复执行。 | P1 | 开始事件与结果、流终止未收敛到同一条活动。 | 关联对应 `tool_result`；收到 `done` 或 `error` 收敛剩余忙碌状态，无结果不标为成功。 |
| 高危擦除区域与体验模式提示不清 | [SettingsGovernancePanel](../apps/web/components/settings-governance-panel.tsx) `ERASE_CORE_DATA` 区域 | 误触风险、模式提示过时，用户难以判断下一步。 | P1 | 展示层未按模式区分，文案没有与当前状态同步。 | Standard 默认折叠，Advanced 直接可见；均保留二次确认与服务端权限校验。 |
| 保存记忆后弹窗与焦点未正确收束 | [ChatWorkspace](../apps/web/components/chat-workspace.tsx) `Save what matters`、`Conversation history` | 键盘用户易失去焦点或不确定是否已保存。 | P2 | 保存成功、关闭与触发器焦点没有统一管理。 | 打开后聚焦实际输入；保存成功或 `Escape` 后关闭并归还焦点，失败时保留草稿和说明。 |
| 视觉对比和控件高度不一致 | [globals.css](../apps/web/app/globals.css)、[tailwind.config.ts](../apps/web/tailwind.config.ts)；`/projects`、`/memory`、`/settings` | 文字、状态或交互边界在部分表面难以辨认，小触控目标易误触。 | P2 | 缺少统一语义配色、组件状态组合和触控约束。 | 使用本规范色彩配对、`min-h-11`、可见焦点环；用 axe 和键盘/触控走查验收。 |
| 移动端开发浮标与活动抽屉侵占视口 | [next.config.mjs](../apps/web/next.config.mjs) `devIndicators`；[ChatWorkspace](../apps/web/components/chat-workspace.tsx) 移动活动抽屉 | `390×844` 视口下操作可能被遮挡，抽屉内容不易滚动。 | P2 | 开发浮标未关闭，抽屉无独立滚动边界。 | 配置 `devIndicators: false`；限制抽屉高度并支持内部滚动及焦点回收。 |
| 导航未反映实际项目，记忆入口和成果命名不一致 | [AppShell](../apps/web/components/app-shell.tsx) 导航；[ProjectsGrid](../apps/web/components/projects-grid.tsx) 创建项目 | 创建项目后导航滞后，Standard 下核心资源不易发现。 | P2 | 静态导航与 API 状态脱节；模式隐藏了核心资源。 | 始终显示 `Memory`、将 `Results` 改为 `Outcomes`；侧栏读取 `/api/projects`，创建后派发 `personal-ai-os:projects-changed`。 |
| 首页不能快速恢复正在进行的工作 | [HomeWorkspace](../apps/web/components/home-workspace.tsx) `/` | 用户需逐页确认项目、模型、环境状态及下一步。 | P2 | 首页主要承担入口，不呈现可继续的项目上下文。 | 增加项目恢复卡、模型/本地环境就绪状态及四步引导。 |
| 掉线后缺少跨页面反馈 | [AppShell](../apps/web/components/app-shell.tsx) 浏览器 `online` / `offline` 状态 | 用户可能误以为提交已同步、请求正在执行。 | P2 | 网络状态未向页面统一呈现。 | 离线横幅保留草稿；恢复后允许明确重试，浏览器在线信号不等同服务可用。 |
| 项目编辑和后台刷新造成界面跳动 | [ProjectControlCenter](../apps/web/components/project-control-center.tsx) 加载与编辑反馈 | 行位置丢失，连续编辑和核验不便。 | P2 | 初始加载与后台刷新共享遮盖状态，缺少保存后定位。 | 后台静默更新；编辑时聚焦表单，保存后高亮行且不依赖色彩；保留滚动位置。 |
| 记忆和成果缺少项目级检索入口 | [MemoryManager](../apps/web/components/memory-manager.tsx)、[RepositoryManager](../apps/web/components/repository-manager.tsx) | 用户难以区分并回找跨项目资产。 | P2 | 新建、URL 与筛选的项目上下文不一致。 | 加入项目选择和关键词检索，记忆默认 `general`；成果使用 `useEffect` 解析 URL，保留静态预渲染。 |
| Handoff 对人不友好，核验信息不醒目 | [ProjectHandoffPanel](../apps/web/components/project-handoff-panel.tsx)、[ProjectReconciliationPreview](../apps/web/components/project-reconciliation-preview.tsx) | 用户难以审阅未知、冲突及上次检查点。 | P2 | 原始结构化载荷和工作流位置未被翻译成可执行的交接摘要。 | 先显示项目、近况、下一步、证据状态和警告；原始 JSON 折叠，保留原始证据标签。 |
| Web 缺少独立 lint 门禁 | [package.json](../apps/web/package.json) `scripts` | 冲突标记、调试语句和静态预渲染风险缺少轻量拦截。 | P2 | 功能检查依赖构建或人工审查。 | 加入独立的轻量 lint；与 typecheck、build 分开记录，不改包版本。 |
| Windows 工具链缺少一致回退 | [setup-windows.ps1](../scripts/setup-windows.ps1)、[dev-web.ps1](../scripts/dev-web.ps1)、[playwright.config.ts](../playwright.config.ts) | 无裸 `pnpm` 或激活环境时，安装、开发或端到端验证不能直接运行。 | P2 | 脚本对 PATH 和 Python 默认解析的假设不同。 | 无 `pnpm` 时回退 `corepack pnpm`；Windows E2E 优先已存在的 `.venv`，仍尊重显式配置。 |
| 卡片同行拉伸与项目名截断 | [ProjectsGrid](../apps/web/components/projects-grid.tsx) 项目卡片；[ChatWorkspace](../apps/web/components/chat-workspace.tsx) 项目选择器及历史 | 长标题下难以区分目标项目，卡片留白不稳定。 | P3 | 布局默认拉伸，选择器可用宽度不足。 | 网格 `items-start`；显示可读项目名并允许合理换行或展开，不破坏窄屏边界。 |

自定义端点的字面量规则不能替代 DNS 解析和连接时的目的地址校验，不将这些规则单独称为「已消除 SSRF」。安全回归应使用分类输入、替身解析器和模拟 HTTP 客户端验证拒绝行为，不依赖真实外部服务。Windows 迁移、备份与恢复使用隔离测试目录；未验证的复杂并发、代理部署和真实 Provider 连通性单独记录。

## 3. 产品信息架构闭环

**模型可替换，环境归用户。** 模型仅提供推理，不是项目事实、权限或执行结果的权威来源。租户控制的持久化工作区管理项目、记忆、成果、工具审计和检查点。换模型以明确选中的会话、项目状态和获准共享的资料重新构造上下文；不能假定模型、外部服务或浏览器之前记得什么。用户有权知道这次请求向哪里发送了哪些类别的数据，并决定哪些输出值得保存或核验。

```mermaid
flowchart TD
  U["用户：会话与权限"] --> W["工作空间：总览与恢复入口"]
  W --> P["Projects：项目与范围"]
  P --> C["Chat & Activity：对话、任务与审计"]
  C --> M["Memory：用户选择的记忆与资料"]
  M --> T["Tools/MCP：按需申请、许可和确认"]
  T --> O["Outcomes：项目成果与来源"]
  C --> O
  O --> V["Verify & Lock / Checkpoints：证据与检查点"]
  V --> R["Handoff & Recovery：重启恢复与换模型"]
  R -->|审阅并明确确认后继续| C
```

图是产品导航与数据闭环，**不是自动执行管线**。记忆可以在对话前检索或之后保存；不需要工具的对话可直接保存成果。工具、记忆写入、成果保存和恢复确认都有单独的意图与权限边界。

| 环节 | 用户触点 | 数据或接口契约 |
| --- | --- | --- |
| 用户 | 解锁工作区；过期后可重新解锁。 | 服务端确定租户和用户；用户权限、会话与 CSRF 独立验证；不把账户密钥交给客户端。 |
| 工作空间 | `/` 查看近期项目、模型与环境就绪提示；选择继续或新建。 | 读取项目列表和安全的状态摘要；本地就绪不代表已验证真实 Provider 请求。 |
| Projects | `/projects` 创建、选择项目，打开 `Project control center`。 | `GET /api/projects`；控制中心按项目 ID 和租户范围读取记录、检查点与拟新增 `outcomes_artifacts`；不依赖项目显示名作键。 |
| Chat & Activity | `/chat?project=…` 继续会话；查看最近请求的外发摘要和活动。 | 会话与当前项目绑定；SSE 显示事件、工具名、状态与结果摘要，不公开模型私有推理；不误报未知执行结果。 |
| Memory | `/memory` 按项目或关键词检索；将有价值片段显式保存或转入审核。 | 记忆标记项目和来源；默认 `general` 仍可独立使用。只有获准、与当前任务匹配的记忆进入模型上下文。 |
| Tools/MCP | 从聊天活动面或设置查看权限，选择是否批准一次外部动作。 | 服务端工具白名单、授权、绑定参数的单次确认和可审计回执；拒绝/过期不执行，不运行模型生成的 shell。 |
| Outcomes | 在回复栏点 `Save Outcome`；通过 `/repository?project=…` 回看成果与时间线。 | `POST /api/repository/artifacts` 绑定当前项目；列表和时间线拟新增可选 `project_id` 过滤。成果与来源可追踪，但不是自动核验结论。 |
| Verify & Lock / Checkpoints | 将记录与证据对照；单条 `Verify & lock`；按项目 `Save checkpoint`。 | 通过项目状态接口记录来源、核验与锁定历史；检查点引用持久化版本、提示冲突和未知项，不以保存检查点代替证据验证。 |
| Handoff & Recovery | 先 `Preview recovery`，审阅后 `Confirm and resume`，再继续对话或换模型。 | 从已持久化检查点和当前状态构造恢复预览；确认不重放工具动作。历史活动和成果不因换模型重写，过期和冲突保持可见。 |

社区版为可运行交付物，继续使用 Next.js、FastAPI 和租户隔离 SQLite 的模块化单体；托管云合同并非已交付能力，账户身份、租户解析与计费未完成前不宣称云版可用。核心路径不依赖 Soccer 或其他项目插件，`General` 在插件缺席时可工作。

## 4. `#F1E9DD` 暖米白工作空间设计系统

### 4.1 色彩与对比度

将下表作为语义 CSS 变量及 Tailwind 颜色映射的唯一来源。对比度为按 WCAG 相对亮度公式计算的**保守下界**（不含透明叠加）。文本含占位符、按钮和徽标一律要求 ≥ 4.5:1；组件必要边界与焦点环要求 ≥ 3:1。不将浅装饰线当作唯一控件边界。实际渲染若有透明度、悬停、禁用或背景混合，必须按组合色复验。

| Token | 色值 | 适用位置 / 测试配对 |
| --- | --- | --- |
| `--background` | `#f1e9dd` | 全局背景；避免作为警告语义色。 |
| `--surface` | `#fbf7f0` | 一般卡片、输入区。 |
| `--surface-subtle` | `#eee6da` | 次级区块、可选行底色。 |
| `--surface-elevated` | `#fffaf3` | 对话框、抽屉、悬浮区域，同时可作主按钮前景。 |
| `--sidebar` | `#eae3d7` | 侧栏导航底色；为上述五个表面中最暗，作为正文最不利配对。 |
| `--border` | `#d8cebe` | 装饰分隔线，不承载交互。 |
| `--border-strong` | `#bfb29f` | 层级分隔线，不代替可交互控件边界。 |
| `--control-border` | `#786958` | 输入框、必要的无填色控件边界；对五个表面均 ≥ 4.0:1。 |
| `--text-primary` | `#2c2723` | 标题与正文；对五个表面均 ≥ 11.5:1。 |
| `--text-secondary` | `#5c534a` | 说明和次级标签；对五个表面均 ≥ 5.8:1。 |
| `--text-tertiary` | `#62584f` | 占位符与辅助文字；对五个表面均 ≥ 5.3:1，不额外降低透明度，不用占位符代替标签。 |
| `--accent` / `--accent-foreground` | `#7d4128` / `#fffaf3` | 主按钮和实色选中态；组合 ≥ 7.4:1。强调色在五个表面作文字或焦点外圈均 ≥ 6.0:1；实色按钮用浅色间隔再绘外圈。 |
| `--success-text` / `--success-bg` | `#23543c` / `#e7f0e5` | 成功或经核验状态；组合 ≥ 7.2:1。 |
| `--info-text` / `--info-bg` | `#403c55` / `#eee9f3` | 中性信息或已记录提示；组合 ≥ 8.5:1。 |
| `--warning-text` / `--warning-bg` | `#65451a` / `#f6ebd2` | 待确认提示；组合 ≥ 7.2:1。 |
| `--muted-text` / `--muted-bg` | `#544f47` / `#ede8df` | 过期等弱强调状态；组合 ≥ 6.5:1。 |
| `--danger-text` / `--danger-bg` | `#812e35` / `#f7e5e3` | 冲突、失败、破坏性操作；组合 ≥ 7.0:1。 |

### 4.2 排版与组件尺寸

- **排版：** 正文优先 `system-ui`，中文回退至 `Microsoft YaHei`、`PingFang SC` 和 `sans-serif`。页面标题 `28/36px`，区块标题 `20/28px`，正文 `16/24px`，辅助说明 `14/20px`。辅助信息可换行，不以字号或浅色单独区分状态。日志、哈希等可用系统等宽字体，长值允许换行或在自身区域滚动。
- **节奏：** 以 `4px` 为单位；同组控件间隔 `8–12px`，卡片内边距 `16–24px`，区域间隔 `24–32px`，窄屏边距 `16px`。项目网格顶部对齐；长名称不牺牲邻近操作可见性。
- **表面：** 常规卡片 `rounded-xl`（`12px`），抽屉与对话框 `rounded-2xl`（`16px`），小徽标可用胶囊圆角。普通卡片以边框分层；浮层可用暖调低透明度阴影，如 `0 8px 24px rgb(44 39 35 / 8%)`，不用阴影作唯一焦点提示。
- **触控与键盘：** 项目统一采用 ≥ 44px 的独立触控目标（`min-h-11`，图标按钮还需 `min-w-11`）。`focus-visible` 至少 `2px`，有必要时用 `2px` 偏移和反差明显的间隔层；焦点不得被浮层或固定导航遮挡。文字链接有非色彩提示；支持系统减少动态效果偏好。

### 4.3 五态徽标与证据兼容

只增 `verification_status` 与 `summary.by_verification_status`；统计字典始终包含全部五键（无条目写 `0`）。`evidence_label` 和 `summary.by_label` 的旧值、计数和现有无障碍文案不兼容地改变不得发生。诊断预览按下列顺序选择唯一状态，证据标签和状态徽标并排展示，不互相替代：

| 优先级与状态 | 后端映射（首条命中） | 用户解释 | 配色及图标 |
| --- | --- | --- | --- |
| 1 · `CONTRADICTED` | `evidence_label == "CONFLICT"` | 记录或证据互相矛盾；不要按此结论继续执行。 | danger（≥ 7.0:1），感叹号或冲突图标。 |
| 2 · `STALE` | 记录状态 `superseded` | 已被新版本取代或视为过期；保留历史，另指向当前记录。 | muted（≥ 6.5:1），时钟图标。 |
| 3 · `UNKNOWN` | `evidence_label` 为 `NEEDS_CONFIRMATION` 或 `INSUFFICIENT_EVIDENCE` | 信息不足或尚待确认；说明所需证据。 | warning（≥ 7.2:1），问号图标。 |
| 4 · `VERIFIED` | `storage_status == "locked"` 且 `history_integrity == "complete"`，且未命中上面条件 | 证据支持当前记录且用户已锁定；仅对该已核验范围负责。 | success（≥ 7.2:1），允许用绿色勾或锁。 |
| 5 · `REPORTED` | 其他记录，如普通 `RECORDED` 和 `WORKFLOW_POSITION` | 已记录或报告，尚未验证外部事实或执行。 | info（≥ 8.5:1），文档或信息图标。 |

未锁定的 `Recorded` 行保留精确名称，**不得出现 `svg.text-success` 绿色勾**，也不得用其他成功标示暗示已验证。`Workflow position`、`Next recorded step: verify` 不等于外部执行成功；缺少外部证据时保留 `External execution: unverified`。徽标必须有文字，装饰图标从无障碍树隐藏，不用颜色作唯一区分。

### 4.4 十三类交互状态

| 状态 | 触发与可见反馈 | ARIA、焦点及恢复要求 |
| --- | --- | --- |
| 1. 首次空态 | 工作区没有可继续的项目时，首页用「建项目 → 对话与受控工具 → 存记忆与成果 → 核验与检查点恢复」引导；主操作进入项目创建。 | 标题加简明说明，不自动跳转或打开弹窗；创建入口用 `Create project`，可用键盘触达。 |
| 2. 常规空态 | 已建项目但没有记忆或成果，或筛选无匹配。区分「暂无数据」与「没有搜索结果」，提供新增或清除筛选。 | 更新结果以 `role="status"` 简短播报，不移动搜索焦点；保留 `/memory` 的 `Add memory`、`Memory`、`Save memory`、`review`、`Accept`。 |
| 3. 加载与静默刷新 | 首次请求显示骨架或占位；已呈现的数据后台更新时保持可见，编辑保存后短暂标示对应行。 | 首载区域 `aria-busy`，骨架不进入焦点顺序；后台更新不改变焦点和滚动，编辑时定位并聚焦表单；刷新失败保留既有数据和重试入口。 |
| 4. 流式生成 | 发送后渐进显示回复与 `What left this workspace for the last request`，区分生成中、正常结束和中断。 | 保留 `Message` 和 `Send`；只礼貌播报有意义的阶段变化，不播报每个 token；结束后允许保存，断流不冒充完整回复。`Save what matters` 聚焦 `Memory note`，成功或按 `Escape` 后关闭并归还 `Save to Memory` 焦点；`Conversation history` 关闭后归还 `Open conversation history` 焦点。 |
| 5. 工具待确认 | `Use an advanced tool` 及 `Connector` 选择明确；对需确认的外部动作展示工具、范围和影响，`window.confirm` 保留 `External tool action: external.echo` 测试文案。 | 取消、过期或参数变化不得执行；确认后的执行受服务端单次令牌约束。必要时重新发起请求，不缓存通用授权。 |
| 6. 工具执行中 / 已完成 / 失败 | `tool_start` 后显示运行中；对应 `tool_result` 更新同一条记录；`done` / `error` 后不再旋转。无结果时呈现「未确认」或失败，不自动补报成功。 | 文本提供进度或结果，礼貌播报一次终态；重试外部动作必须重新确认，避免重复副作用。 |
| 7. 五态核验 | `Review recorded state` 展开命名 `Evidence review` 区域，显示历史标签、五态徽标及计数；提供 `Verify & lock` 和 `Save checkpoint`。 | 展开/关闭状态可通过键盘感知，`Close state review` 后归还焦点。`Project control center`、项目名 `region` 与 `h2`、`Record type`、`Project update`、`Add`、记录行编辑名和 `Save` 保持可访问。保存、核验、锁定及外部执行严格区分。 |
| 8. `401` 会话过期 | 非登录请求触发 `personal-ai-os:auth-required`；`AccessGate` 提示在 `this device` 重新解锁。 | 通知有文字，解锁面聚焦首个必要输入；保留安全的导航上下文与未提交草稿，解锁后重新读状态；高风险或带副作用的请求不自动重放。 |
| 9. 断网离线 | 壳层在 `offline` 显示离线横幅，禁止误报同步或写成功；`online` 后允许用户重试。 | 横幅用 `role="status"` 且不抢焦点；在线事件只是连接提示，实际送达以服务端回执为准。 |
| 10. 预算硬上限 | 服务端拦截超预算请求，客户端在 `article[role="alert"]` 保留 `Budget hard limit reached. No provider request was sent.`。 | 不自动切换 Provider 或再次发送；保留草稿，在设置保留 `Estimated token limit`、`Set hard limit` 确认及 `Budget saved` 反馈。 |
| 11. 重启恢复预览与确认 | `Preview recovery` 明示来源、持久化版本、证据状态及待确认项；`Confirm and resume` 完成后显示 `Recovery was confirmed. New work resumes from the persisted project state shown above.` | 预览不改变状态，不发送模型或工具请求；确认前展示差异，过期预览要求重取。用状态反馈报告成功，明确返回同项目会话。 |
| 12. 移动端 `390×844` 抽屉与触控 | 导航和活动抽屉不遮挡固定操作；关闭 Next 开发浮标；活动列表如用 `max-h-[75dvh] overflow-y-auto` 独立滚动并考虑安全区。 | 模态抽屉有名称、取回焦点和 `Escape` 关闭；展开控件透传状态。逐项检查 `44px` 触控、无水平溢出、焦点不被滚动容器剪掉。 |
| 13. 高危擦除二次确认 | Standard 将 `ERASE_CORE_DATA` 收入默认折叠的 `<details>`，Advanced 直接可见；明确列出范围和不可逆后果，第二次确认方可提交。 | 不默认聚焦危险按钮；取消为安全默认动作，关闭后归还焦点。客户端确认不替代服务端授权；失败保留错误信息，不报擦除成功。 |

**验收约束（尚未验证）：** 在 Advanced 模式对 `/projects`（桌面及 `390×844` 展开 `Evidence review`）、`/memory`、`/settings` 运行 `@axe-core/playwright`，目标 `violations: []`。保留 `/projects` 的 `New project name`、`New project description`、`Create project`、`Control` 等交互可访问名称；设置页保留 `Check local setup`、`Local setup guidance`、`Download safe Doctor report`，并明确无密钥启动安全而非验证了真实请求。自动化零违规只是门禁之一；桌面/触控、键盘焦点、屏幕阅读器播报、项目筛选和恢复行为还需独立验证。
