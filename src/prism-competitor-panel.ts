import {
  competitorTopicHandoff,
  describeCompetitorSample,
  type CompetitorImport,
} from "./prism-mobile-competitor";
import { renderCompetitorBridge } from "./prism-c24-g02-bridge";
import type { Ledger } from "./prism-business-data";

const esc = (value: unknown) => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&#39;");
const form = (name: string, body: string, action: string) =>
  `<form data-biz-form="${esc(name)}" autocomplete="off">${body}<button type="submit" class="pr-btn ghost">${esc(action)}</button></form>`;
const platformOrder = ["点评", "美团", "抖音", "小红书"];

export function renderMobileCompetitorPanel(
  d: Ledger,
  write: boolean,
  preview: CompetitorImport | null,
): string {
  const samples = d.competitorSamples ?? [];
  const reviews = d.competitorReviews ?? [];
  const handoff = competitorTopicHandoff(samples, reviews);
  const ready = new Set(handoff.rows.map((row) => row.sampleIndex));
  const previewHtml = preview ? `<div class="biz-competitor-preview">
    <h4>待导入 · ${esc(preview.deviceLabel)} · ${preview.samples.length} 条</h4>
    ${preview.warnings.map((item) => `<p role="status">${esc(item)}</p>`).join("")}
    <div class="biz-scroll">${preview.samples.map((sample) => `<p>${esc(describeCompetitorSample(sample))}</p>`).join("")}</div>
    ${form("confirmMobileCompetitor", '<label><input name="confirmed" type="checkbox" required>已核对设备链、公开页范围、同店范围和缺值留空</label>', "确认导入样本")}
  </div>` : "";
  const importer = write ? `<details ${preview ? "open" : ""}><summary>导入 05 真机样本包</summary>
    <p>仅接受 schema <code>huawei-competitor-mobile-v1</code> 的 JSON。样本必须带华为 Mate50 RS、05、operatorSeat=05 与 accessPath=direct-usb、公开页只读动作、当前帧、本地证据、时间出处和会话终止证明；USB relay 或他人操作只能算协助路径，不能冒充 05 自主真机样本。锁屏、息屏、用户收回或断线后的证据不得补写。点评/美团列表与详情不一致、首卡套用折叠分店榜、跨店混入或远程 URL 证据均拒绝。</p>
    ${form("mobileCompetitor", '<label>05 样本包 JSON<input name="file" type="file" accept=".json,application/json" required></label>', "校验并预览")}
    ${previewHtml}
    <details><summary>03 同店复核交接</summary>
      <p>复核 JSON 字段：id、reviewerSeat、verdict、reviewedAt、scope、evidenceRefs、sameStoreEvidenceRef、note。仅 reviewerSeat 为 03 且 pass 后，正式样本才可供 01/04 选题；失败或无复核只保留待核状态。</p>
      ${form("reviewCompetitor", '<label class="biz-wide">03 复核 JSON<textarea name="review" rows="6" maxlength="20000" required spellcheck="false"></textarea></label>', "核验收储复核")}
    </details>
  </details>` : `<p>当前身份只读，可查看已核样本；导入和复核需写入权限。</p>`;
  const rows = samples.slice()
    .map((sample, index) => ({ sample, index }))
    .sort((a, b) => platformOrder.indexOf(a.sample.platform) - platformOrder.indexOf(b.sample.platform) || a.sample.capturedAt - b.sample.capturedAt);
  const body = rows.length ? rows.map(({ sample, index }) => {
    const state = sample.candidate ? "候选 · 缺作品编号" : ready.has(index) ? "03已复核 · 可供01/04" : "待03同店复核";
    const action = write && ready.has(index)
      ? `<button type="button" class="pr-btn ghost" data-competitor-think="${index}">带证据供 01/04 选题</button>`
      : "";
    return `<article><b>${esc(sample.platform)} · ${esc(sample.benchmark)} · ${esc(state)}</b>
      <p>${esc(describeCompetitorSample(sample))}</p>${action}</article>`;
  }).join("") : "<p>尚未导入经验证的 05 真机竞品样本。缺值只显示为空，不以零补齐。</p>";
  return `<details class="pr-mobile-competitor" ${samples.length || preview ? "open" : ""}><summary>05 华为真机四平台竞品 · ${samples.length} 样本 · ${reviews.length} 复核 · 可交接 ${handoff.rows.length}</summary>
    <p>覆盖点评、美团、抖音、小红书；只读公开页授权，不登录、不绕锁屏、不绕息屏、不断线重放。首卡和折叠分店分列，缺值留空。</p>
    ${importer}${body}
    ${renderCompetitorBridge(d)}
  </details>`;
}
