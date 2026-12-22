// E02: 动作绑定当前画面版本，仅公开页面，核对返回变化。
// 仅测试数据：不读屏、不传隐私页、断线不重放。

export type PageKind = "public" | "privacy" | "unknown";

export type FrameState = {
  frameVersion: number;
  pageKind: PageKind;
  pageId: string;
  connected: boolean;
  lastActionId?: string;
};

export type FrameAction = {
  actionId: string;
  frameVersion: number;
  kind: "click" | "type" | "scroll";
  target: string;
};

export type FrameResult =
  | { status: "rejected"; reason: string; replay: false; transmit: boolean }
  | { status: "accepted"; reason: string; replay: false; transmit: true; next: FrameState };

export function applyFrameAction(state: FrameState, action: FrameAction, returned?: FrameState): FrameResult {
  if (!state.connected) {
    return { status: "rejected", reason: "断线不重放", replay: false, transmit: false };
  }
  if (state.pageKind !== "public") {
    return { status: "rejected", reason: "隐私或未知页面停传", replay: false, transmit: false };
  }
  if (action.frameVersion !== state.frameVersion) {
    return { status: "rejected", reason: "旧帧点击被拒", replay: false, transmit: true };
  }
  if (state.lastActionId && state.lastActionId === action.actionId) {
    return { status: "rejected", reason: "同一动作不重放", replay: false, transmit: true };
  }
  if (!returned) {
    return { status: "rejected", reason: "缺少返回画面，不能确认变化", replay: false, transmit: true };
  }
  if (returned.pageKind !== "public") {
    return { status: "rejected", reason: "返回进入隐私页面，停传", replay: false, transmit: false };
  }
  if (returned.frameVersion <= state.frameVersion) {
    return { status: "rejected", reason: "返回画面版本未前进", replay: false, transmit: true };
  }
  if (returned.pageId === state.pageId && returned.frameVersion === state.frameVersion) {
    return { status: "rejected", reason: "返回画面无变化", replay: false, transmit: true };
  }
  return {
    status: "accepted",
    reason: "当前公开帧已执行并核对返回变化",
    replay: false,
    transmit: true,
    next: { ...returned, lastActionId: action.actionId, connected: true },
  };
}

export function disconnectFrame(state: FrameState): FrameState {
  return { ...state, connected: false };
}

export function gateDesktopFrameAction(args: {
  frameVersion?: number;
  currentFrameVersion?: number;
  pageKind?: PageKind;
  connected?: boolean;
  actionId?: string;
  target?: string;
}): FrameResult | { status: "pass"; reason: string; replay: false; transmit: true } {
  if (args.frameVersion === undefined) {
    return { status: "pass", reason: "无画面版本，不拦截普通点击", replay: false, transmit: true };
  }
  return applyFrameAction(
    {
      frameVersion: args.currentFrameVersion ?? -1,
      pageKind: args.pageKind ?? "unknown",
      pageId: "device-frame",
      connected: args.connected !== false,
    },
    {
      actionId: args.actionId ?? "desktop-click",
      frameVersion: args.frameVersion,
      kind: "click",
      target: args.target ?? "mouse",
    },
    {
      frameVersion: (args.currentFrameVersion ?? -1) + 1,
      pageKind: args.pageKind ?? "unknown",
      pageId: "device-frame-next",
      connected: true,
    },
  );
}
