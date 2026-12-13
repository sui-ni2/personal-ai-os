# 多 Bot 移植蓝图 · Personal AI OS Studio

**Phase 1/3 · 待确认。** Phase 2 只落地伙伴配置与授权管理；Phase 3 才接入真实协作及消息流。延续 `/studio` v6 设计，不替换主工作区 `/chat`，不引入新服务。本文中的接口和迁移版本均为提案，尚未实施。

## 0. 调研基线与取舍

参考基线：OpenMausBot `96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0`（浅克隆）。[上游许可说明](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/LICENSING.md)区分 Apache-2.0 核心、`enterprise/` 和第三方授权。本次只读核心逻辑，不运行参考项目，不分析 `enterprise/`、VM/沙盒与外部聊天软件接入，不移植品牌、吉祥物、皮肤或第三方资产。后续按语义自行实现；若实际复制源码，需先核验相关版权、许可证与 NOTICE 义务。

| 切面 | 上游源码已核实 | Studio 的取舍 |
| --- | --- | --- |
| 身份、职责、引擎 | [`wire.ts:263–304`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/packages/phone-protocol/src/wire.ts#L263-L304) 将 `title`、`description`、`soul` 和外观分开；[`BotProfileAvatarCard.tsx:96–166`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/src/components/BotProfileAvatarCard.tsx#L96-L166) 编辑造型及色彩；[`system-prompt.ts:86–108`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/server/system-prompt.ts#L86-L108) 把角色和 SOUL 注入提示；[`thread-model.ts:14–42`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/server/thread-model.ts#L14-L42) 区分 Bot 默认模型、线程选择与引擎可用性。 | 职务是显示文字，不是权限。职责、输出标准、停止红线在 Studio 独立建模；不把上游自然语言 SOUL 当作权限检查。模型绑定只接受服务端支持的通道。 |
| 授权、共享工具、触发 | 上游 [`approval-mode.ts:1–48`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/packages/phone-protocol/src/approval-mode.ts#L1-L48) 实际为 `ask/edits/auto/full/custom`，由引擎能力约束；[`mcp-bot-rules.ts:6–30,170+`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/server/mcp-bot-rules.ts#L6-L30) 区分共享/自有配置；[`wire.ts:389–392`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/packages/phone-protocol/src/wire.ts#L389-L392) 有 Bot MCP 子集及 `toolScope`；[`store.ts:186–205`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/server/store.ts#L186-L205) 解析 `@` 与群默认响应策略；[`routine-due.ts:57–80`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/server/routine-due.ts#L57-L80) 单独计算调度到期。 | `Ask / Never / Always` 是本仓工具授权策略，**不映射**为引擎免审；`@`、主控派发、Routine 收口为可验证触发配置。 |
| 多 Bot 协作 | [`chief-of-staff.ts:35–75`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/server/chief-of-staff.ts#L35-L75) 给幕僚长可达的成员名册与简介，通过 `coordinate_bots` 发自包含简报，结果返回后恢复并汇总；[`runtime-coordinator.ts:305–346`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/server/runtime-coordinator.ts#L305-L346) 把派发入队；[`runtime.ts:798–828`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/server/runtime/runtime.ts#L798-L828) 停止任务树并中断在途执行。上游 [`handoff-limits.ts`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/server/runtime/handoff-limits.ts) 的 300/5 是无人值守总执行/连续失败默认值之一，不是交互群聊轮数。 | 借鉴「名册 → 派发 → 可见结果 → 汇总」和取消；固定顺序流水线、单级交接、交互硬上限 6/12 轮由 Studio 自行定义，不照搬上游树状运行时。 |
| 对话、子线程、审批 | [`chat-bubble.ts:52–145`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/src/components/chat-bubble.ts#L52-L145) 在简洁模式按可见消息分组；房间 [`RoomFeedRow.tsx:149–198`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/src/components/room-feed/RoomFeedRow.tsx#L149-L198) 展示首条、参与者头像和回复数，点击打开独立面板；[`ThreadChip.tsx:33–70`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/src/components/ThreadChip.tsx#L33-L70) 提供交接入口和状态；[`PendingApproval.tsx:277–363`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/src/components/PendingApproval.tsx#L277-L363) 提供拒绝、当次批准和可选停止，需按请求与线程提交决策。 | 借鉴 Slack 式摘要和进度提示；Studio 使用**同会话内联折叠**，不是把上游独立房间线程或远程接管卡搬过来。审批显示为可追溯的当次决定。 |

补充证据：上游 [`config.ts:1176–1190`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/server/config.ts#L1176-L1190) 按 Bot 子集过滤可用共享 MCP，未配置子集可见符合条件的连接器，显式空列表则不挂载；Studio 改为**默认零授权**。上游群聊另有 [`room-speaker.ts:5–69`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/src/lib/room-speaker.ts#L5-L69) 按发言者和会话边界聚合头像/标题，不等同于私聊气泡合并；[`HandoffStatusChip.tsx:6–44`](https://github.com/milind-soni/OpenMausBot/blob/96bbe8b7ef3e75af1f950ec29bbf21b55b3338e0/src/components/HandoffStatusChip.tsx#L6-L44) 将交接状态变成短文本提示，并不暴露运行详情。

### 本仓现状与复用边界

- **前端**：Next.js App Router 16.4.5、React 19.3.1、TypeScript 5.9（strict）、Tailwind 3.4、`lucide-react`；保留 Next 静态导出和 vinext 预览边界，不引入 UI 库。全局 Code 风格的单双主题层级由 [`globals.css`](../apps/web/app/globals.css#L5-L158) 和 [`tailwind.config.ts`](../apps/web/tailwind.config.ts) 定义；Studio 局部层由 [`studio.css`](../apps/web/app/studio/studio.css#L1-L111) 管理。
- **设置**：[`settings/page.tsx`](../apps/web/app/settings/page.tsx) 是轻路由，挂载 [`SettingsPanel`](../apps/web/components/settings-panel.tsx#L49-L83) 和治理子面板；React 表单走 `apiJson`，默认模型用 `/api/settings`，连接器用 `/api/mcp/connectors`；[`mcp_service.py`](../apps/api/src/personal_ai_os/mcp_service.py#L24-L62) 与核心 SQLite 管理连接器。社区版的「账户级共享」指当前本地运行时作用域，不暗示云账户、多用户共享或新身份系统。
- **两个消息流**：[`studio/page.tsx`](../apps/web/app/studio/page.tsx) 目前挂 [`StudioShowcase`](../apps/web/components/studio/studio-showcase.tsx#L23-L45)，对话/分伙伴草稿在组件状态，`studio-types.ts` 产出样板回复，`MessageStream` 用定时播放进度、消息行和请示卡，`PillComposer` 有 `@` 选择及输入法保护；均非真实调用。主 `/chat` 的 [`ChatWorkspace`](../apps/web/components/chat-workspace.tsx#L350-L401) 已消费 `/api/chat/stream` SSE，复用其传输习惯与 `RichMessage`，不迁移它的数据或执行逻辑。
- **持久化**：现有 [`studio_v2_db.py`](../apps/api/src/personal_ai_os/studio_v2_db.py#L17-L104) 的独立 v1 SQLite 已包含 Bots、DM/群及成员、消息；另有分域记忆、成品、转发确认、审批和审计。现有 [`/api/v2/studio`](../apps/api/src/personal_ai_os/studio_v2_routes.py#L48-L79) 和 [`studio-v2-api.ts`](../apps/web/lib/studio-v2-api.ts#L188-L215) 是落地点，服务端从运行时解析 `tenant_id + owner_actor_id`，所有新增关系也按此校验。样板数据不自动导入；不把样板的关键字命中、假流式或假审批用作真实授权。

## 1. 数据结构与 API

统一使用现有 `snake_case` JSON；Pydantic 严格请求、TypeScript 同名公共类型；SQLite 使用受约束的标量列与经验证的 JSON 数组。请求不接受所有者字段。Phase 2 **只增量升级到 Migration v2**，Phase 3 才做 **Migration v3**；旧 ID、DM/群关系、消息、审批、记忆和成品都保留。

### 1.1 伙伴（Phase 2 · `v2_bots`）

| 字段 / JSON 类型 | SQLite 兼容值与约束 |
| --- | --- |
| 既有 `id`, `name`, `role_title`, `signature`, `style_key`, `private_prompt`, `engine_id`, `model_label`, `avatar_kind/preset/asset_id`, 时间戳 | 全部保留；角色名称不赋权，`model_label` 仅显示；头像沿用同所有者位图上传。`private_prompt` 只给该 Bot 的运行上下文及所有者编辑视图；不进入名册、消息、SSE 或审计。 |
| `avatar_shape: 'circle' \| 'squircle'`；`avatar_tone: 'inherit' \| 'neutral' \| 'accent' \| 'info' \| 'success' \| 'muted'` | `TEXT NOT NULL DEFAULT 'squircle'/'inherit'`；`inherit` 按旧预设/品牌显示；群叠层用圆头像，不接收任意色值或 CSS。 |
| `duties: string[]`，`output_standards: string[]` | JSON `[]`；每组最多 12 条，每条 240 字，去空去重；只作为派发与输出约束，不授权。 |
| `stop_rules: StopRule[]` | JSON `[]`，最多 12 条；`StopRule = { id, label, match_key }`。服务端枚举：`external_write / private_scope_transfer / destructive_change / uncertain_authority / needs_user_input`。自由描述只用于解释；能自动匹配的是服务端动作类别/作用域，语义不确定则停下问，不能假称有可靠的自由文本拦截。 |
| `execution_policy: 'ask' \| 'never' \| 'always'` | `TEXT NOT NULL DEFAULT 'ask'`。这是工具调用策略，不阻止普通文字回复；`never` 为拒绝，不显示可绕过的批准按钮。 |
| `binding: { provider_id, model_id, channel_id, reasoning_default } \| null`；`capabilities: { deep_think, web, canvas, connectors }`；`pinned_in_nav: boolean` | 内部可空绑定列或等价 JSON；`NULL`＝旧 Bot 未显式绑定，保留其显示，不猜测路由、不静默换模型。`reasoning_default` 为 `quick/deep`，按 provider 能力验证；capabilities 未配置默认关闭，钉选默认 `false`。`channel_id` 是已配置的服务端通道 ID，不接受 URL、凭据、外部桥接脚本。模型列表用现有 provider catalogue；未就绪只标注，不发送真实请求。 |
| `trigger_modes: ('mention' \| 'coordinator_dispatch' \| 'routine')[]`；`is_coordinator: boolean` | JSON `['mention','coordinator_dispatch']`，`is_coordinator=false`；旧群不自动转为主控模式；`mention` 对应 UI `@`。已有的单伙伴 DM 不受群触发开关影响。一个群配置只选一位符合条件的主控；只给本群成员派发。 |
| `routine_spec: { enabled, timezone, schedule, conversation_id, brief } \| null` | JSON 可空，默认 `null`；`schedule` v1 只支持受限的当地每日时刻或每周时刻（IANA 时区、星期、`HH:mm`），不接受脚本或任意命令。保存草案不启用，Phase 2 无调度；启用需同时满足 `routine` 触发、有效同所有者目标及 Phase 3 开关。 |

沿用 `GET/POST /bots` 和 `PATCH /bots/{id}`（均相对 `/api/v2/studio`）；可选新字段缺省保留旧值，显式 `null` 只清除可空绑定/计划，不改变其它字段。写权限沿用现有访问保护；用 `updated_at` 版本前置条件避免旧表单覆盖，冲突返回 409 并提供重新加载。侧栏顺序是 Studio 所有者 UI 偏好，不作为工具授权；钉选与导航的 2–5 项限制一并校验。

### 1.2 账户级共享工具与 Bot 授权（Phase 2）

**共享读模型** `SharedToolRef = { source: 'builtin' | 'mcp', connector_id: string | null, tool_name: string, enabled: boolean, allowed: boolean, risk: 'low' | 'medium' | 'high', effect: 'read' | 'local_write' | 'external_write' }`。主键是来源 + 连接器 + 工具名；内置工具从服务端注册表投影，MCP 从现有连接器、`allowed_tools` 和显式发现结果投影，不创建第二份连接器、端点、命令或密钥存储。风险/副作用由服务端可信工具注册信息判定；未分类第三方工具不自动获准。返回 UI 的仅是安全元数据；Bot 或模型不能编辑共享连接器。

**授权关系表** `v2_bot_tool_policies(tenant_id, owner_actor_id, bot_id, source, connector_id, tool_name, enabled, policy_override, updated_by_actor_id, updated_at)`。约束：所有者 + Bot + 工具复合唯一；内置用不可空空串作 DB 键，API 映射为 `null`；`policy_override` 可空，枚举同 Bot 默认值；未授权即拒绝。MCP 跨库不做外键，保存/执行时按同租户连接器真源校验并再查 `enabled/allowed_tools`，仍需这一 Bot 的同所有者授权；撤销后对在途审批也生效。建议 `GET /shared-tools`（只读投影）、`GET/PUT /bots/{id}/tool-policies`（所有者整表原子保存、审计差异）。

**执行优先级（Phase 3 才启用）**：

1. 拒绝绝对禁止动作（模型任意 Shell、越权/跨租户、未授权上下文或连接器、禁用或不在双层白名单）及 Bot/工具层明确的 `never`。同意不能越过拒绝。
2. 符合项目许可的动作若触发红线、会外部写入、会跨隐私边界或风险不确定，服务端强制 `ask`；未明确获准的外部写工具首版一律禁用，不会因用户选 `Always` 解禁。缺少必要输入时发问题卡，不把补充输入伪装成工具许可。
3. 其余用 `policy_override ?? execution_policy`，但工具覆盖不突破 Bot `ask`；只有双方不要求询问、工具明确低风险且只读，`always` 才可自动通过。Routine 首版只允许经白名单审核的低风险本地读取和生成文本，不自动写外部系统。允许的调用走现有内部工具 / MCP 权限检查和审计，不能将模型字符串交给 Shell。

### 1.3 消息、线程与运行（Phase 3 · Migration v3）

`v2_messages` 保留 `author_kind/author_bot_id`、文本、附件、公开步骤、成品、审批和转发引用。新增字段：

| 字段 | 约束 / 旧行 |
| --- | --- |
| `run_id?: string`、`turn_index?: number` | 旧行 `NULL`；生成消息关联同所有者、同会话运行以及已分配的 1-based 轮次。 |
| `parent_message_id?: string`、`thread_root_id?: string` | 旧行 `NULL`；跟帖以主流中的已提交消息为根，父级与根均须同会话/租户/所有者；不允许循环、跨会话链接或更换根。在首版仅渲染单级折叠，仍保留父关联以方便回溯。 |
| `thread_kind: 'main' \| 'bot_thread' \| 'handoff'`；`visibility: 'primary' \| 'thread_collapsed'` | 默认 `main/primary`；后台协作和接力的公开结果归入子线程。折叠只是显示策略，不是访问控制；待审批提示不得只埋在线程内。 |
| `group_key?: string`；`status_cue?: 'planning' \| 'thinking' \| 'handoff' \| 'awaiting_approval' \| 'stopped'`；`triggered_by?: 'user' \| 'mention' \| 'coordinator' \| 'pipeline' \| 'routine'` | 旧行均 `NULL`；`group_key` 为可选展示提示，不是分组的权威；瞬时状态主要走 SSE，不必逐个存成气泡。 |

线程索引 `(tenant_id, owner_actor_id, conversation_id, thread_root_id, created_at, id)`；根分页通过项目现有列表接口兼容扩展，带 `thread_root_id` 才分页取子回复。每条仍有独立 ID；稳定顺序以服务端持久化顺序和 ID 解并列。折叠摘要只用经确认的公开协作文本与参与者，并从主流结论的根 ID 关联；绝不把隐藏推理、草稿、DM 记忆、原始工具参数或输出转成「后台讨论」。发起接口只接收用户文本、结构化提及、允许的模板参数；模型/系统作者、线程归属、轮次和审计均由服务端写。保留旧消息读取，旧客户端的普通使用不迁移到新运行协议；旧写接口不得冒填真实 `run_id`/审批或续跑数据。

**状态存储**：`v2_orchestration_runs(id, tenant_id, owner_actor_id, conversation_id, root_message_id, mode, max_turns, current_turn, status, abort_requested, next_event_seq, created_at, updated_at)`；`v2_orchestration_turns(run_id, turn_index, bot_id, status, input_message_id, result_message_id, approval_id)`；复合唯一键保障一轮只被分派一次。群模式及成员顺序/主控由同作用域的 `v2_group_orchestration` 配置持久化，旧群默认 `mention`。`mode` 为 `mention / coordinator / pipeline`；Routine 是触发来源，不是第四种协作模式。

- **自由 `@`**：从编辑器提交稳定 `bot_id`，仅接受会话成员，去重并按点名顺序响应；手敲名称仅在明确、无歧义时解析。群内显式点名优先于默认模式；模型文本中的 `@` 只是文本，不自动扩散任务。
- **主控**：从本群可派发 Bot 中读取安全名册（ID、职务、简介、职责、公开输出标准、适用红线类别）。主控先输出受约束的任务结构 `[{ bot_id, brief, done_when }]`，服务端校验成员、权限和轮次；首版串行、只允许一层派发。只把任务所需的同会话公开上下文发给被派 Bot，结果回给幕僚长汇总。不从其它私聊、私有提示或其他群自动取材。
- **流水线**：用户确认有序成员清单后一站一站执行；每一站只传上一站公开结果和当前任务输入，不能自行改队列。失败先停止并保留已完成结果；不假装交付成功。不论模式，每次新启动模型回合（含规划、汇总、失败重试）都扣 1；默认 6、硬上限 12，建运行后不可提高。审批恢复的是原挂起动作；若需再发起模型调用，同样扣轮。Routine 开关默认关；首版每 Bot 只支持一条计划，以 `bot_id` 为稳定的 Routine ID，每个 `(routine_id, scheduled_at)` 去重，不补跑历史积压；到点时复用同一运行入口，已有运行则记录跳过。

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: 认领及作用域校验
  queued --> aborted: 用户停止
  running --> running: 结算本轮并派发下一轮
  running --> awaiting_approval: 暂停具体动作
  awaiting_approval --> running: 当次批准且复核通过
  awaiting_approval --> aborted: 拒绝 暂缓 过期或停止
  running --> completed: 已完成目标
  running --> max_turns_reached: 尚需新轮但预算耗尽
  running --> aborted: 用户停止
  running --> failed: 不可恢复错误
  completed --> [*]
  max_turns_reached --> [*]
  aborted --> [*]
  failed --> [*]
```

| 转换 | 服务端契约 |
| --- | --- |
| 创建/开始 → `running` | 同会话首版只允许一个活动 run。用户消息、运行和幂等键一并提交；每轮入队前原子检查 `status` / `abort_requested` / 轮数，避免并发加号。只有拿到认领才启动 provider。 |
| `running → awaiting_approval` | 复用 `v2_approvals` 和浏览器确认保护；记录 run/turn、精确动作、脱敏参数预览、规范化参数摘要与过期时间。审批作一次性决定绑定到该动作，参数变化须重新申请；重复点击不能重复调用。补充输入以独立问题卡处理。 |
| `awaiting_approval → running` / 终止 | 仅同所有者在有效期内决定，重新检查权限、参数、活动状态后原子认领；拒绝/暂缓/过期停本次，不留会复活的待执行动作；仅旧样板用「演练回执」。 |
| 任意活动状态 → `aborted` | 停止接口幂等，CAS 标记 `abort_requested`，中断当前 provider，清待派和待审批。晚到片段不得推进流程；已落库结果保留，已完成的副作用不声称撤销。断线不等于中断；重启遇到进程内在途调用标记中断/失败，未知结果不盲重放。 |

**传输**：`POST /conversations/{id}/runs`（幂等创建）；`GET /runs/{id}`（重连快照）；`GET /runs/{id}/events`（SSE）；`POST /runs/{id}/stop`（显式停止）；审批沿用现有 `POST /approvals/{id}/decide`，扩充经验证的运行关联。事件 `{ run_id, conversation_id, seq, type, at, payload }`；`type` 只允许 `run.state`, `turn.state`, `message.delta`, `message.committed`, `approval.requested`, `approval.resolved`。`payload` 按类型允许列表：Bot ID、轮次、公开文本片段/消息 ID、工具名、状态/来源/耗时或已脱敏审批摘要。`seq` 去重与排序；重连取权威消息和运行快照，临时 token delta 不要求跨重启回放；最终以 `message.committed` 替换临时文本。不得输出原始私有推理、系统提示、密钥、隐私原文或运行异常堆栈；使用服务端环境凭据与现有 provider adapter，不在后台静默降级到其它模型。保持原项目访问保护及预算约束，不新设公开匿名入口。

## 2. 去样式化 UI 蓝图

**扒逻辑、抽布局、弃皮肤。** v6 的暖纸哑光、深墨主动作、Lucide 线标与本仓品牌标不变；禁止上游色板、渐变/3D、重阴影和 mascot。一切新编排布局限定 `.v2-studio`，不改全局样式。

| 位置 | 本仓 Token / 基础组件 |
| --- | --- |
| 外壳/设置/浮层 | `--background`, `--sidebar`, `--surface`, `--surface-subtle`, `--surface-elevated`；Studio 的 `--s-bg`, `--s-sidebar-bg`, `--s-surface`, `--s-muted`, `--s-elevated`；`.panel`、`.field`、`.textarea-field`、`.button-ink`、`.button-secondary`、`.button-quiet`、`.icon-button`。圆角用 `--radius-control/card/large`；玻璃底栏用本仓 surface 透明度与细边，仅需要时用 `--shadow-soft`。 |
| 文字/交互/代码 | `--font-serif` 用于 `Studio` 字标，`--font-sans` 用于内容；`--text-primary/secondary/tertiary`, `--border/--border-strong`, `--accent/--accent-soft`, `--focus-ring`；Studio 复用 `--s-ink/--s-secondary/--s-faint`, `--s-line-color/--s-line-strong`, `--s-accent-action`。`RichMessage` 复用 `--code-surface`，代码复制用可选增强或 Studio 包装，不改变现有 `/chat` 默认展示。 |
| 身份/状态/异常 | `BotAvatar`、`GroupAvatar`（复用品牌 mark，群以圆形哑光叠层版呈现）、`.chip` 与语义色 `--muted/--info/--success/--warning/--danger` 及 `-bg/-border`；审批沿用 `.s-approval` 与 `--s-approval-bg/border/ink`。`LoadingState`/`ErrorState`/`EmptyState` 与文字回执，不只靠颜色。 |
| 交互基建 | `PillComposer`、`CanvasDrawer`、`ModelSelector` 的 provider 类型/选择方式、`ThemeSwitcher`/`useTheme`、`trapFocus`（打开聚焦、Esc/关闭归还）、`streamSse`（既有 SSE 解析约定；Studio 适配如需 GET/AbortSignal 则在 Studio 客户端实现）。 |

### Phase 2 · 伙伴配置抽屉

- 伙伴目录卡保留「能力 · 配置」；顶栏切换器是紧凑列表，选中后提供回复风格/联网快速配置，完整配置进入右侧抽屉。抽屉依次为 **身份**（名字、职务、签名、品牌标/形状/色标）→ **接入**（通道、模型版本、能力及可用性）→ **角色**（System Prompt、风格、职责和输出标准）→ **需停下的事项**（红线、`Ask / Never / Always` 说明、只读/写入风险标签）→ **触发**（点名/派发/Routine）→ **工具授权**（账户目录、Bot 允许列表和单工具策略）→ **钉选/保存**。校验错误原位呈现，保存后显示回执，脏表单关闭先问。计划启用开关在没有真实运行时禁用并解释，不以假绿灯冒充接通。
- 左抽屉只保留衬线 `Studio` + 收起、纯文字「最近对话 / 查看全部」、「更多」严格只有「连接器」，底部为墨色「新的对话」和圆形搜索/设定。共享工具真实配置仍在 `/settings`，Studio 连接器入口复用现有能力，不再新增并列菜单项。Studio 设定底部卡放「返回主工作区」；悬浮图标底栏默认对话/伙伴/群聊/成品，2–5 项可排序与钉选 AI 伙伴，黑胶囊提示支持触控和键盘焦点。

### Phase 3 · 协作与聊天流

- **身份与连续消息**：同一会话、同 `author_bot_id`、同线程根，在 2 分钟内相邻的稳定正文才省略重复头像/姓名；切人、跨日、切线程、审批/系统消息/附件/成品或运行边界时重开组。保留每条消息 ID、时间与动作。首屏呈现头像形状 + 文本姓名/职务，触发徽章只在能解释流转时显示。
- **折叠线程**：主流每根只显示一条「N 条后台协作 · 叠层微头像 · 最新公开摘要 · 展开」；默认收起，桌面在根下原地展开，移动用同会话底部抽屉并返回原滚动/焦点。读取显式子线程页，不挤占主流。群目录通栏列表与 3 个快捷模板对应主控/流水线/自由点名；成品保留全出血封面画廊（文稿、清单、深色代码；清单正常渲染勾选框，不露 `[]`）。
- **轻状态**：在输入区附近单一状态条显示「正在拆解 / 已派发给 …」「轮次 2/6」，状态变化才以 `aria-live=polite` 通告，不逐 token 播报；停止始终可达，等服务端回执才显示已停止。`PillComposer` 保留每伙伴/会话独立草稿、`快答 | 深思` 和空稿语音演示 → 发送 → 停止；计时只显示耗时，不能展示私有推理。消息动作保留代码复制、画布/收进成品、原地群转发、重新生成、赞/踩。转发继续走既有预览+确认，只发显式文本，不带私聊记忆或轨迹。
- **人工审批卡**：在主流显示 Bot、动作、命中红线、目标/作用域、风险和脱敏参数预览；「批准本次」「暂缓并停止」和终止后的不可操作回执。授权已撤回或审批过期时解释原因；重复提交禁用。线程里只链接到主流卡，不重复拦截提示。
- **桌面与 390 px**：桌面用侧抽屉，移动单层展开和安全区 padding；顶部/底栏、键盘和停止按钮不遮挡输入/线程。纯图标有文字可访问名、至少 44px 核心触控区，Esc/返回恢复焦点；支持浅色、暗色、减少动态效果与键盘导航。

## 3. 文件改造清单与验收

### Phase 2 · 配置与授权（不启动真实协作）

| 操作 | 精确路径（仓库根相对） | 职责 |
| --- | --- | --- |
| 修改 | `apps/api/src/personal_ai_os/studio_v2_db.py`、`apps/api/src/personal_ai_os/studio_v2_schemas.py`、`apps/api/src/personal_ai_os/studio_v2_service.py`、`apps/api/src/personal_ai_os/studio_v2_routes.py` | Migration v2、私有编辑与目录投影、旧接口增量字段、原子读写/审计。迁移标记校验既查新表也查有关新增列，沿用事务与失败回滚。 |
| 新增 | `apps/api/src/personal_ai_os/studio_v2_tool_policy.py` | 统一安全目录投影与有效策略判定；调用现有 `ExternalMCPService`，不改核心真源。 |
| 修改 | `apps/web/lib/studio-v2-api.ts`、`apps/web/components/studio/studio-showcase.tsx`、`apps/web/components/studio/group-modals.tsx`、`apps/web/components/studio/agent-avatar.tsx`、`apps/web/app/studio/studio.css`、`apps/web/components/settings-panel.tsx` | API DTO、配置入口/抽屉接入、现有头像适配和局部布局、连接器互链；保留主设置页功能。 |
| 新增 | `apps/web/components/studio/bot-config-drawer.tsx`、`apps/web/components/studio/bot-tool-policies.tsx`、`apps/web/components/studio/studio-settings-panel.tsx` | 表单、共享工具授权、导航钉选和 Studio 设定。 |
| 修改 / 新增 | 修改 `apps/api/tests/test_studio_v2_persistence.py`；新增 `apps/api/tests/test_studio_v2_bot_config.py`、`e2e/studio-bot-config.spec.ts` | 用 v1 夹具验证可恢复迁移与旧数据/API；保存重开、冲突、非法绑定、跨域拒绝、默认 `ask`、撤销及桌面/390px 配置可用性。 |

**迁移前门槛（此阶段未执行）**：Phase 2、Phase 3 各自在操作真实持久库前，经确认按 [backup-data.py](../scripts/backup-data.py) 从实际配置目录做一致备份，并在隔离位置验证备份包含 `studio_v2.db` 和头像等关联资产、可恢复读取；再走 [`studio_v2_db.py` 自带迁移前 SQLite 快照](../apps/api/src/personal_ai_os/studio_v2_db.py#L301-L342)。用新/旧 fixture 检查事务回滚及重复迁移；不通过就停止，不覆盖用户数据。

### Phase 3 · 协作运行、审批与消息流

| 操作 | 精确路径（仓库根相对） | 职责 |
| --- | --- | --- |
| 修改 | `apps/api/src/personal_ai_os/studio_v2_db.py`、`apps/api/src/personal_ai_os/studio_v2_schemas.py`、`apps/api/src/personal_ai_os/studio_v2_service.py`、`apps/api/src/personal_ai_os/studio_v2_routes.py` | Migration v3、根/子线程读、以服务端为权威的消息写入、运行 SSE、停止与审批续跑；不修改核心 Chat schema。 |
| 新增 | `apps/api/src/personal_ai_os/studio_v2_orchestration.py`、`apps/api/src/personal_ai_os/studio_v2_routines.py` | 有界状态机与 provider/工具适配、可取消的单体任务、受限 Routine 去重；复用 Phase 2 授权校验。 |
| 修改 | `apps/web/lib/studio-v2-api.ts`、`apps/web/components/studio/studio-types.ts`、`apps/web/components/studio/studio-showcase.tsx`、`apps/web/components/studio/message-stream.tsx`、`apps/web/components/studio/pill-composer.tsx`、`apps/web/components/studio/group-modals.tsx`、`apps/web/components/studio/canvas-drawer.tsx`、`apps/web/app/studio/studio.css` | 持久化会话数据、真实运行接线、输入/群模板/成品交互和局部样式；纯演示模式继续明确标注且不自动接通。 |
| 新增 | `apps/web/components/studio/thread-disclosure.tsx`、`apps/web/components/studio/run-status.tsx`、`apps/web/components/studio/approval-card.tsx` | 线程折叠、运行/中断提示、所有者审批。 |
| 修改 / 新增 | 修改 `apps/api/tests/test_studio_v2_persistence.py`；新增 `apps/api/tests/test_studio_v2_orchestration.py`、`e2e/studio-multi-bot.spec.ts` | 假 provider 验证 `@`、主控/流水线、超限、停止、断线重连、重复请求/决定、审批后撤权、旧行渲染、跨域负例、无敏感字段。E2E 同时测主流不刷屏、手机焦点、现有 `/chat`、无 Key/静态导出路径。 |

交付门槛：后端目标测试与 `python -m pytest apps/api/tests -q`，前端 lint/typecheck，静态导出与 1440×960、390 px UI 检查。Phase 1 仅文档与忽略配置；用户确认后才开始 Phase 2。
