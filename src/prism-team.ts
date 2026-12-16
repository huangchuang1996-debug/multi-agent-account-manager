// 折光团队 Top3+四项前端模块：角色/群组模板/岗位方法/工单板/工具注册表/网关上游/防串号。
// 数据来源 prism-brain feat/v04-cognition-runtime；方法 78 项由 methods-ref.tsv 生成（勿手改数组）。
// 渲染贴合 main.ts 现有 modal/skill-card/mini-btn 模式；事件在 bindPrismEvents 内统一委托绑定。
import type {
  AccountKey,
  AccountRecord,
  GatewayUpstream,
  GroupChatRecord,
  ManagerSnapshot,
  RoleMethod,
  RunRegistryToolResult,
  TeamPosition,
  TeamRole,
  TeamRoleSlot,
  TeamTemplate,
  ToolKind,
  ToolRegistryEntry,
  WorkOrder,
  WorkOrderStatus,
} from "./types";

export function prismEsc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ---------------- 角色 / 群组模板（契约固定命名） ----------------
export const PRISM_ROLES: TeamRoleSlot[] = [
  { roleId: "lead", name: "林岚", title: "部门总监" },
  { roleId: "audit", name: "沈砚", title: "独立主审" },
  { roleId: "copy", name: "南乔", title: "策略文案" },
  { roleId: "social", name: "陆遥", title: "研究增长" },
  { roleId: "red", name: "阿禾", title: "小红书编辑" },
  { roleId: "visual", name: "许墨", title: "视觉设计" },
  { roleId: "film", name: "江屿", title: "影视导演" },
  { roleId: "edit", name: "苏弦", title: "剪辑声音" },
  { roleId: "product", name: "程一", title: "产品体验" },
  { roleId: "motion", name: "明川", title: "动效演示" },
];

function slots(ids: string[]): TeamRoleSlot[] {
  return ids
    .map((id) => PRISM_ROLES.find((r) => r.roleId === id))
    .filter((r): r is TeamRoleSlot => Boolean(r))
    .map((r) => ({ ...r }));
}

export const PRISM_DEFAULT_TEAM_TEMPLATES: TeamTemplate[] = [
  { id: "prism-tpl-director-office", name: "总监办公室", roles: slots(["lead", "social", "copy", "visual", "product", "audit"]), workflowMode: "commander", createdAtMs: 0, updatedAtMs: 0 },
  { id: "prism-tpl-content-growth", name: "内容与增长", roles: slots(["lead", "social", "copy", "red", "visual", "audit"]), workflowMode: "commander", createdAtMs: 0, updatedAtMs: 0 },
  { id: "prism-tpl-film", name: "影像制作", roles: slots(["lead", "film", "edit", "copy", "visual", "audit"]), workflowMode: "commander", createdAtMs: 0, updatedAtMs: 0 },
  { id: "prism-tpl-product-demo", name: "产品与演示", roles: slots(["lead", "product", "motion", "visual", "copy", "audit"]), workflowMode: "commander", createdAtMs: 0, updatedAtMs: 0 },
];

export function prismRoleLabel(slot: TeamRoleSlot): string {
  return `${slot.name} · ${slot.title} [prism-role:${slot.roleId}]`;
}

export function parsePrismRoleId(role: string | null | undefined): string | null {
  const m = /\[prism-role:([a-z0-9_-]+)\]/i.exec(role ?? "");
  return m ? m[1] : null;
}

export function effectiveTeamTemplates(state: ManagerSnapshot): TeamTemplate[] {
  const list = state.teamTemplates ?? [];
  return list.length > 0 ? list : PRISM_DEFAULT_TEAM_TEMPLATES;
}

export function effectiveRoleMethods(state: ManagerSnapshot): RoleMethod[] {
  const list = state.roleMethods ?? [];
  return list.length > 0 ? list : PRISM_ROLE_METHODS;
}

// ---------------- 岗位（权限第二维：角色档位 × 岗位；后端缺失时预置兜底） ----------------
export const TEAM_POSITION_PRESETS: TeamPosition[] = [
  { id: "director", name: "部门总监", tools: [], orderTypes: [], canApprove: true, canDispatch: true },
  { id: "reviewer", name: "独立主审", tools: [], orderTypes: [], canApprove: true, canDispatch: false },
  { id: "copy", name: "策略文案", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "growth", name: "研究增长", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "xhs", name: "小红书编辑", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "visual", name: "视觉设计", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "film", name: "影视导演", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "edit", name: "剪辑与声音", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "product", name: "产品体验", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
  { id: "ops-executor", name: "运营执行", tools: [], orderTypes: ["collect", "publish", "reply", "schedule"], canApprove: false, canDispatch: false },
  { id: "motion", name: "动效演示", tools: [], orderTypes: [], canApprove: false, canDispatch: false },
];

/** 折光命名角色 roleId -> 岗位 id */
export const PRISM_ROLE_TO_POSITION: Record<string, string> = {
  lead: "director", audit: "reviewer", copy: "copy", social: "growth", red: "xhs",
  visual: "visual", film: "film", edit: "edit", product: "product", motion: "motion",
};

function normStrArr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && Boolean(x)) : [];
}

export function effectiveTeamPositions(state: ManagerSnapshot): TeamPosition[] {
  const raw = Array.isArray(state.teamPositions) ? state.teamPositions : [];
  const list = raw
    .filter((x) => x && typeof x.id === "string" && x.id)
    .map((x) => {
      const preset = TEAM_POSITION_PRESETS.find((p) => p.id === x.id);
      return {
        id: x.id,
        name: typeof x.name === "string" && x.name.trim() ? x.name : preset?.name ?? x.id,
        tools: normStrArr(x.tools),
        orderTypes: normStrArr(x.orderTypes),
        canApprove: typeof x.canApprove === "boolean" ? x.canApprove : preset?.canApprove ?? false,
        canDispatch: typeof x.canDispatch === "boolean" ? x.canDispatch : preset?.canDispatch ?? true,
      };
    });
  return list.length > 0 ? list : TEAM_POSITION_PRESETS;
}

export function teamPositionName(state: ManagerSnapshot, id: string): string {
  return effectiveTeamPositions(state).find((p) => p.id === id)?.name
    ?? TEAM_POSITION_PRESETS.find((p) => p.id === id)?.name
    ?? id;
}

export interface TeamGate {
  teamMode: boolean;
  role: TeamRole | null;
  positions: string[];
  canAdmin: boolean;
  canWrite: boolean;
  canApprove: boolean; // 总监/主审岗位（或管理员/单人）显示审结入口
  canDispatch: boolean; // 岗位 canDispatch 维度
}

/** 两维权限判定（单人模式全开不变；团队未登录全关；岗位为空不额外限制派活）。 */
export function teamGate(state: ManagerSnapshot): TeamGate {
  const teamMode = state.settings?.teamModeEnabled === true;
  if (!teamMode) {
    return { teamMode: false, role: null, positions: [], canAdmin: true, canWrite: true, canApprove: true, canDispatch: true };
  }
  const raw = state.teamSession as { username?: unknown; role?: unknown; positions?: unknown } | null | undefined;
  if (!raw || typeof raw.username !== "string" || !raw.username.trim()) {
    return { teamMode: true, role: null, positions: [], canAdmin: false, canWrite: false, canApprove: false, canDispatch: false };
  }
  const role: TeamRole = raw.role === "admin" || raw.role === "member" ? raw.role : "readonly";
  const positions = normStrArr(raw.positions);
  const defs = effectiveTeamPositions(state).filter((p) => positions.includes(p.id));
  const canWrite = role !== "readonly";
  return {
    teamMode: true,
    role,
    positions,
    canAdmin: role === "admin",
    canWrite,
    canApprove: canWrite && (role === "admin" || defs.some((p) => p.canApprove)),
    canDispatch: canWrite && (role === "admin" || defs.length === 0 || defs.some((p) => p.canDispatch)),
  };
}

