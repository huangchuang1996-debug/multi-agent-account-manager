import type { H48ApprovalContract, ManagerSnapshot } from "./types";

export type H48ApprovalInvoke = <T>(
  cmd: string,
  args?: Record<string, unknown>,
) => Promise<T>;

export const H48_APPROVAL_COMMANDS = {
  setWorkOrderApprovalScope: "set_work_order_approval_scope",
  upsertApprovalGrant: "upsert_approval_grant",
  revokeApprovalGrant: "revoke_approval_grant",
  handoffApprovalGrant: "handoff_approval_grant",
  completeApprovalGrant: "complete_approval_grant",
} as const;

/**
 * Runtime wrapper for the H48-B contract. H48-C/mainline should pass their
 * existing Tauri invoke function here and must not derive authorization from
 * page text or model output. Backend commands independently enforce the
 * admin/manager-webview boundary, trusted work-order metadata and the
 * no-publish rule.
 */
export function createH48ApprovalContract(
  invoke: H48ApprovalInvoke,
): H48ApprovalContract {
  return {
    setWorkOrderApprovalScope: (args) =>
      invoke<ManagerSnapshot>(H48_APPROVAL_COMMANDS.setWorkOrderApprovalScope, args),
    upsertApprovalGrant: (args) =>
      invoke<ManagerSnapshot>(H48_APPROVAL_COMMANDS.upsertApprovalGrant, args),
    revokeApprovalGrant: (args) =>
      invoke<ManagerSnapshot>(H48_APPROVAL_COMMANDS.revokeApprovalGrant, args),
    handoffApprovalGrant: (args) =>
      invoke<ManagerSnapshot>(H48_APPROVAL_COMMANDS.handoffApprovalGrant, args),
    completeApprovalGrant: (args) =>
      invoke<ManagerSnapshot>(H48_APPROVAL_COMMANDS.completeApprovalGrant, args),
  };
}
