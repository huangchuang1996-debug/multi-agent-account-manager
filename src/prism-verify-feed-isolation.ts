// 1742C 回收 C01 panel-isolation：核验喂数端口的生产/虚构隔离转换层。
// 纯转换模块——不 import 面板与消费层，输入输出均为 H49VerifyFeedPorts 同构
// 鸭子类型，主线可在 verifyFeedPorts 接线处一行套用（差异补丁对接）。
//
// 隔离纪律（继承 C01 语义，适配三路只读端口）：
//   · 虚构端口只能由 createFictionalPort 产生（WeakSet 成员不可伪造）。
//   · 生产守护 guardProductionPorts：任何虚构端口 → 构造即拒；
//     生产输出携带模拟标记（simulated/simulatedOnly 真值、source 含模拟词
//     或中文「模拟/虚构/假数据」）→ 该源抛错——消费层如实显示「读取失败」，
//     绝不产通过类标注；无端口保持缺失，消费层「未接入」同样不得标通过。
//   · 预览守护 guardPreviewPorts：仅接受虚构端口（非虚构构造即拒）；
//     输出强制注入 simulated 标记——预览数据永远只进「模拟」展示位。
//   · createVerifyFeedGuard 模式开关：production/preview 双槽隔离，
//     切模式递增 epoch，在途回包经 isCurrent 快照校验——迟到结果丢弃，
//     正式槽只写生产非模拟结果，预览槽与正式槽互不污染。

export type VerifyPort = () => unknown | Promise<unknown>;

export interface VerifyFeedPortsShape {
  feishu?: VerifyPort;
  reviews?: VerifyPort;
  takeovers?: VerifyPort;
}

const fictionalPorts = new WeakSet<object>();

/** 虚构端口出厂函数——只有经此注册的函数才被识别为虚构端口。 */
export function createFictionalPort<T extends VerifyPort>(handler: T): T {
  if (typeof handler !== "function") throw new TypeError("handler must be a function");
  fictionalPorts.add(handler);
  return handler;
}

export function isFictionalPort(fn: unknown): boolean {
  return typeof fn === "function" && fictionalPorts.has(fn as object);
}

const SIMULATION_SOURCE_TOKENS = new Set([
  "simulate", "simulated", "simulation",
  "mock", "mocked", "mocks",
  "fixture", "fixtures", "fake", "stub",
]);
const SIMULATION_SOURCE_CJK = /模拟|虚构|假数据/;

export function isSimulationSource(source: unknown): boolean {
  if (typeof source !== "string") return false;
  if (SIMULATION_SOURCE_CJK.test(source)) return true;
  return source
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((token) => SIMULATION_SOURCE_TOKENS.has(token));
}

// H51C1：深层扫描——嵌套数组/对象内 simulated 真值（如 rows[].simulated:true）、
// 任意层级 source/sourceKind 命中模拟词（evidence.source="mock-readback"）
// 均计标记。深度限制 6 层 + 循环引用保护；只认键名不做字段值全文扫描。
const SIM_SCAN_KEYS = new Set(["source", "sourcekind"]);
function scanDeep(value: unknown, depth: number, seen: Set<object>): boolean {
  if (depth > 6 || value === null || typeof value !== "object") return false;
  if (seen.has(value as object)) return false;
  seen.add(value as object);
  if (Array.isArray(value)) return value.some((item) => scanDeep(item, depth + 1, seen));
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    const lk = key.toLowerCase();
    if ((lk === "simulated" || lk === "simulatedonly") && v !== undefined && v !== null && v !== false) return true;
    if (SIM_SCAN_KEYS.has(lk) && typeof v === "string" && isSimulationSource(v)) return true;
    if (v !== null && typeof v === "object" && scanDeep(v, depth + 1, seen)) return true;
  }
  return false;
}

/** 深层模拟标记检测：任意层级标志位真值或 source 命中即视为已标记。 */
export function carriesSimulationMarker(data: unknown): boolean {
  if (data === null || typeof data !== "object") return false;
  return scanDeep(data, 0, new Set());
}