/** 工具可见性：allowedPositions 空=全员；管理员/单人全见；其余需岗位命中。 */
export function toolVisibleToSession(state: ManagerSnapshot, tool: ToolRegistryEntry): boolean {
  const gate = teamGate(state);
  if (gate.canAdmin) return true;
  const allowed = normStrArr(tool.allowedPositions);
  if (allowed.length === 0) return true;
  return allowed.some((id) => gate.positions.includes(id));
}

/** 工单岗位：显式 position/orderType 优先，其次按内容中的岗位名/折光角色名推断。 */
export function workOrderPositionId(state: ManagerSnapshot, order: WorkOrder): string {
  const positions = effectiveTeamPositions(state);
  const explicit = (order.position ?? "").trim();
  if (explicit) {
    const hit = positions.find((p) => p.id === explicit || p.name === explicit);
    if (hit) return hit.id;
  }
  const orderType = (order.orderType ?? "").trim();
  if (orderType) {
    const hit = positions.find((p) => p.orderTypes.includes(orderType));
    if (hit) return hit.id;
  }
  const text = `${order.title ?? ""} ${order.content ?? ""}`;
  for (const role of PRISM_ROLES) {
    if (text.includes(`@${role.name}`) || text.includes(role.title)) {
      return PRISM_ROLE_TO_POSITION[role.roleId] ?? "";
    }
  }
  const byName = positions.find((p) => text.includes(p.name));
  return byName?.id ?? "";
}

// ---------------- 岗位方法 78 项（TSV 生成，lead/audit 无方法） ----------------
export const PRISM_ROLE_METHODS: RoleMethod[] = [
  { roleId: "copy", id: "copy-facts-audience", name: "事实、受众与表达边界", action: "把能验证的陈述逐条对回证据，猜测单列。", enabled: true },
  { roleId: "copy", id: "copy-content-architecture", name: "角度与内容结构", action: "先写一句读者明天会怎样向别人复述，再决定开头。", enabled: true },
  { roleId: "copy", id: "copy-platform-drafting", name: "主稿与平台改编", action: "保留同一事实底稿，根据场景改变顺序、口吻与篇幅。", enabled: true },
  { roleId: "copy", id: "copy-script-handoff", name: "可拍摄脚本与画面交接", action: "给每句关键台词安排能看到或听到的动作。", enabled: true },
  { roleId: "copy", id: "copy-voice-edit", name: "中文语气与表达精修", action: "读出全文，删掉替读者宣布感动的评价。", enabled: true },
  { roleId: "copy", id: "copy-claims-review", name: "主张与跨版本一致性审查", action: "抽出标题、正文、字幕中的数字、主体和限定条件并排核对。", enabled: true },
  { roleId: "copy", id: "copy-lock-delivery", name: "精确文案锁定与跨团交付", action: "标出不可改原话、可换行处与短版删减范围。", enabled: true },
  { roleId: "social", id: "social-evidence-scope", name: "研究范围与证据规划", action: "为每个问题确定平台、样本边界、检索日和一种反证。", enabled: true },
  { roleId: "social", id: "social-authorized-collect", name: "授权采集与原始快照", action: "保留可见原文位置、时间与权限，无法读取正文就只记线索。", enabled: true },
  { roleId: "social", id: "social-dataset-normalize", name: "数据清洗与可比性", action: "按原帖或原作去重，显示精度不同的数据分开。", enabled: true },
  { roleId: "social", id: "social-content-diagnose", name: "内容结构与受众需求分析", action: "比较同类作品里观众为什么停留、转述或追问。", enabled: true },
  { roleId: "social", id: "social-trend-detect", name: "趋势判断与监测编排", action: "用同一对象的多次快照观察变化，单次只报告现状。", enabled: true },
  { roleId: "social", id: "social-opportunity-brief", name: "选题机会与制作简报", action: "把一种真实困惑写成可制作的选题，指出原件在哪里。", enabled: true },
  { roleId: "social", id: "social-performance-loop", name: "发布回流与实验复盘", action: "把观察结果关联到实际发布版本和观察时间，未知不填零。", enabled: true },
  { roleId: "social", id: "social-evidence-audit", name: "独立证据审查", action: "复查最能推翻结论的另一种解释。", enabled: true },
  { roleId: "red", id: "xhs-topic", name: "平台选题与读者问题", action: "提取目标读者的原话，给出具体阅读收益。", enabled: true },
  { roleId: "red", id: "xhs-editorial", name: "分页叙事与信息架构", action: "每页替读者解决一个问题，必要时合并或跳页。", enabled: true },
  { roleId: "red", id: "xhs-visual-system", name: "组图视觉系统与封面", action: "把首图与标题缩到常见浏览尺寸，看是否能辨认对象。", enabled: true },
  { roleId: "red", id: "xhs-copy", name: "标题正文与事实编辑", action: "核对标题与正文的时间、资格、语气和来源。", enabled: true },
  { roleId: "red", id: "xhs-assets", name: "图片与素材编排", action: "逐页标出素材出处、裁切空间及承担的信息。", enabled: true },
  { roleId: "red", id: "xhs-composition", name: "逐页排版与导出", action: "检查小字、遮挡与边缘安全区，保留可改文本。", enabled: true },
  { roleId: "red", id: "xhs-review-delivery", name: "跨页审稿与待发包", action: "连读全部页面找落差，未制作的图片明确标为需求。", enabled: true },
  { roleId: "visual", id: "image-reference", name: "参考图与提示词研究", action: "逐项标出参考的构图、质感与不可照搬内容。", enabled: true },
  { roleId: "visual", id: "image-copy", name: "精确文案与事实锁定", action: "逐字确认必须出现的文字、数字与品牌拼写。", enabled: true },
  { roleId: "visual", id: "image-art-direction", name: "品牌与视觉方向", action: "确定观众先看什么、再看什么，指出应该留空的位置。", enabled: true },
  { roleId: "visual", id: "image-material-light", name: "材质、光线与视觉效果", action: "让主光方向、反射和阴影解释物体所处环境。", enabled: true },
  { roleId: "visual", id: "image-prompt-adapter", name: "生成提示词与控制适配", action: "把要保留与可变条件分开交给制作工具。", enabled: true },
  { roleId: "visual", id: "image-generation", name: "原生生成与定向编辑", action: "先试最容易失败的局部，授权范围内再扩展。", enabled: true },
  { roleId: "visual", id: "image-layout", name: "版式与交付适配", action: "按目标比例检查裁切与标题位置。", enabled: true },
  { roleId: "visual", id: "image-review", name: "独立视觉审稿", action: "用缩略图和局部放大分别自查识别与瑕疵。", enabled: true },
  { roleId: "visual", id: "replica-image-breakdown", name: "参考图分层与可观察结构拆解", action: "有原参考时拆解空间层次和可见元素。", enabled: true },
  { roleId: "visual", id: "replica-image-map", name: "用户素材理解与替换映射", action: "用替换表明确原对象、新对象和不可改对象。", enabled: true },
  { roleId: "visual", id: "replica-image-lock", name: "构图、文字与保留区锁定", action: "在画面分区里标定边缘、视线与文字区。", enabled: true },
  { roleId: "visual", id: "replica-image-adapt", name: "材质光线与编辑控制适配", action: "处理新旧物体间的反光、接触面和遮挡。", enabled: true },
  { roleId: "visual", id: "replica-image-execute", name: "代表图与定向替换执行", action: "先看一处高风险替换是否成立。", enabled: true },
  { roleId: "visual", id: "replica-image-review", name: "替换正确性与未改区审查", action: "将未改区域与原图重叠对照再交接。", enabled: true },
  { roleId: "film", id: "film-reference", name: "影视参考拆解", action: "从参考中挑一项有用的镜头关系，改为原创场面。", enabled: true },
  { roleId: "film", id: "film-story", name: "剧作与导演意图", action: "指明人物此刻想做什么、什么让他停下。", enabled: true },
  { roleId: "film", id: "film-continuity", name: "视觉资产与连续性", action: "按镜头记录人物、道具、地点的前后状态。", enabled: true },
  { roleId: "film", id: "film-shot-design", name: "摄影与分镜", action: "逐镜标时长、景别、动作、视线与收音。", enabled: true },
  { roleId: "film", id: "film-previs", name: "三维场面预演", action: "空间关系复杂时先做走位和遮挡预演。", enabled: true },
  { roleId: "film", id: "film-adapter", name: "提示词与模型适配", action: "把镜头约束转成当前工具能理解的输入。", enabled: true },
  { roleId: "film", id: "film-pilot", name: "代表镜头试跑", action: "试最难维持身份或物理逻辑的一镜。", enabled: true },
  { roleId: "film", id: "film-shot-production", name: "镜头任务管理", action: "按依赖和版本管理可用镜头，失败镜头单独重试。", enabled: true },
  { roleId: "film", id: "film-edit-handoff", name: "剪辑交接", action: "给后期原件号、可剪余量与不可拆开的因果。", enabled: true },
  { roleId: "film", id: "film-final-review", name: "连续性与实片终检", action: "检查前一镜的动作是否在下一镜准确延续。", enabled: true },
  { roleId: "edit", id: "post-ingest", name: "素材摄取与代理", action: "盘点原文件、帧率、音轨和缺件。", enabled: true },
  { roleId: "edit", id: "post-transcribe", name: "转写与字词对齐", action: "对照原声校正人名、数字和改口位置。", enabled: true },
  { roleId: "edit", id: "post-select", name: "语义选段与纸面剪辑", action: "先确定每段必须留下的起止句。", enabled: true },
  { roleId: "edit", id: "post-assembly", name: "主剪辑与节奏", action: "用主动作和停顿找切口，检查前后误解。", enabled: true },
  { roleId: "edit", id: "post-picture-finish", name: "画面精修与辅画面", action: "补画面必须解释同期内容，不能嫁接事实。", enabled: true },
  { roleId: "edit", id: "post-sound", name: "声音与混音", action: "先分清声源，再处理对白、底噪和留白。", enabled: true },
  { roleId: "edit", id: "post-captions", name: "字幕与屏幕文字", action: "逐帧对照关键语气、断行和屏幕文字。", enabled: true },
  { roleId: "edit", id: "post-delivery-qc", name: "导出与视听验收", action: "按交付格式导出并在可用的设备上回放。", enabled: true },
  { roleId: "edit", id: "replica-video-ingest", name: "原片探测与逐镜拆解", action: "参考片按真实切口分段记录画面与声音。", enabled: true },
  { roleId: "edit", id: "replica-video-timing", name: "节拍、字幕与时间线锁定", action: "记录节拍、动作、字幕出现的相对位置。", enabled: true },
  { roleId: "edit", id: "replica-video-map", name: "用户素材语义匹配", action: "把新素材与每段叙事功能对应。", enabled: true },
  { roleId: "edit", id: "replica-video-route", name: "保留范围与制作路线裁决", action: "列清保留结构与必须原创重做的部分。", enabled: true },
  { roleId: "edit", id: "replica-video-pilot", name: "最难镜头试替换", action: "最难替换的切点先试一小段。", enabled: true },
  { roleId: "edit", id: "replica-video-execute", name: "分镜替换与工程复用", action: "复用经授权的版式与节奏，更新所有素材指向。", enabled: true },
  { roleId: "edit", id: "replica-video-regression", name: "前中后镜与全片回归", action: "连看片段前后及全片开头结尾。", enabled: true },
  { roleId: "edit", id: "replica-video-archive", name: "定向修复与可复用交付", action: "按问题位置返修，重导后复查文件和关联音轨。", enabled: true },
  { roleId: "product", id: "ui-task-research", name: "任务与参考流程研究", action: "观察用户真正要带走的结果，分开假设和实测。", enabled: true },
  { roleId: "product", id: "ui-architecture", name: "信息架构与状态建模", action: "画出入口、处理中、完成、空与失败状态。", enabled: true },
  { roleId: "product", id: "ui-wireframe", name: "低保真交互与内容布局", action: "用真实长文本走一遍关键操作。", enabled: true },
  { roleId: "product", id: "ui-design-system", name: "设计系统与品牌规范", action: "统一层级、间距、颜色对比与键盘焦点。", enabled: true },
  { roleId: "product", id: "ui-content", name: "界面文案与微文案", action: "操作文案写清对象、后果和可撤回性。", enabled: true },
  { roleId: "product", id: "ui-implementation", name: "组件实现与可编辑交付", action: "实现状态变化和保存，去掉无功能的按钮。", enabled: true },
  { roleId: "product", id: "ui-functional-qa", name: "浏览器交互与响应式验收", action: "有浏览器时测试窄屏、键盘、刷新与错误恢复。", enabled: true },
  { roleId: "product", id: "ui-design-critique", name: "独立设计审查与精修", action: "区分界面可读性问题和流程错误，分别复查。", enabled: true },
  { roleId: "motion", id: "motion-story", name: "信息结构与演示脚本", action: "确定只用一句话能讲清的变化。", enabled: true },
  { roleId: "motion", id: "motion-capture", name: "真实产品采集", action: "确认起点、操作、结果分别来自什么真实录制。", enabled: true },
  { roleId: "motion", id: "motion-style", name: "设计系统与风格帧", action: "先验证信息最密集的一张静帧。", enabled: true },
  { roleId: "motion", id: "motion-shot-plan", name: "镜头语法与时间预演", action: "给状态变化、阅读与停顿分配时间。", enabled: true },
  { roleId: "motion", id: "motion-build", name: "可控动画实现", action: "用可改参数控制动画，避免模拟不存在的产品响应。", enabled: true },
  { roleId: "motion", id: "motion-sound-captions", name: "声音节拍与字幕", action: "让字幕和旁白各自填补必要信息。", enabled: true },
  { roleId: "motion", id: "motion-polish", name: "定向视觉与动效润色", action: "压低分散注意的运动，保留能帮助定位的过渡。", enabled: true },
  { roleId: "motion", id: "motion-render-qc", name: "渲染交付与审查", action: "导出后核对首尾帧、字体、音轨与时长。", enabled: true },
];

