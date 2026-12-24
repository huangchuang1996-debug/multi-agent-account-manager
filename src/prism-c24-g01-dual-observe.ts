// C24-G01: when backend view_only_running stays None, dual-end proof must come
// from the authorized observation source and stay bound to the current task.
// Local 084 controller process must never be treated as Lenovo view-only proof.

import { G07_HOSTS } from "./prism-g07-collect-session.ts";

export type C24BackendProjection = {
  deviceId?: string | null;
  running?: boolean;
  controlRunning?: boolean;
  viewOnlyRunning?: boolean | null;
  viewerControl?: boolean;
};

export type C24FormalProjection = {
  schema?: string;
  taskId?: string;
  deviceId?: string;
  controllerHost?: string;
  viewerHost?: string;
  dualChannel?: string;
  controllerFrame?: { host?: string; taskId?: string; frameVersion?: number; at?: number; fake?: boolean };
  viewerFrame?: { host?: string; taskId?: string; frameVersion?: number; at?: number; fake?: boolean };
};

export type C24DualObserveBind = {
  viewOnlyUnknown: true;
  fabricatedViewOnly: boolean;
  dualEndBound: boolean;
  taskBound: boolean;
  reasons: string[];
};

const FORMAL_SCHEMA = "prism-h04-dual-projection-observation-v1";

function asFormal(raw: unknown): C24FormalProjection | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as C24FormalProjection;
}

function frameFresh(
  frame: C24FormalProjection["controllerFrame"],
  taskId: string,
  host: string,
  now: number,
) {
  if (!frame || frame.fake) return false;
  if (frame.host !== host || frame.taskId !== taskId) return false;
  if (!Number.isSafeInteger(frame.frameVersion) || Number(frame.frameVersion) <= 0) return false;
  if (!Number.isSafeInteger(frame.at) || now - Number(frame.at) > 5_000) return false;
  return true;
}

export function bindC24DualEndObservation(args: {
  now: number;
  taskId: string;
  deviceId: string;
  backend?: C24BackendProjection | null;
  formal?: unknown;
}): C24DualObserveBind {
  const reasons: string[] = [];
  const backend = args.backend ?? null;
  const fabricatedViewOnly = backend?.viewOnlyRunning === true || backend?.viewOnlyRunning === false;
  if (fabricatedViewOnly) {
    reasons.push("本机把只看端运行态写成布尔值，属于伪造；view_only_running 必须保持未知");
  }
  if (backend?.viewerControl === true) {
    reasons.push("Lenovo 只看端不得带控制");
  }
  if (backend?.deviceId && args.deviceId && backend.deviceId !== args.deviceId) {
    reasons.push("后端投映设备与当前设备不一致");
  }

  const formal = asFormal(args.formal);
  if (!formal) reasons.push("缺正式授权观察源，不能把 view_only_running 未知当成双端已接通");
  if (formal && formal.schema !== FORMAL_SCHEMA) reasons.push("正式观察源 schema 不符");
  if (formal && formal.taskId !== args.taskId) reasons.push("正式观察源任务与当前采集任务不一致");
  if (formal && args.deviceId && formal.deviceId !== args.deviceId) reasons.push("正式观察源设备与当前设备不一致");
  if (formal && (formal.controllerHost !== G07_HOSTS.controller || formal.viewerHost !== G07_HOSTS.viewer)) {
    reasons.push("正式观察源主机边界不符");
  }
  if (formal && formal.dualChannel !== "authorized-intranet" && formal.dualChannel !== "os-native-cast") {
    reasons.push("缺可信双端通道");
  }
  const controllerOk = formal ? frameFresh(formal.controllerFrame, args.taskId, G07_HOSTS.controller, args.now) : false;
  const viewerOk = formal ? frameFresh(formal.viewerFrame, args.taskId, G07_HOSTS.viewer, args.now) : false;
  if (formal && (!controllerOk || !viewerOk)) reasons.push("正式观察源缺少绑定当前任务的双端新帧");
  if (
    formal?.controllerFrame && formal.viewerFrame
    && formal.controllerFrame.frameVersion !== formal.viewerFrame.frameVersion
  ) {
    reasons.push("双端帧版本不一致");
  }

  const taskBound = !!formal && formal.taskId === args.taskId && (!args.deviceId || formal.deviceId === args.deviceId);
  const dualEndBound = reasons.length === 0 && taskBound && controllerOk && viewerOk && !fabricatedViewOnly;
  return {
    viewOnlyUnknown: true,
    fabricatedViewOnly,
    dualEndBound,
    taskBound,
    reasons: [...new Set(reasons)],
  };
}