const PORT_NAMES = ["feishu", "reviews", "takeovers"] as const;

/**
 * 生产守护：构造时虚构端口即拒（port-kind-mismatch）；
 * 运行时输出带模拟标记即抛——消费层显示读取失败，绝不标通过。
 */
export function guardProductionPorts<P extends VerifyFeedPortsShape>(ports: P): P {
  const out: VerifyFeedPortsShape = {};
  for (const name of PORT_NAMES) {
    const port = ports[name];
    if (port === undefined) continue;
    if (isFictionalPort(port)) {
      throw new Error(`port-kind-mismatch: 虚构端口不得进入生产链路（${name}）`);
    }
    if (typeof port !== "function") {
      throw new Error(`invalid-port: ${name} 端口必须是函数`);
    }
    out[name] = async () => {
      const raw = await port();
      if (carriesSimulationMarker(raw)) {
        throw new Error(`production-source-simulated: ${name} 生产源携带模拟标记`);
      }
      return raw;
    };
  }
  return out as P;
}

/**
 * 预览守护：仅接受虚构端口；输出强制注入 simulated 标记，
 * 预览数据在消费层/面板永远只进「模拟·」展示位，不进正式判绿。
 */
export function guardPreviewPorts<P extends VerifyFeedPortsShape>(ports: P): P {
  const out: VerifyFeedPortsShape = {};
  for (const name of PORT_NAMES) {
    const port = ports[name];
    if (port === undefined) continue;
    if (!isFictionalPort(port)) {
      throw new Error(`port-kind-mismatch: 预览链路只接受虚构端口（${name}）`);
    }
    out[name] = async () => {
      const raw = await port();
      if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
        return {...(raw as Record<string, unknown>), simulated: true};
      }
      return raw;
    };
  }
  return out as P;
}

export type VerifyFeedMode = "production" | "preview";

export interface VerifyFeedGuardOptions<P extends VerifyFeedPortsShape> {
  productionPorts?: P;
  previewPorts?: P;
  allowPreview?: boolean;
}

export interface VerifyFeedGuardState<P extends VerifyFeedPortsShape> {
  mode: VerifyFeedMode;
  epoch: number;
  hasProductionPorts: boolean;
  canEnterPreview: boolean;
  ports?: P;
}

/**
 * 模式开关：生产/预览双槽。ports() 按当前模式产出守护后端口；
 * isCurrent(token) 供消费方校验在途回包（切模式后迟到结果丢弃）。
 * 无端口时 hasProductionPorts=false——消费层「未接入」，绝不标通过。
 */
export function createVerifyFeedGuard<P extends VerifyFeedPortsShape>(options: VerifyFeedGuardOptions<P>) {
  const allowPreview = options.allowPreview === true;
  let mode: VerifyFeedMode = "production";
  let epoch = 0;

  const production = options.productionPorts ? guardProductionPorts(options.productionPorts) : undefined;
  const preview = options.previewPorts ? guardPreviewPorts(options.previewPorts) : undefined;

  function enterPreview(): boolean {
    if (!allowPreview || preview === undefined) return false;
    if (mode !== "preview") {
      mode = "preview";
      epoch += 1;
    }
    return true;
  }

  function exitPreview(): void {
    if (mode === "preview") {
      mode = "production";
      epoch += 1;
    }
  }

  function ports(): P | undefined {
    return mode === "preview" ? preview : production;
  }

  /** 在途令牌：调用时锁定 mode+epoch；回包后 isCurrent(token) 为假即丢弃。 */
  function token(): {mode: VerifyFeedMode; epoch: number} {
    return {mode, epoch};
  }

  function isCurrent(t: {mode: VerifyFeedMode; epoch: number}): boolean {
    return t.mode === mode && t.epoch === epoch;
  }

  function getState(): VerifyFeedGuardState<P> {
    return {
      mode,
      epoch,
      hasProductionPorts: production !== undefined,
      canEnterPreview: allowPreview && preview !== undefined,
      ports: ports(),
    };
  }

  return Object.freeze({enterPreview, exitPreview, ports, token, isCurrent, getState});
}