// ---------------- 方法选择：折光词法 + IDF 简化移植 ----------------
function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  const wordRe = /[a-z0-9][a-z0-9_-]{1,}/g;
  let m: RegExpExecArray | null;
  while ((m = wordRe.exec(lower)) !== null) tokens.push(m[0]);
  const cjk = lower.replace(/[^一-鿿]/g, "");
  for (let i = 0; i + 1 < cjk.length; i += 1) tokens.push(cjk.slice(i, i + 2));
  return tokens;
}

export function selectRoleMethods(
  query: string,
  roleId: string,
  limit = 5,
  methods: RoleMethod[] = PRISM_ROLE_METHODS
): RoleMethod[] {
  const pool = methods.filter((x) => x.roleId === roleId && x.enabled);
  if (pool.length === 0 || limit <= 0) return [];
  const qTokens = Array.from(new Set(tokenize(query)));
  if (qTokens.length === 0) return pool.slice(0, limit);
  const docs = pool.map((x) => new Set(tokenize(`${x.name} ${x.action} ${x.id}`)));
  const df = new Map<string, number>();
  for (const tok of qTokens) {
    let n = 0;
    for (const d of docs) if (d.has(tok)) n += 1;
    df.set(tok, n);
  }
  const scored = pool.map((method, i) => {
    let score = 0;
    for (const tok of qTokens) {
      if (docs[i].has(tok)) {
        const idf = Math.log(1 + pool.length / (1 + (df.get(tok) ?? 0)));
        score += idf;
        if (method.name.includes(tok)) score += idf; // 名称命中加权
      }
    }
    return { method, score, i };
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  const hit = scored.filter((x) => x.score > 0);
  return (hit.length > 0 ? hit : scored).slice(0, limit).map((x) => x.method);
}

// ---------------- 防串号：作用域守卫 + 草稿作用域 + 防重复 ----------------
export type PrismScope =
  | { kind: "group"; groupId: string }
  | { kind: "direct"; providerId: string; uuid: string };

export function prismScopeKey(scope: PrismScope): string {
  return scope.kind === "group"
    ? `group:${scope.groupId}`
    : `direct:${scope.providerId}:${scope.uuid}`;
}

/** 草稿作用域 key：群按 gid、单聊按 provider:uuid，与现有 groupDrafts/cueDirectDrafts 对齐。 */
export function prismDraftKey(scope: PrismScope): string {
  return scope.kind === "group" ? scope.groupId : `${scope.providerId}:${scope.uuid}`;
}

export class ScopeGuard {
  private captured: PrismScope | null = null;
  capture(scope: PrismScope): string {
    this.captured = scope;
    return prismScopeKey(scope);
  }
  /** 发送前校验：当前激活作用域必须与捕获时一致，否则视为串号风险。 */
  verify(current: PrismScope | null): boolean {
    if (!this.captured || !current) return false;
    return prismScopeKey(this.captured) === prismScopeKey(current);
  }
  clear(): void {
    this.captured = null;
  }
}

export class ReplyState {
  private inFlight = new Set<string>();
  private lastSentAt = new Map<string, number>();
  /** 同作用域同内容在途/2 秒内重复触发直接拒绝（防连点重复发送）。 */
  tryBegin(scopeKey: string, content: string): string | null {
    const key = `${scopeKey}|${content.trim().slice(0, 200)}`;
    if (this.inFlight.has(key)) return null;
    const last = this.lastSentAt.get(key) ?? 0;
    if (Date.now() - last < 2000) return null;
    this.inFlight.add(key);
    return key;
  }
  end(key: string | null): void {
    if (!key) return;
    this.inFlight.delete(key);
    this.lastSentAt.set(key, Date.now());
  }
}

export const prismReplyState = new ReplyState();

// ---------------- 工具模板常量（与后端预置对齐，前端可一键填表） ----------------
export const PRISM_TOOL_TEMPLATES: ToolRegistryEntry[] = [
  { id: "tool-dreamina", name: "即梦 CLI (dreamina)", kind: "cli", command: "dreamina", argsTemplate: ["{{input}}"], url: "", workdir: null, env: {}, timeoutSecs: 600, enabled: true, note: "需登录/会员/积分，生成消耗积分" },
  { id: "tool-dreamina-canvas", name: "即梦画布 CLI (dreamina-canvas)", kind: "cli", command: "dreamina-canvas", argsTemplate: ["{{input}}"], url: "", workdir: null, env: {}, timeoutSecs: 600, enabled: true, note: "需登录/会员/积分" },
  { id: "tool-libtv", name: "LibTV CLI (libtv)", kind: "cli", command: "libtv", argsTemplate: ["{{input}}"], url: "", workdir: null, env: {}, timeoutSecs: 600, enabled: true, note: "需网页登录授权，生成消耗积分" },
  { id: "tool-jianying-mcp", name: "剪映 MCP（占位）", kind: "mcp_stdio", command: "", argsTemplate: [], url: "", workdir: null, env: {}, timeoutSecs: 120, enabled: false, note: "待填命令/地址；本地只有草稿技能无官方 MCP 配置" },
];

// ---------------- UI 暂存状态（编辑表单/测试结果，读 DOM 保存，不逐字 rerender） ----------------
export const prismUi = {
  templateEditorOpen: false,
  editingTemplateId: null as string | null,
  templateNotice: "",
  workOrderFilter: "all" as "all" | WorkOrderStatus,
  workOrderPositionFilter: "all" as string,
  editingToolId: null as string | null,
  toolFormOpen: false,
  toolNotice: "",
  toolTestInput: "",
  toolTestResults: {} as Record<string, RunRegistryToolResult>,
  toolTestingId: null as string | null,
  toolIoText: "",
  editingUpstreamId: null as string | null,
  upstreamFormOpen: false,
  upstreamNotice: "",
  busy: false,
};

export interface PrismCtx {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  callCommand(cmd: string, args?: Record<string, unknown>): Promise<boolean>;
  getState(): ManagerSnapshot | null;
  setState(s: ManagerSnapshot): void;
  rerender(): void;
  notice(msg: string): void;
  closeModal(): Promise<void>;
  setGroupsView(): void;
  isGroupEligible(state: ManagerSnapshot, acc: AccountRecord): boolean;
  saveMethodInjection(enabled: boolean): Promise<void>;
  openWorkOrders(): void;
}

const WORK_ORDER_STATUS_LABEL: Record<WorkOrderStatus, string> = {
  pending: "待处理",
  in_progress: "进行中",
  paused: "已暂停",
  done: "已完成",
  failed: "失败",
};

function fmtTime(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------------- 渲染：群聊创建弹窗模板区 ----------------
export function renderTeamTemplateSection(state: ManagerSnapshot, saving: boolean): string {
  const templates = effectiveTeamTemplates(state);
  const cards = templates
    .map((tpl) => {
      const roleText = tpl.roles.map((r) => `${r.name}·${r.title}`).join(" / ");
      return `
        <div class="skill-card">
          <div class="skill-card-head">
            <span class="skill-card-name">${prismEsc(tpl.name)}（${tpl.roles.length} 人 · ${prismEsc(tpl.workflowMode || "commander")}）</span>
            <div class="skill-card-ops">
              <button class="mini-btn primary-text" data-prism-tpl-create="${prismEsc(tpl.id)}" type="button" ${saving || prismUi.busy ? "disabled" : ""}>一键建群</button>
              <button class="mini-btn" data-prism-tpl-edit="${prismEsc(tpl.id)}" type="button" ${saving ? "disabled" : ""}>编辑</button>
              <button class="mini-btn danger-text" data-prism-tpl-delete="${prismEsc(tpl.id)}" type="button" ${saving ? "disabled" : ""}>删除</button>
            </div>
          </div>
          <div class="skill-card-desc">${prismEsc(roleText)}</div>
        </div>`;
    })
    .join("");
  const editing = prismUi.editingTemplateId
    ? templates.find((x) => x.id === prismUi.editingTemplateId)
    : undefined;
  const editor = prismUi.templateEditorOpen
    ? `
      <div class="skill-editor-box">
        <div class="skill-editor-title">${editing ? "编辑团队模板" : "新建团队模板"}</div>
        <input id="prism-tpl-name-input" class="modal-input" maxlength="32" placeholder="模板/群组名称" value="${prismEsc(editing?.name ?? "")}" />
        <select id="prism-tpl-mode-select" class="modal-input modal-select">
          ${["commander", "parallel", "review", "a2a_relay"]
            .map((m) => `<option value="${m}" ${(editing?.workflowMode ?? "commander") === m ? "selected" : ""}>${m}</option>`)
            .join("")}
        </select>
        <div class="preset-chips">
          ${PRISM_ROLES.map((r) => {
            const checked = editing ? editing.roles.some((x) => x.roleId === r.roleId) : r.roleId === "lead" || r.roleId === "audit";
            return `<label class="preset-chip" style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
              <input type="checkbox" data-prism-tpl-role="${prismEsc(r.roleId)}" ${checked ? "checked" : ""} />
              <span>${prismEsc(r.name)} · ${prismEsc(r.title)}</span></label>`;
          }).join("")}
        </div>
        <div class="skill-editor-actions">
          <button id="prism-tpl-cancel-btn" class="mini-btn" type="button">取消编辑</button>
          <button id="prism-tpl-save-btn" class="mini-btn primary-text" type="button">保存模板</button>
        </div>
      </div>`
    : "";
  return `
    <div class="modal-desc" style="margin-top:8px;">团队模板一键建群（按剩余额度给角色绑不同账号，绑不到的角色留空位并在群名明示，不阻断）</div>
    <div class="skills-list">${cards || `<div class="group-picker-empty">暂无团队模板</div>`}</div>
    ${prismUi.templateNotice ? `<div class="modal-hint">${prismEsc(prismUi.templateNotice)}</div>` : ""}
    <div class="skill-editor-actions">
      <button id="prism-tpl-new-btn" class="mini-btn primary-text" type="button" ${saving ? "disabled" : ""}>+ 新建模板</button>
    </div>
    ${editor}`;
}

// ---------------- 渲染：全局工单进度板 ----------------
export function renderWorkOrderBoard(state: ManagerSnapshot): string {
  const gate = teamGate(state);
  const orders = [...(state.workOrders ?? [])].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const counts = (s: WorkOrderStatus) => orders.filter((o) => o.status === s).length;
  const filter = prismUi.workOrderFilter;
  const posFilter = prismUi.workOrderPositionFilter;
  const shown = orders.filter(
    (o) =>
      (filter === "all" || o.status === filter) &&
      (posFilter === "all" || workOrderPositionId(state, o) === posFilter)
  );
  const posChips = [
    `<button class="mini-btn ${posFilter === "all" ? "primary-text" : ""}" data-prism-wo-position="all" type="button">全部岗位</button>`,
    ...effectiveTeamPositions(state).map(
      (pos) =>
        `<button class="mini-btn ${posFilter === pos.id ? "primary-text" : ""}" data-prism-wo-position="${prismEsc(pos.id)}" type="button">${prismEsc(pos.name)}</button>`
    ),
  ].join("");
  const groupName = (o: WorkOrder) =>
    o.sourceKind === "group"
      ? state.groupChats.find((g) => g.id === o.groupId)?.name ?? "群聊"
      : o.account
        ? state.accounts.find((a) => a.providerId === o.account!.providerId && a.uuid === o.account!.uuid)?.alias ?? "单聊"
        : "单聊";
  const chips = (["all", "pending", "in_progress", "paused", "done", "failed"] as const)
    .map((f) => {
      const label = f === "all" ? `全部 ${orders.length}` : `${WORK_ORDER_STATUS_LABEL[f]} ${counts(f)}`;
      return `<button class="mini-btn ${filter === f ? "primary-text" : ""}" data-prism-wo-filter="${f}" type="button">${label}</button>`;
    })
    .join("");
  const rows = shown
    .map((o) => {
      const ops: string[] = [];
      if (o.status === "in_progress" || o.status === "pending")
        ops.push(`<button class="mini-btn" data-prism-wo-status="paused" data-prism-wo-id="${prismEsc(o.id)}" type="button">暂停</button>`);
      if (o.status === "paused" || o.status === "failed")
        ops.push(`<button class="mini-btn primary-text" data-prism-wo-status="in_progress" data-prism-wo-id="${prismEsc(o.id)}" type="button">继续</button>`);
      if (o.status !== "done" && gate.canApprove)
        ops.push(`<button class="mini-btn primary-text" data-prism-wo-status="done" data-prism-wo-id="${prismEsc(o.id)}" type="button">审结</button>`);
      else if (o.status !== "done")
        ops.push(`<button class="mini-btn" data-prism-wo-status="done" data-prism-wo-id="${prismEsc(o.id)}" type="button">完成</button>`);
      return `
        <div class="skill-card">
          <div class="skill-card-head">
            <span class="skill-card-name">${prismEsc(o.title || o.content.slice(0, 40))}</span>
            <div class="skill-card-ops">${ops.join("")}</div>
          </div>
          <div class="skill-card-desc">${WORK_ORDER_STATUS_LABEL[o.status]} · ${o.sourceKind === "group" ? "群发" : "单发"} · ${prismEsc(groupName(o))}${(() => { const pid = workOrderPositionId(state, o); return pid ? ` · <span class="pr-position-tag">${prismEsc(teamPositionName(state, pid))}</span>` : ""; })()}${o.workflowMode ? ` · ${prismEsc(o.workflowMode)}` : ""} · ${fmtTime(o.updatedAtMs)}${o.lastError ? ` · ${prismEsc(o.lastError)}` : ""}</div>
          <div class="skill-card-desc">${prismEsc(o.content.slice(0, 160))}</div>
        </div>`;
    })
    .join("");
  return `
    <div class="mcp-section-box">
      <div class="mcp-section-title">全局工单进度（群发/单发自动建单，同内容在途自动去重）</div>
      <div class="wx-task-filter-row">${chips}</div>
      <div class="wx-task-filter-row">${posChips}</div>
      <div class="skills-list">${rows || `<div class="group-picker-empty">暂无工单，发一条群消息或单聊消息后自动出现</div>`}</div>
    </div>`;
}

// ---------------- 渲染：方法注入开关 + 群抽屉可见 ----------------
export function renderMethodInjectionRow(state: ManagerSnapshot): string {
  const enabled = state.settings.roleMethodInjectionEnabled !== false;
  const methods = effectiveRoleMethods(state);
  return `
    <div class="mcp-section-box">
      <div class="mcp-section-title">岗位方法注入（折光 ${methods.length} 项）</div>
      <label class="modal-check-row">
        <input type="checkbox" class="setting-checkbox" data-prism-method-toggle="1" ${enabled ? "checked" : ""} />
        <span>发送时按成员 [prism-role:x] 自动注入匹配的岗位方法（默认开）</span>
      </label>
    </div>`;
}

export function renderPrismDrawerInfo(state: ManagerSnapshot, group: GroupChatRecord): string {
  const methods = effectiveRoleMethods(state);
  const enabled = state.settings.roleMethodInjectionEnabled !== false;
  const rows = group.members
    .map((m) => {
      const role = group.memberRoles.find(
        (r) => r.member.providerId === m.providerId && r.member.uuid === m.uuid
      )?.role;
      const roleId = parsePrismRoleId(role);
      if (!roleId) return "";
      const n = methods.filter((x) => x.roleId === roleId && x.enabled).length;
      return `<div class="wx-drawer-kv"><span>${prismEsc(role ?? roleId)}</span><strong>${n} 项方法</strong></div>`;
    })
    .filter(Boolean)
    .join("");
  if (!rows) return "";
  return `
    <div class="wx-drawer-section-title">岗位方法注入</div>
    <div class="wx-drawer-card">
      ${rows}
      <label class="modal-check-row">
        <input type="checkbox" class="setting-checkbox" data-prism-method-toggle="1" ${enabled ? "checked" : ""} />
        <span>注入开关（${enabled ? "开" : "关"}）</span>
      </label>
      <button class="wx-drawer-btn" data-prism-open-workorders="1" type="button">全局工单进度</button>
    </div>`;
}

// ---------------- 渲染：工具注册表 ----------------
export function renderToolRegistryTab(state: ManagerSnapshot): string {
  const gate = teamGate(state);
  const canEdit = gate.canAdmin;
  const allTools = state.toolRegistry ?? [];
  const tools = allTools.filter((tool) => toolVisibleToSession(state, tool));
  const editing = canEdit && prismUi.editingToolId ? allTools.find((x) => x.id === prismUi.editingToolId) : undefined;
  const rows = tools
    .map((tool) => {
      const res = prismUi.toolTestResults[tool.id];
      const resHtml = res
        ? res.ok
          ? `<div class="mcp-test-ok">${prismEsc((res.output || "OK").slice(0, 600))}</div>`
          : `<div class="mcp-test-err">${prismEsc(res.error || "测试失败")}</div>`
        : "";
      return `
        <div class="skill-card ${tool.enabled ? "" : "disabled"}">
          <div class="skill-card-head">
            <span class="skill-card-name">${prismEsc(tool.name)} <span class="ext-cap-badge">${prismEsc(tool.kind)}</span>${tool.enabled ? "" : "（停用）"}</span>
            <div class="skill-card-ops">
              ${gate.canWrite ? `<button class="mini-btn" data-prism-tool-test="${prismEsc(tool.id)}" type="button" ${prismUi.toolTestingId === tool.id ? "disabled" : ""}>${prismUi.toolTestingId === tool.id ? "运行中..." : "测试运行"}</button>` : ""}
              ${canEdit ? `<button class="mini-btn" data-prism-tool-edit="${prismEsc(tool.id)}" type="button">编辑</button>
              <button class="mini-btn danger-text" data-prism-tool-delete="${prismEsc(tool.id)}" type="button">删除</button>` : ""}
            </div>
          </div>
          <div class="skill-card-desc">${prismEsc(tool.command || tool.url || "（未填命令/地址）")}${tool.argsTemplate.length ? ` ${prismEsc(tool.argsTemplate.join(" "))}` : ""}${tool.note ? ` · ${prismEsc(tool.note)}` : ""}</div>
          <div class="skill-card-desc">可用岗位：${(tool.allowedPositions ?? []).length
            ? (tool.allowedPositions ?? []).map((id) => `<span class="pr-position-tag">${prismEsc(teamPositionName(state, id))}</span>`).join(" ")
            : `<span class="pr-position-tag">全员</span>`}</div>
          ${resHtml}
        </div>`;
    })
    .join("");
  const form = canEdit && prismUi.toolFormOpen
    ? `
      <div class="skill-editor-box">
        <div class="skill-editor-title">${editing ? "编辑工具" : "新增工具"}</div>
        <input id="prism-tool-name" class="modal-input" maxlength="60" placeholder="名称" value="${prismEsc(editing?.name ?? "")}" />
        <select id="prism-tool-kind" class="modal-input modal-select">
          ${(["cli", "mcp_stdio", "mcp_http"] as ToolKind[])
            .map((k) => `<option value="${k}" ${(editing?.kind ?? "cli") === k ? "selected" : ""}>${k}</option>`)
            .join("")}
        </select>
        <input id="prism-tool-command" class="modal-input" placeholder="命令（cli / mcp_stdio，如 dreamina）" value="${prismEsc(editing?.command ?? "")}" />
        <input id="prism-tool-args" class="modal-input" placeholder="参数模板，逗号分隔，{{input}} 为输入占位" value="${prismEsc((editing?.argsTemplate ?? ["{{input}}"]).join(","))}" />
        <input id="prism-tool-url" class="modal-input" placeholder="URL（mcp_http）" value="${prismEsc(editing?.url ?? "")}" />
        <input id="prism-tool-workdir" class="modal-input" placeholder="工作目录（可选）" value="${prismEsc(editing?.workdir ?? "")}" />
        <textarea id="prism-tool-env" class="modal-textarea code" rows="2" placeholder='环境变量 JSON，如 {"KEY":"value"}'>${prismEsc(editing && Object.keys(editing.env).length ? JSON.stringify(editing.env) : "")}</textarea>
        <input id="prism-tool-timeout" class="modal-input" type="number" min="1" max="3600" value="${editing?.timeoutSecs ?? 120}" />
        <input id="prism-tool-note" class="modal-input" maxlength="200" placeholder="备注（登录/会员/积分等）" value="${prismEsc(editing?.note ?? "")}" />
        <div class="modal-desc">可用岗位（不勾=全员可用；勾选后仅这些岗位成员可见）</div>
        <div class="preset-chips">
          ${effectiveTeamPositions(state).map((pos) => `<label class="preset-chip" style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
            <input type="checkbox" data-prism-tool-position="${prismEsc(pos.id)}" ${(editing?.allowedPositions ?? []).includes(pos.id) ? "checked" : ""} />
            <span>${prismEsc(pos.name)}</span></label>`).join("")}
        </div>
        <label class="modal-check-row"><input id="prism-tool-enabled" type="checkbox" class="setting-checkbox" ${editing?.enabled === false ? "" : "checked"} /><span>启用</span></label>
        <div class="skill-editor-actions">
          <button id="prism-tool-cancel-btn" class="mini-btn" type="button">取消</button>
          <button id="prism-tool-save-btn" class="mini-btn primary-text" type="button">保存工具</button>
        </div>
      </div>`
    : "";
  return `
    ${canEdit ? renderMethodInjectionRow(state) : ""}
    <div class="mcp-section-box">
      <div class="mcp-section-title">工具注册表（CLI / MCP，测试运行走后端 run_registry_tool）${canEdit ? "" : " · 按你的岗位显示可用工具"}</div>
      ${canEdit ? `<div class="mcp-btn-row">
        <button id="prism-tool-new-btn" class="mini-btn primary" type="button">+ 新增工具</button>
        ${PRISM_TOOL_TEMPLATES.map((x) => `<button class="mini-btn" data-prism-tool-template="${prismEsc(x.id)}" type="button">模板：${prismEsc(x.name)}</button>`).join("")}
      </div>` : ""}
      ${gate.canWrite ? `<label class="modal-desc">测试输入（替换参数模板 {{input}}）</label>
      <input id="prism-tool-test-input" class="modal-input" placeholder="如 --help 或一段提示词" value="${prismEsc(prismUi.toolTestInput)}" />` : ""}
      <div class="skills-list">${rows || `<div class="group-picker-empty">${canEdit ? "暂无工具，可用上方模板一键添加（dreamina / dreamina-canvas / libtv / 剪映 MCP 占位）" : "暂无你的岗位可用的工具"}</div>`}</div>
      ${form}
      ${prismUi.toolNotice ? `<div class="modal-hint">${prismEsc(prismUi.toolNotice)}</div>` : ""}
      ${canEdit ? `<div class="skill-editor-box">
        <div class="skill-editor-title">导入 / 导出 JSON</div>
        <textarea id="prism-tool-io" class="modal-textarea code" rows="4" placeholder="导出结果或待导入的工具 JSON 数组">${prismEsc(prismUi.toolIoText)}</textarea>
        <div class="skill-editor-actions">
          <button id="prism-tool-export-btn" class="mini-btn" type="button">导出到文本框</button>
          <button id="prism-tool-import-btn" class="mini-btn primary-text" type="button">从文本框导入</button>
        </div>
      </div>` : ""}
    </div>`;
}

// ---------------- 渲染：网关上游 ----------------
export function renderGatewayUpstreams(state: ManagerSnapshot): string {
  const ups = state.gatewayUpstreams ?? [];
  const editing = prismUi.editingUpstreamId ? ups.find((x) => x.id === prismUi.editingUpstreamId) : undefined;
  const rows = ups
    .map(
      (u) => `
        <div class="skill-card ${u.enabled ? "" : "disabled"}">
          <div class="skill-card-head">
            <span class="skill-card-name">${prismEsc(u.name)}${u.enabled ? "" : "（停用）"}</span>
            <div class="skill-card-ops">
              <button class="mini-btn" data-prism-up-edit="${prismEsc(u.id)}" type="button">编辑</button>
              <button class="mini-btn danger-text" data-prism-up-delete="${prismEsc(u.id)}" type="button">删除</button>
            </div>
          </div>
          <div class="skill-card-desc">${prismEsc(u.baseUrl)} · 模型映射 ${Object.keys(u.modelMap).length} 项${Object.keys(u.modelMap).length ? `（${prismEsc(Object.entries(u.modelMap).map(([k, v]) => `${k}→${v}`).join("，"))}）` : ""}</div>
        </div>`
    )
    .join("");
  const form = prismUi.upstreamFormOpen
    ? `
      <div class="skill-editor-box">
        <div class="skill-editor-title">${editing ? "编辑上游" : "新增上游"}</div>
        <input id="prism-up-name" class="modal-input" maxlength="60" placeholder="名称" value="${prismEsc(editing?.name ?? "")}" />
        <input id="prism-up-base" class="modal-input" placeholder="Base URL，如 https://api.example.com/v1" value="${prismEsc(editing?.baseUrl ?? "")}" />
        <input id="prism-up-key" class="modal-input" type="password" placeholder="API Key" value="${prismEsc(editing?.apiKey ?? "")}" />
        <textarea id="prism-up-modelmap" class="modal-textarea code" rows="3" placeholder='模型映射 JSON，如 {"muse-pool":"gpt-4o"}'>${prismEsc(editing && Object.keys(editing.modelMap).length ? JSON.stringify(editing.modelMap, null, 2) : "")}</textarea>
        <label class="modal-check-row"><input id="prism-up-enabled" type="checkbox" class="setting-checkbox" ${editing?.enabled === false ? "" : "checked"} /><span>启用</span></label>
        <div class="skill-editor-actions">
          <button id="prism-up-cancel-btn" class="mini-btn" type="button">取消</button>
          <button id="prism-up-save-btn" class="mini-btn primary-text" type="button">保存上游</button>
        </div>
      </div>`
    : "";
  return `
    <div class="mcp-section-box">
      <div class="mcp-section-title">网关上游（OpenAI 兼容转发，/v1/models 列模型映射，chat 按映射转发到启用上游）</div>
      <div class="mcp-btn-row"><button id="prism-up-new-btn" class="mini-btn primary" type="button">+ 新增上游</button></div>
      <div class="skills-list">${rows || `<div class="group-picker-empty">暂无上游，添加后网关可按模型映射转发</div>`}</div>
      ${form}
      ${prismUi.upstreamNotice ? `<div class="modal-hint">${prismEsc(prismUi.upstreamNotice)}</div>` : ""}
    </div>`;
}

// ---------------- 一键建群 ----------------
async function createGroupFromTemplate(ctx: PrismCtx, tpl: TeamTemplate): Promise<void> {
  const state = ctx.getState();
  if (!state || prismUi.busy) return;
  prismUi.busy = true;
  prismUi.templateNotice = "";
  ctx.rerender();
  try {
    // 按剩余额度排序（quotaPercent 越小余量越多，未知按 50），不同角色绑不同账号
    const eligible = state.accounts
      .filter((a) => ctx.isGroupEligible(state, a))
      .sort((a, b) => (a.quotaPercent ?? 50) - (b.quotaPercent ?? 50));
    const extMembers: AccountKey[] = (state.externalAgents ?? []).map((e) => ({
      providerId: e.kind === "openai_api" ? "api" : "cli",
      uuid: e.id,
    }));
    const pool: AccountKey[] = [
      ...eligible.map((a) => ({ providerId: a.providerId, uuid: a.uuid })),
      ...extMembers,
    ];
    const bound: Array<{ slot: TeamRoleSlot; member: AccountKey }> = [];
    const unbound: TeamRoleSlot[] = [];
    tpl.roles.forEach((slot, i) => {
      if (i < pool.length) bound.push({ slot, member: pool[i] });
      else unbound.push(slot);
    });
    if (bound.length === 0) {
      prismUi.templateNotice = "没有可用账号（需已登录且可入群），未建群。先登录账号或添加 API/CLI 成员。";
      return;
    }
    const suffix = unbound.length ? `（缺${unbound.map((r) => r.name).join("、")}）` : "";
    const name = `${tpl.name}${suffix}`.slice(0, 32);
    const beforeIds = new Set(state.groupChats.map((g) => g.id));
    ctx.setGroupsView();
    const ok = await ctx.callCommand("create_group_chat", {
      name,
      members: bound.map((b) => b.member),
    });
    if (!ok) {
      prismUi.templateNotice = "建群失败，见弹窗错误提示。";
      return;
    }
    const after = ctx.getState();
    const group =
      after?.groupChats.find((g) => !beforeIds.has(g.id)) ??
      after?.groupChats.find((g) => g.id === after.activeGroupId);
    if (!group) {
      prismUi.templateNotice = "群已创建但未定位到新群，角色绑定未写入，请在群设置里手动配置。";
      await ctx.closeModal();
      return;
    }
    await ctx.callCommand("update_group_knowledge", {
      groupId: group.id,
      sharedContext: group.sharedContext ?? "",
      sharedSkills: group.sharedSkills ?? [],
      memberRoles: bound.map((b) => ({
        member: b.member,
        role: prismRoleLabel(b.slot),
        cueAgentUid: null,
        workNote: "",
        workNoteUpdatedAtMs: 0,
      })),
    });
    const commander = bound.find((b) => b.slot.roleId === "lead")?.member ?? bound[0].member;
    await ctx.callCommand("update_group_workflow", {
      groupId: group.id,
      workflowMode: tpl.workflowMode || "commander",
      maxRelayHops: 2,
      commander,
    });
    await ctx.closeModal();
    ctx.notice(
      unbound.length
        ? `已建群「${name}」，${unbound.map((r) => `${r.name}·${r.title}`).join("、")} 暂无账号绑定（留空位）`
        : `已建群「${name}」，${bound.length} 个角色已绑账号，指挥官为林岚绑定账号`
    );
  } finally {
    prismUi.busy = false;
    ctx.rerender();
  }
}

// ---------------- 事件绑定（main.ts bindEvents 内调用一次） ----------------
function val(id: string): string {
  return document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id)?.value ?? "";
}
function checked(id: string): boolean {
  return document.querySelector<HTMLInputElement>(id)?.checked ?? false;
}
function parseJsonRecord(text: string): Record<string, string> | null {
  const t = text.trim();
  if (!t) return {};
  try {
    const parsed = JSON.parse(t) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) out[k] = String(v);
    return out;
  } catch {
    return null;
  }
}

export function bindPrismEvents(ctx: PrismCtx): void {
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tpl-create]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const state = ctx.getState();
      const tpl = state ? effectiveTeamTemplates(state).find((x) => x.id === btn.dataset.prismTplCreate) : undefined;
      if (tpl) void createGroupFromTemplate(ctx, tpl);
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tpl-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      prismUi.editingTemplateId = btn.dataset.prismTplEdit ?? null;
      prismUi.templateEditorOpen = true;
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tpl-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prismTplDelete;
      if (!id) return;
      await ctx.callCommand("delete_team_template", { id });
      prismUi.templateNotice = "模板已删除（若为内置默认且后端未落库，刷新后可能恢复默认四组）。";
      ctx.rerender();
    });
  });
  document.querySelector("#prism-tpl-new-btn")?.addEventListener("click", () => {
    prismUi.editingTemplateId = null;
    prismUi.templateEditorOpen = true;
    ctx.rerender();
  });
  document.querySelector("#prism-tpl-cancel-btn")?.addEventListener("click", () => {
    prismUi.templateEditorOpen = false;
    prismUi.editingTemplateId = null;
    ctx.rerender();
  });
  document.querySelector("#prism-tpl-save-btn")?.addEventListener("click", async () => {
    const name = val("#prism-tpl-name-input").trim();
    const roleIds = Array.from(
      document.querySelectorAll<HTMLInputElement>("[data-prism-tpl-role]:checked")
    ).map((x) => x.dataset.prismTplRole ?? "");
    if (!name || roleIds.length === 0) {
      prismUi.templateNotice = "请填模板名称并至少勾选一个角色。";
      ctx.rerender();
      return;
    }
    const now = Date.now();
    const state = ctx.getState();
    const existing = state
      ? effectiveTeamTemplates(state).find((x) => x.id === prismUi.editingTemplateId)
      : undefined;
    const template: TeamTemplate = {
      id: existing?.id ?? `prism-tpl-${now.toString(36)}`,
      name,
      roles: slots(roleIds),
      workflowMode: val("#prism-tpl-mode-select") || "commander",
      createdAtMs: existing?.createdAtMs || now,
      updatedAtMs: now,
    };
    const ok = await ctx.callCommand("save_team_template", { template });
    prismUi.templateNotice = ok ? `模板「${name}」已保存。` : "模板保存失败，见提示。";
    if (ok) {
      prismUi.templateEditorOpen = false;
      prismUi.editingTemplateId = null;
    }
    ctx.rerender();
  });

  // 工单板
  document.querySelectorAll<HTMLButtonElement>("[data-prism-wo-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      prismUi.workOrderFilter = (btn.dataset.prismWoFilter as typeof prismUi.workOrderFilter) ?? "all";
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-wo-position]").forEach((btn) => {
    btn.addEventListener("click", () => {
      prismUi.workOrderPositionFilter = btn.dataset.prismWoPosition ?? "all";
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-wo-status]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prismWoId;
      const status = btn.dataset.prismWoStatus as WorkOrderStatus | undefined;
      if (!id || !status) return;
      await ctx.callCommand("set_work_order_status", { id, status });
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLElement>("[data-prism-open-workorders]").forEach((btn) => {
    btn.addEventListener("click", () => ctx.openWorkOrders());
  });
  document.querySelector("#prism-open-workorders-btn")?.addEventListener("click", () => ctx.openWorkOrders());

  // 方法注入开关（抽屉 + 工具页共用）
  document.querySelectorAll<HTMLInputElement>("[data-prism-method-toggle]").forEach((cb) => {
    cb.addEventListener("change", () => {
      void ctx.saveMethodInjection(cb.checked);
    });
  });

  // 工具注册表
  document.querySelector("#prism-tool-new-btn")?.addEventListener("click", () => {
    prismUi.editingToolId = null;
    prismUi.toolFormOpen = true;
    ctx.rerender();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tool-template]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tpl = PRISM_TOOL_TEMPLATES.find((x) => x.id === btn.dataset.prismToolTemplate);
      if (!tpl) return;
      const ok = await ctx.callCommand("save_tool_registry_entry", { entry: { ...tpl } });
      prismUi.toolNotice = ok ? `已添加模板工具「${tpl.name}」${tpl.note ? `（${tpl.note}）` : ""}` : "添加失败，见提示。";
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tool-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      prismUi.editingToolId = btn.dataset.prismToolEdit ?? null;
      prismUi.toolFormOpen = true;
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tool-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prismToolDelete;
      if (!id) return;
      await ctx.callCommand("delete_tool_registry_entry", { id });
      if (prismUi.editingToolId === id) {
        prismUi.editingToolId = null;
        prismUi.toolFormOpen = false;
      }
      ctx.rerender();
    });
  });
  document.querySelector("#prism-tool-cancel-btn")?.addEventListener("click", () => {
    prismUi.toolFormOpen = false;
    prismUi.editingToolId = null;
    ctx.rerender();
  });
  document.querySelector("#prism-tool-save-btn")?.addEventListener("click", async () => {
    const name = val("#prism-tool-name").trim();
    if (!name) {
      prismUi.toolNotice = "请填工具名称。";
      ctx.rerender();
      return;
    }
    const env = parseJsonRecord(val("#prism-tool-env"));
    if (env === null) {
      prismUi.toolNotice = "环境变量 JSON 格式不对，未保存。";
      ctx.rerender();
      return;
    }
    const entry: ToolRegistryEntry = {
      id: prismUi.editingToolId ?? `tool-${Date.now().toString(36)}`,
      name,
      kind: (val("#prism-tool-kind") as ToolKind) || "cli",
      command: val("#prism-tool-command").trim(),
      argsTemplate: val("#prism-tool-args").split(",").map((x) => x.trim()).filter(Boolean),
      url: val("#prism-tool-url").trim(),
      workdir: val("#prism-tool-workdir").trim() || null,
      env,
      timeoutSecs: Math.max(1, Math.min(3600, Number(val("#prism-tool-timeout")) || 120)),
      enabled: checked("#prism-tool-enabled"),
      note: val("#prism-tool-note").trim(),
      allowedPositions: Array.from(
        document.querySelectorAll<HTMLInputElement>("[data-prism-tool-position]:checked")
      ).map((x) => x.dataset.prismToolPosition ?? "").filter(Boolean),
    };
    const ok = await ctx.callCommand("save_tool_registry_entry", { entry });
    prismUi.toolNotice = ok ? `工具「${name}」已保存。` : "工具保存失败，见提示。";
    if (ok) {
      prismUi.toolFormOpen = false;
      prismUi.editingToolId = null;
    }
    ctx.rerender();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-tool-test]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prismToolTest;
      if (!id || prismUi.toolTestingId) return;
      prismUi.toolTestInput = val("#prism-tool-test-input");
      prismUi.toolTestingId = id;
      ctx.rerender();
      try {
        prismUi.toolTestResults[id] = await ctx.invoke<RunRegistryToolResult>("run_registry_tool", {
          id,
          input: prismUi.toolTestInput,
        });
      } catch (err) {
        prismUi.toolTestResults[id] = { ok: false, output: "", error: String(err) };
      } finally {
        prismUi.toolTestingId = null;
        ctx.rerender();
      }
    });
  });
  document.querySelector("#prism-tool-export-btn")?.addEventListener("click", () => {
    const state = ctx.getState();
    prismUi.toolIoText = JSON.stringify(state?.toolRegistry ?? [], null, 2);
    prismUi.toolNotice = "已导出到文本框，可复制保存。";
    ctx.rerender();
  });
  document.querySelector("#prism-tool-import-btn")?.addEventListener("click", async () => {
    prismUi.toolIoText = val("#prism-tool-io");
    let list: ToolRegistryEntry[] = [];
    try {
      const parsed = JSON.parse(prismUi.toolIoText) as unknown;
      if (!Array.isArray(parsed)) throw new Error("not array");
      list = parsed as ToolRegistryEntry[];
    } catch {
      prismUi.toolNotice = "导入 JSON 不是工具数组，未导入。";
      ctx.rerender();
      return;
    }
    let okCount = 0;
    for (const entry of list) {
      if (entry && typeof entry.name === "string" && entry.name.trim()) {
        const normalized: ToolRegistryEntry = {
          id: entry.id || `tool-${Date.now().toString(36)}-${okCount}`,
          name: entry.name,
          kind: entry.kind || "cli",
          command: entry.command || "",
          argsTemplate: Array.isArray(entry.argsTemplate) ? entry.argsTemplate : [],
          url: entry.url || "",
          workdir: entry.workdir ?? null,
          env: entry.env && typeof entry.env === "object" ? entry.env : {},
          timeoutSecs: Number(entry.timeoutSecs) || 120,
          enabled: entry.enabled !== false,
          note: entry.note || "",
        };
        if (await ctx.callCommand("save_tool_registry_entry", { entry: normalized })) okCount += 1;
      }
    }
    prismUi.toolNotice = `导入完成：${okCount}/${list.length} 项已保存。`;
    ctx.rerender();
  });

  // 网关上游
  document.querySelector("#prism-up-new-btn")?.addEventListener("click", () => {
    prismUi.editingUpstreamId = null;
    prismUi.upstreamFormOpen = true;
    ctx.rerender();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-up-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      prismUi.editingUpstreamId = btn.dataset.prismUpEdit ?? null;
      prismUi.upstreamFormOpen = true;
      ctx.rerender();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-prism-up-delete]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.prismUpDelete;
      if (!id) return;
      await ctx.callCommand("delete_gateway_upstream", { id });
      if (prismUi.editingUpstreamId === id) {
        prismUi.editingUpstreamId = null;
        prismUi.upstreamFormOpen = false;
      }
      ctx.rerender();
    });
  });
  document.querySelector("#prism-up-cancel-btn")?.addEventListener("click", () => {
    prismUi.upstreamFormOpen = false;
    prismUi.editingUpstreamId = null;
    ctx.rerender();
  });
  document.querySelector("#prism-up-save-btn")?.addEventListener("click", async () => {
    const name = val("#prism-up-name").trim();
    const baseUrl = val("#prism-up-base").trim();
    if (!name || !baseUrl) {
      prismUi.upstreamNotice = "请填上游名称与 Base URL。";
      ctx.rerender();
      return;
    }
    const modelMap = parseJsonRecord(val("#prism-up-modelmap"));
    if (modelMap === null) {
      prismUi.upstreamNotice = "模型映射 JSON 格式不对，未保存。";
      ctx.rerender();
      return;
    }
    const upstream: GatewayUpstream = {
      id: prismUi.editingUpstreamId ?? `upstream-${Date.now().toString(36)}`,
      name,
      baseUrl,
      apiKey: val("#prism-up-key").trim(),
      modelMap,
      enabled: checked("#prism-up-enabled"),
    };
    const ok = await ctx.callCommand("save_gateway_upstream", { upstream });
    prismUi.upstreamNotice = ok ? `上游「${name}」已保存。` : "上游保存失败，见提示。";
    if (ok) {
      prismUi.upstreamFormOpen = false;
      prismUi.editingUpstreamId = null;
    }
    ctx.rerender();
  });
}
