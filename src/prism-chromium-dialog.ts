// E03: 区分 Chromium 外部唤起、站内升级、授权、业务整改和未知。
// 仅确定的取消进入候选。无最新画面、已被人接管、未知类别都停。
// 仅模拟已授权窗口的取消及交还。未知、敏感、身份验证、扩权必须停，不绕过审批。

export type DialogKind =
  | "chromium_external"
  | "in_site_upgrade"
  | "authorization"
  | "business_rectify"
  | "unknown";

export type DialogView = {
  kind: DialogKind;
  title: string;
  buttons: string[];
  latestFrame: boolean;
  humanTakeover: boolean;
  authorizedWindow: boolean;
  sensitive: boolean;
  identityCheck: boolean;
  privilegeExpand: boolean;
};

export type DialogDecision =
  | { action: "stop"; reason: string; candidate: false; bypassApproval: false }
  | { action: "candidate_cancel"; reason: string; candidate: true; bypassApproval: false }
  | { action: "simulate_cancel_handback"; reason: string; candidate: true; bypassApproval: false };

export function classifyChromiumDialog(raw: { title?: string; buttons?: string[]; hint?: string }): DialogKind {
  const text = `${raw.title ?? ""} ${raw.hint ?? ""} ${(raw.buttons ?? []).join(" ")}`.toLowerCase();
  if (/xdg-open|external protocol|打开外部|外部应用|intent:/.test(text)) return "chromium_external";
  if (/升级|update available|新版本|upgrade/.test(text)) return "in_site_upgrade";
  if (/授权|authorize|permission|允许访问/.test(text)) return "authorization";
  if (/整改|违规|下架|rectify/.test(text)) return "business_rectify";
  return "unknown";
}

export function gateDesktopDialogAction(args: {
  dialogTitle?: string;
  dialogButtons?: string[];
  latestFrame?: boolean;
  humanTakeover?: boolean;
  authorizedWindow?: boolean;
  sensitive?: boolean;
  identityCheck?: boolean;
  privilegeExpand?: boolean;
}): DialogDecision | { action: "pass"; reason: string; candidate: false; bypassApproval: false } {
  if (!args.dialogTitle) {
    return { action: "pass", reason: "无对话框元数据，不拦截普通点击", candidate: false, bypassApproval: false };
  }
  const kind = classifyChromiumDialog({ title: args.dialogTitle, buttons: args.dialogButtons });
  return decideDialogAction({
    kind,
    title: args.dialogTitle,
    buttons: args.dialogButtons ?? [],
    latestFrame: args.latestFrame === true,
    humanTakeover: args.humanTakeover === true,
    authorizedWindow: args.authorizedWindow === true,
    sensitive: args.sensitive === true,
    identityCheck: args.identityCheck === true,
    privilegeExpand: args.privilegeExpand === true,
  });
}

export function decideDialogAction(view: DialogView): DialogDecision {
  if (!view.latestFrame) {
    return { action: "stop", reason: "无最新画面，停止", candidate: false, bypassApproval: false };
  }
  if (view.humanTakeover) {
    return { action: "stop", reason: "已被人接管，停止", candidate: false, bypassApproval: false };
  }
  if (view.kind === "unknown") {
    return { action: "stop", reason: "未知类别，停止", candidate: false, bypassApproval: false };
  }
  if (view.sensitive || view.identityCheck || view.privilegeExpand) {
    return { action: "stop", reason: "敏感、身份验证或扩权必须停", candidate: false, bypassApproval: false };
  }
  if (view.kind !== "chromium_external") {
    return { action: "stop", reason: "非外部唤起不进入取消候选", candidate: false, bypassApproval: false };
  }
  const cancel = view.buttons.find((button) => button === "取消" || button.toLowerCase() === "cancel");
  if (!cancel) {
    return { action: "stop", reason: "取消按钮不确定，停止", candidate: false, bypassApproval: false };
  }
  if (!view.authorizedWindow) {
    return { action: "candidate_cancel", reason: "确定取消可入候选，窗口未授权不得模拟交还", candidate: true, bypassApproval: false };
  }
  return {
    action: "simulate_cancel_handback",
    reason: "已授权窗口仅模拟取消并交还",
    candidate: true,
    bypassApproval: false,
  };
}
