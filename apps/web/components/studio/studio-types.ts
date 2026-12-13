export const sandboxLabel = "V2 交互设计样板 · 本地演示沙盒（未连接真实外部服务）";
export const channelLabel = "样板预置 · 待第 4 步绑定通道";

export const flagships = {
  claude: { name: "Claude", color: "#a24f35", tint: "#f5e2d8", signature: "擅长深读、写作与审校", match: /审校|协议|文案|文档|长文|契约|条款|改写/ },
  gpt: { name: "GPT", color: "#296753", tint: "#e2eee6", signature: "把复杂问题拆成下一步", match: /架构|拆解|路线|工作流|流程|分工/ },
  muse: { name: "Muse", color: "#9b4669", tint: "#f5e3eb", signature: "一起找找新的表达与灵感", match: /灵感|创意|名字|设计|发散|故事/ },
  gemini: { name: "Gemini", color: "#445e9c", tint: "#e5eaf6", signature: "擅长资料对照与多模态", match: /检索|截图|图片|资料|调研|信源|多模态/ },
  deepseek: { name: "DeepSeek", color: "#3c5779", tint: "#e2ebf0", signature: "擅长逻辑推演与代码", match: /代码|接口|测试|性能|实现|修复|算法|数据/ },
  grok: { name: "Grok", color: "#504258", tint: "#ede6ee", signature: "习惯先找一个反例", match: /反共识|挑刺|反例|质疑|过度设计|失败|风险/ },
};
export type FlagshipKey = keyof typeof flagships;
export const flagshipKeys = Object.keys(flagships) as FlagshipKey[];
export const styles = ["温和思辨", "全局拆解", "灵感创意", "严谨推理", "直言挑刺"] as const;
export type BotStyle = typeof styles[number];
export const avatarPresets = ["日光", "暮紫", "松绿", "深蓝"] as const;
export const engineIcons = ["orbit", "terminal", "pulse", "spark"] as const;
export type EngineIcon = FlagshipKey | typeof engineIcons[number];
export const connectionModes = ["OpenAI 兼容 API", "Anthropic 兼容 API", "MCP 桥接", "Webhook 桥接"] as const;
export type EngineProfile = { id: string; name: string; signature: string; kind: "model" | "software"; icon: EngineIcon; family: FlagshipKey; style: BotStyle; mode?: typeof connectionModes[number]; endpoint?: string; inviteCode?: string };
export type EngineDirectory = Record<string, EngineProfile>;
export const initialEngines: EngineDirectory = Object.fromEntries(flagshipKeys.map((key, index) => [key, {
  id: key, name: flagships[key].name, signature: flagships[key].signature, kind: "model", icon: key, family: key, style: styles[[0, 1, 2, 3, 3, 4][index]],
}]));
export const inviteCatalog: EngineProfile[] = [
  { id: "dot", name: "Dot", signature: "日常陪伴与回顾", kind: "software", icon: "orbit", family: "claude", style: "温和思辨" },
  { id: "kimi", name: "Kimi", signature: "长材料阅读与整理", kind: "model", icon: "spark", family: "claude", style: "严谨推理" },
  { id: "claude-code", name: "Claude Code", signature: "工程协作与代码梳理", kind: "software", icon: "terminal", family: "deepseek", style: "全局拆解" },
  { id: "perplexity", name: "Perplexity", signature: "资料对照与信源核查", kind: "software", icon: "pulse", family: "gemini", style: "严谨推理" },
];
export const allSamples = { ...initialEngines, ...Object.fromEntries(inviteCatalog.map((entry) => [entry.id, entry])) };
export type BotAvatarConfig = { kind: "image"; url: string } | { kind: "preset"; value: typeof avatarPresets[number] };
export type BotProfile = { id: string; flagship: string; name: string; signature: string; prompt: string; style: BotStyle; avatar?: BotAvatarConfig };
export type BotDirectory = Record<string, BotProfile>;
export const initialBots: BotDirectory = Object.fromEntries(Object.values(initialEngines).map((entry) => [entry.id, {
  id: entry.id, flagship: entry.id, name: entry.name, signature: entry.signature, prompt: "", style: entry.style,
}]));
export const dmId = (id: string) => `dm-${id}`;
export type Version = "v1" | "v2";
export type Attachment = { id: string; name: string; sample?: boolean };
export type Draft = { text: string; attachments: Attachment[] };
export const emptyDraft: Draft = { text: "", attachments: [] };
export type Options = { summary: boolean; search: boolean; canvas: boolean; quiet: boolean };
export type Step = { event: string; tool: string; status: "完成" | "待确认"; ms: number };
export type Approval = "pending" | "approved" | "deferred";
export type Message = {
  id: string; author: { botId: string } | "you" | "system"; text: string; time: string;
  badge?: "主动自荐" | "点名回应" | "直言挑刺" | "来自私聊同步";
  steps?: Step[]; approval?: Approval; artifactId?: string; attachments?: Attachment[];
};
export type Conversation = { id: string; name: string; kind: "group" | "dm"; members: string[]; memory: string; messages: Message[] };
export type Artifact = { id: string; owner: string; title: string; versions: { v1: string; v2?: string }; version: Version };
export type Forward = { source: string; messageId: string; target: string };
export function makeId() { return globalThis.crypto.randomUUID(); }
export function clock() { return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date()); }

const greetings: Partial<Record<FlagshipKey, [string, string, string]>> = {
  muse: ["10:12", "有想不出下一步的点子，可以拿来一起发散。", "保留没定稿的想法，先多试两种表达。"],
};
export function makeDirect(bot: BotProfile, seed = false): Conversation {
  const greeting = seed ? greetings[allSamples[bot.flagship]?.family ?? "claude"] : undefined;
  return { id: dmId(bot.id), name: bot.name, members: [bot.id], kind: "dm", memory: greeting?.[2] ?? "还没有记录。这段私聊不会自动进入群聊。",
    messages: greeting ? [{ id: `${bot.id}-hello`, author: { botId: bot.id }, time: greeting[0], text: greeting[1] }] : [] };
}
export const initialDirect = Object.values(initialBots).map((bot) => makeDirect(bot, true));
export const roomName = (room: Conversation, bots: BotDirectory) => room.kind === "dm" ? bots[room.members[0]]?.name ?? room.name : room.name;

const playbook: Record<FlagshipKey, [string, string]> = {
  claude: ["先把目标写成一句能验收的话，再补一句明确不做的事。", "‘可用’不等于‘可验收’。先写一个失败例子，再用现在的标准判一次。"],
  gpt: ["我来拆一下：先交一份最小结果，只留一个交接点。跑通再并行。", "拿掉一个交接环节试试。如果还能做完，首轮不必加回来。"],
  muse: ["不妨先做两个版本：一个顺着直觉来，另一个故意换一种表达。摆在一起才看得出差别。", "我们是不是只在比较做法，没比较不同人会怎么用？可以换一个听众试试。"],
  gemini: ["我会拿现状和一个最小变体作比较，用同一份输入记下真正看得见的差异。", "别只测资料齐全的情况。少给一项上下文，看看结论还站不站得住。"],
  deepseek: ["先写个能重复跑的小例子：输入、预期输出和一个错误分支。用本地样例就够。", "先连续切换两次，再对照记录。我更担心状态丢失，而不是首屏能不能打开。"],
  grok: ["我会先找一个能推翻这个点子的场景。知道哪里会失败，才知道要防什么。", "先别加功能。拿掉一个步骤还能做完吗？能的话，首轮就别加。"],
};
const intentReplies: Record<FlagshipKey, [draft: string, review: string, firstStep: string]> = {
  claude: ["我会把草案分成目标、范围和验收三段。先写清这次不做什么，免得评审时越谈越宽。", "我会先看结论有没有证据支撑，再把绝对承诺改成有条件的表述。", "第一步，写下你希望发生的一件事，再找一个能看出它有没有发生的例子。"],
  gpt: ["草案先放交付物，再列依赖和负责人。每一条都能落实到一个明确动作。", "把目标、约束和方案分别列出来。优先找目标有变化时就会失效的那条路径。", "先挑一个最小交付物，给它设一个截止点。其他工作等这一步完成再排。"],
  muse: ["先写两份短提纲：一份直给，一份从读者遇到的情境开始。选开头更清楚的那版。", "先读给一位不了解背景的人。记下他们在哪里开始猜测，再把那一段写实。", "先把点子画成两个粗糙版本，花十分钟对比哪个更容易解释。"],
  gemini: ["先列草案需要的样本、已有证据与缺口。把未经确认的信息标为待验证。", "选同一组样本比较各方案，记录能复查的差异，不把相似当作一致。", "第一步只取一个代表样本，并记录它为什么适合用来做对照。"],
  deepseek: ["先写输入、预期输出和失败条件，再列出最小实现，避免方案只讲正常路径。", "检查边界输入和状态切换。先找一个可以稳定复现的失败，再定位原因。", "先做一个能重复运行的最小用例，只验证一个预期结果。"],
  grok: ["我会在草案开头写上哪些前提不成立就该停，别把它们埋在最后一页。", "先问一个难听但有用的问题：如果方案没效果，我们要看什么才会承认？", "先验证代价最高的假设，别从最容易演示、却最不容易出错的一步开始。"],
};
const reviewIntent = /审校|评估|审阅|复核|核对|审查|改写/;
const firstStepIntent = /第一步|下一步|怎么开始|先做什么|从哪开始/;
const tone: Record<BotStyle, string> = { 温和思辨: "不着急。", 全局拆解: "我来理一下。", 灵感创意: "换个角度试试。", 严谨推理: "先用例子说话。", 直言挑刺: "直说吧。" };
function personaLine(bot: BotProfile) {
  // Use a small local style vocabulary, never echo private persona text into a group.
  if (/简短|简洁|一句话/.test(bot.prompt)) return "先说重点：";
  if (/提问|追问|先问/.test(bot.prompt)) return "这个问题怎样才算解决？";
  if (/步骤|清单/.test(bot.prompt)) return "我会把它写成可以逐项核对的步骤。";
  if (/反例|质疑/.test(bot.prompt)) return "先假设它会失败，看看可能卡在哪。";
  return "";
}

const restricted = /私密|隐私|私聊|敏感|重要|审批|授权|批准|免确认|免审批|保密|机密|凭证|密钥|口令|密码|身份证|手机号|跨群|跨境|同步|转发|分享|发布|推送|公开|外发|外部|对外|上传|部署|下单|支付|付款|采购|转账|删除|移除|清空|覆盖|修改|写入|提交|保存到|邀请|发送|发给|发到|发邮件|出网|执行命令|直接执行|上线|publish|post|deploy|delete|send|upload|secret|password|transfer|share|sync|write|pay|external|private|confidential/i;
const externalAction = /(?:替我|帮我|请|直接).{0,8}(?:执行|操作|发出去|传出去|给客户|发红包)|\b(?:execute|commit|remove|submit)\b/i;
const documentIntent = /起草|撰写|草稿|草案|执行清单|(?:写|做|生成|整理|出|给).{0,8}(?:一份|一版|一张)?(?:方案|文档|清单|提纲|报告)/;
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function generateStudioReplies(conversation: Conversation, draft: Draft, options: Options, bots: BotDirectory, engines: EngineDirectory): { messages: Message[]; artifact?: Artifact } {
  const members = conversation.members.map((id) => bots[id]).filter(Boolean);
  const { kind } = conversation;
  const text = draft.text.trim();
  const time = clock();
  const byName = new Map(members.map((bot) => [bot.name.toLowerCase(), bot]));
  const names = members.map((bot) => bot.name).sort((a, b) => b.length - a.length).map(escapeRegExp);
  const mention = kind === "group" && names.length ? new RegExp(`@(${names.join("|")})(?=$|[\\s，。；、？！？,.!?：:]|[\\p{Script=Han}])`, "giu") : null;
  const mentioned = mention ? [...text.matchAll(mention)].map((match) => byName.get(match[1].toLowerCase())!).filter(Boolean) : [];
  const named = [...new Set(mentioned)];
  const cleaned = (mention ? text.replace(mention, "") : text).trim();
  const topic = cleaned.replace(/\s+/g, " ").slice(0, 90).replace(/[。！!？?，,、；;：:.]+$/u, "").trim() || (draft.attachments.length ? "附件讨论" : "本轮讨论");
  const pending = restricted.test(text) || externalAction.test(text);
  const greeting = /^(?:你好|嗨|哈喽|在吗|大家好|hi|hello)[！!？?，,。\s]*$/i.test(cleaned);
  const userMessage: Message = { id: makeId(), author: "you", text, time, attachments: draft.attachments };
  const family = (bot: BotProfile) => engines[bot.flagship]?.family ?? "gpt";
  const lead = named[0] ?? members.find((bot) => flagships[family(bot)].match.test(topic)) ?? members[0];
  if (!lead) return { messages: [userMessage] };
  const others = members.filter((bot) => bot.id !== lead.id);
  const openDiscussion = !named.length || /大家|挑刺/.test(cleaned);
  const challenger = openDiscussion ? others.find((bot) => !named.includes(bot) && bot.style === "直言挑刺") ?? others.find((bot) => !named.includes(bot)) : undefined;
  const steps: Step[] | undefined = options.summary && !greeting ? [
    { event: "识别请求与会话范围", tool: kind === "dm" ? "私聊专属记忆" : "群公共记忆", status: "完成", ms: 36 },
    { event: pending ? "将请求保留为待确认演练" : options.search ? "比对预置示例，未发起联网" : options.quiet ? "生成本地建议，未触发对外动作" : "生成本地聊天建议", tool: pending ? "本地权限检查" : options.search ? "样例信源 · 工作室评审手册" : "本地对话样板", status: pending ? "待确认" : "完成", ms: 82 },
  ] : undefined;
  const intent = documentIntent.test(cleaned) ? 0 : reviewIntent.test(cleaned) ? 1 : firstStepIntent.test(cleaned) ? 2 : undefined;
  const specialty: Record<string, string> = {
    dot: "先说说哪一点最让你在意。我们可以把它记成一条短笔记，下次再回顾。",
    kimi: "先把材料按主题分段，再列一份索引。事实、例子和待核实的问题分开记。",
    "claude-code": "先把需求整理成一个可检查的改动和一个验收用例。这里只拟方案，不执行代码或命令。",
    perplexity: "先分清要验证的事实，再给每条列一个可复查的出处。这里没有实际联网。",
  };
  const proposal = (bot: BotProfile) => `${personaLine(bot) || tone[bot.style]}${intent === undefined ? specialty[bot.flagship] ?? playbook[family(bot)][0] : intentReplies[family(bot)][intent]}`;
  const title = kind === "dm" ? "私聊草案" : "本轮协作草案";
  const artifact: Artifact | undefined = !pending && !greeting && (options.canvas || documentIntent.test(cleaned)) ? {
    id: makeId(), owner: conversation.id, title, version: "v1",
    versions: { v1: `# ${title}\n\n议题：${topic}\n\n## 建议 · ${lead.name}\n- ${proposal(lead)}${challenger ? `\n\n## 反例 · ${challenger.name}\n- ${playbook[family(challenger)][1]}` : ""}\n\n## 验收\n- 先演练一条路径，记录失败条件。` },
  } : undefined;
  const messages: Message[] = [userMessage, {
    id: makeId(), author: { botId: lead.id }, time, steps, artifactId: artifact?.id,
    badge: kind === "group" ? named.length ? "点名回应" : "主动自荐" : undefined,
    text: pending ? `「${topic}」可能涉及重要操作，我先留在请示卡，等你决定。` : greeting ? "我在。你想从哪件事聊起？" : `${proposal(lead)}${options.search ? "\n\n参考：工作室评审手册（样例信源，未实际联网）。" : ""}`,
  }];
  if (kind === "group" && !greeting && !pending) {
    for (const bot of named.slice(1)) messages.push({ id: makeId(), author: { botId: bot.id }, time, badge: "点名回应", text: proposal(bot) });
    if (challenger) messages.push({ id: makeId(), author: { botId: challenger.id }, time, badge: "直言挑刺", text: playbook[family(challenger)][1] });
  }
  if (pending) messages.push({ id: makeId(), author: "system", time, approval: "pending", text: `待确认请求：「${topic}」。仅演练本地权限状态，不连接、不写入任何外部服务。` });
  return { messages, artifact };
}

export function evolveArtifactContent(artifact: Artifact, instruction: string) {
  const original = artifact.versions.v1;
  if (instruction.includes("执行清单")) {
    const lines = original.split("\n");
    const bullets = lines.filter((line) => line.startsWith("- "));
    const tasks = bullets.length ? bullets : lines.filter((line) => line.trim() && !line.startsWith("#")).map((line) => `- ${line}`);
    return `# ${artifact.title} · 执行清单\n\n${tasks.map((line) => line.replace(/^- /, "- [ ] ")).join("\n")}\n\n## 收尾\n- [ ] 复查权限范围，记录待确认项。`;
  }
  if (instruction.includes("风险预案")) return `${artifact.versions.v2 ?? original}\n\n## 风险预案\n- 会话切换丢状态：回到原会话，对照消息与版本记录。\n- 结论送错群：先暂缓，重新核对目标与预览。\n- 验收失败：保留 v1，记录最小复现条件后重试。`;
  return `${original}\n\n## 按指令改写 · ${instruction.split("\n")[0].slice(0, 80)}\n- 将本轮目标改为可现场核验的交付与通过条件。\n- 指派一位主办与一位复核，分别记录结论和反例。`;
}
