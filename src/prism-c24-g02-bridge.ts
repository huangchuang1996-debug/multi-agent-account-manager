import type { Ledger } from "./prism-business-data";
import { businessDay } from "./prism-business-collector";
import type { RankChange, RankSample } from "./prism-business-history";
import {
  competitorHandoffEvidence,
  competitorReviewedPass,
  type CompetitorReview,
  type CompetitorSample,
} from "./prism-mobile-competitor";

export type CompetitorOpportunity = {
  status: "ready" | "pending_review" | "single_day" | "expired" | "blocked";
  city: string;
  district: string;
  branchId: string;
  platform: string;
  searchTerm: string;
  source: string;
  proof: string;
  audience: string;
  falsify: string;
  capturedAt: number;
  day: string;
  title: string;
  suggestion: string;
  evidence: string;
};

const HOTSPOT_TTL_MS = 7 * 86400000;
const show = (value: number | null | undefined) => value == null ? "—" : String(value);
const cityOf = (sample: CompetitorSample) => sample.city || sample.ranking?.region || "";
const searchOf = (sample: CompetitorSample) => sample.searchTerm || "";
const cardKindOf = (sample: CompetitorSample) =>
  sample.adMarked === true ? "推广位" : sample.collapsedBranch ? "折叠店" : sample.surface === "first-card" ? "主卡" : "同品牌多店";
const stamp = (ms: number) => new Date(ms + 8 * 3600000).toISOString().replace(/\.\d{3}Z$/, "+08:00");
const hasOriginal = (sample: CompetitorSample) =>
  !!sample.evidenceRef && !!sample.timeEvidenceRef && /^[\w][\w.-]{1,63}$/.test(sample.evidenceRef);
const detailChecked = (sample: CompetitorSample) => {
  if (sample.platform === "点评" || sample.platform === "美团") return sample.listDetail.consistent === true;
  return sample.listDetail.consistent !== false;
};
const sampleKey = (sample: CompetitorSample) => [
  sample.platform, sample.branchId, sample.work?.id || "branch", sample.surface,
  sample.collapsedBranch ? "collapsed" : "visible", sample.evidenceRef,
].join("/");
const branchKey = (sample: CompetitorSample) => [sample.platform, sample.branchId, sample.businessDistrict].join("/");

export function uniqueCompetitorSamples(samples: CompetitorSample[]) {
  const seen = new Set<string>();
  const rows: CompetitorSample[] = [];
  for (const sample of samples) {
    const key = sampleKey(sample);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(sample);
  }
  return rows;
}

export function lateCompetitorSamples(samples: CompetitorSample[]) {
  const latest = new Map<string, CompetitorSample>();
  const late: CompetitorSample[] = [];
  for (const sample of uniqueCompetitorSamples(samples)) {
    const key = branchKey(sample);
    const prev = latest.get(key);
    if (prev && sample.capturedAt < prev.capturedAt && businessDay(sample.capturedAt) < businessDay(prev.capturedAt)) {
      late.push(sample);
    }
    if (!prev || sample.capturedAt > prev.capturedAt) latest.set(key, sample);
  }
  return late;
}

export function competitorSamplesToRankRows(samples: CompetitorSample[], reviews: CompetitorReview[]): RankSample[] {
  return uniqueCompetitorSamples(samples).flatMap((sample) => {
    if (!sample.ranking || !sample.branchId || !hasOriginal(sample)) return [];
    const city = cityOf(sample);
    if (!city) return [];
    const captured = stamp(sample.capturedAt);
    const day = businessDay(sample.capturedAt);
    if (captured.slice(0, 10) !== day) return [];
    return [{
      city,
      district: sample.businessDistrict,
      platform: sample.platform,
      category: sample.category,
      board: sample.ranking.listName,
      nativeId: sample.branchId,
      shop: sample.benchmark,
      brand: sample.benchmark,
      cardKind: cardKindOf(sample),
      scene: sample.category,
      benchKind: "同商圈",
      day,
      captured,
      reviewed: competitorReviewedPass(sample, reviews),
      detailChecked: detailChecked(sample),
      definition: "05公开榜V1",
      rank: sample.ranking.rank,
      heat: sample.metrics.heat,
      stars: sample.metrics.starRating,
      reviews: sample.metrics.reviews,
      saves: sample.metrics.collections,
      checkins: sample.metrics.checkIns,
      packageName: "",
      price: sample.metrics.packagePrice,
      ad: sample.adMarked == null ? "未知" : sample.adMarked ? "是" : "否",
      proof: sample.evidenceRef,
    } satisfies RankSample];
  });
}

export function mergeCompetitorRankRows(csv: RankSample[], derived: RankSample[]) {
  const seen = new Set(csv.map((row) => [row.city, row.district, row.platform, row.board, row.nativeId, row.day, row.proof].join("/")));
  return [...csv, ...derived.filter((row) => !seen.has([row.city, row.district, row.platform, row.board, row.nativeId, row.day, row.proof].join("/")))];
}

function pushChange(changes: RankChange[], sample: CompetitorSample, kind: string, detail: string, prevProof = "") {
  changes.push({
    city: cityOf(sample),
    district: sample.businessDistrict,
    platform: sample.platform,
    category: sample.category,
    board: sample.ranking?.listName || "",
    cardKind: cardKindOf(sample),
    nativeId: sample.branchId,
    shop: sample.benchmark,
    benchKind: "同商圈",
    kind,
    day: businessDay(sample.capturedAt),
    detail,
    proof: sample.evidenceRef || "缺原件",
    prevProof,
  });
}

export function competitorGuardChanges(samples: CompetitorSample[], reviews: CompetitorReview[]): RankChange[] {
  const unique = uniqueCompetitorSamples(samples);
  const changes: RankChange[] = [];
  if (unique.length < samples.length) {
    const sample = unique[0] || samples[0];
    if (sample) pushChange(changes, sample, "重复", `同一证据样本重复 ${samples.length - unique.length} 条，已按原件去重`);
  }
  for (const sample of samples) {
    if (!hasOriginal(sample)) pushChange(changes, sample, "缺原件", "缺样本原件或时间出处，不进入正式排行、热点和选题");
  }
  for (const sample of lateCompetitorSamples(samples)) {
    pushChange(changes, sample, "迟到", "跨日迟到样本按采集时间归位，不改写已形成的后日结论");
  }
  const byBranch = new Map<string, CompetitorSample[]>();
  for (const sample of unique) {
    const list = byBranch.get(branchKey(sample)) ?? [];
    list.push(sample);
    byBranch.set(branchKey(sample), list);
  }
  for (const list of byBranch.values()) {
    const ordered = list.slice().sort((a, b) => a.capturedAt - b.capturedAt);
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1], cur = ordered[i];
      const prevBoard = prev.ranking?.listName || "";
      const curBoard = cur.ranking?.listName || "";
      if (prevBoard && curBoard && prevBoard !== curBoard) {
        pushChange(changes, cur, "换榜", `榜单 ${prevBoard} → ${curBoard}，跨榜名次不做升降`, prev.evidenceRef);
      }
      if (prev.metrics.packagePrice == null || cur.metrics.packagePrice == null) {
        pushChange(changes, cur, "缺价", "套餐价格缺数留空，不做价格升降，不以零补齐", prev.evidenceRef);
      }
    }
  }
  const names = new Map<string, Set<string>>();
  for (const sample of unique) {
    const key = [sample.platform, sample.businessDistrict, sample.benchmark].join("/");
    const set = names.get(key) ?? new Set<string>();
    set.add(sample.branchId);
    names.set(key, set);
  }
  for (const [key, ids] of names) {
    if (ids.size < 2) continue;
    const [platform, district, benchmark] = key.split("/");
    const sample = unique.find((row) => row.platform === platform && row.businessDistrict === district && row.benchmark === benchmark)!;
    pushChange(changes, sample, "同名分列", `同名竞品按原生分店ID分列：${[...ids].sort().join(" / ")}，不得合并`);
  }
  void reviews;
  return changes;
}

export function competitorHotspots(samples: CompetitorSample[], reviews: CompetitorReview[], now = Date.now()) {
  const usable = uniqueCompetitorSamples(samples).filter((sample) => hasOriginal(sample) && competitorReviewedPass(sample, reviews));
  const groups = new Map<string, CompetitorSample[]>();
  for (const sample of usable) {
    const key = [sample.platform, sample.branchId, sample.businessDistrict, sample.ranking?.listName || ""].join("/");
    const list = groups.get(key) ?? [];
    list.push(sample);
    groups.set(key, list);
  }
  return [...groups.values()].map((list) => {
    const ordered = list.slice().sort((a, b) => a.capturedAt - b.capturedAt);
    const days = [...new Set(ordered.map((sample) => businessDay(sample.capturedAt)))];
    const last = ordered.at(-1)!;
    const first = ordered[0];
    const expired = now - last.capturedAt > HOTSPOT_TTL_MS;
    const heatUp = first.metrics.heat != null && last.metrics.heat != null && last.metrics.heat > first.metrics.heat;
    const rankUp = first.ranking?.rank != null && last.ranking?.rank != null && last.ranking.rank < first.ranking.rank
      && (first.ranking.listName === last.ranking.listName);
    let status: CompetitorOpportunity["status"] = "blocked";
    if (days.length < 2) status = "single_day";
    else if (expired) status = "expired";
    else if (heatUp || rankUp) status = "ready";
    return { sample: last, days: days.length, status, heatUp, rankUp, expired };
  });
}

export function competitorOpportunities(d: Ledger, now = Date.now()): CompetitorOpportunity[] {
  const samples = d.competitorSamples ?? [];
  const reviews = d.competitorReviews ?? [];
  const pending = uniqueCompetitorSamples(samples).filter((sample) => hasOriginal(sample) && !competitorReviewedPass(sample, reviews));
  const spots = competitorHotspots(samples, reviews, now);
  const rows: CompetitorOpportunity[] = spots.map(({ sample, days, status }) => {
    const review = reviews.find((item) => item.verdict === "pass" && item.scope.branchId === sample.branchId);
    const evidence = review ? competitorHandoffEvidence(sample, review) : competitorHandoffEvidence(sample, {
      id: "未复核", reviewerSeat: "03", verdict: "fail", reviewedAt: sample.capturedAt, scope: sample,
      evidenceRefs: [sample.evidenceRef], sameStoreEvidenceRef: sample.evidenceRef,
    });
    const suggestion = status === "ready"
      ? `01可读：${sample.platform} ${sample.benchmark} 跨 ${days} 日出现可复核上升，先核原件再决定是否选题`
      : status === "single_day"
        ? "仅单日观察，不得当作热点或选题结论"
        : status === "expired"
          ? "热点已过期，需 05 补采后再交 03"
          : "尚未形成可交接机会";
    return {
      status,
      city: cityOf(sample) || "留空",
      district: sample.businessDistrict,
      branchId: sample.branchId,
      platform: sample.platform,
      searchTerm: searchOf(sample) || "留空",
      source: sample.sourceLabel,
      proof: sample.evidenceRef,
      audience: `${sample.businessDistrict}检索「${searchOf(sample) || sample.category}」的到店比较人群`,
      falsify: "若次日同城同商圈同榜同店名次回到原位，则本次升降不成立；若仅单日热度升高，不得判为热点；缺价不得推断套餐优势；缺原件或 03 未通过则整条机会作废",
      capturedAt: sample.capturedAt,
      day: businessDay(sample.capturedAt),
      title: `${sample.platform} · ${sample.benchmark} · ${status}`,
      suggestion,
      evidence,
    };
  });
  for (const sample of pending) {
    rows.push({
      status: "pending_review",
      city: cityOf(sample) || "留空",
      district: sample.businessDistrict,
      branchId: sample.branchId,
      platform: sample.platform,
      searchTerm: searchOf(sample) || "留空",
      source: sample.sourceLabel,
      proof: sample.evidenceRef,
      audience: `${sample.businessDistrict}检索「${searchOf(sample) || sample.category}」的到店比较人群`,
      falsify: "03 未独立复核通过前，不得把该样本交给 01 当机会",
      capturedAt: sample.capturedAt,
      day: businessDay(sample.capturedAt),
      title: `${sample.platform} · ${sample.benchmark} · pending_review`,
      suggestion: "待 03 同店复核，01 暂不可读为可用机会",
      evidence: competitorHandoffEvidence(sample, {
        id: "未复核", reviewerSeat: "03", verdict: "fail", reviewedAt: sample.capturedAt, scope: sample,
        evidenceRefs: [sample.evidenceRef], sameStoreEvidenceRef: sample.evidenceRef,
      }),
    });
  }
  return rows;
}

const esc = (value: unknown) => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&#39;");

export function renderCompetitorBridge(d: Ledger, now = Date.now()) {
  const samples = d.competitorSamples ?? [];
  const reviews = d.competitorReviews ?? [];
  if (!samples.length) return "<small>尚无 05 真机样本可接入分店榜、异动、热点和选题交接。</small>";
  const ranks = competitorSamplesToRankRows(samples, reviews);
  const guards = competitorGuardChanges(samples, reviews);
  const opportunities = competitorOpportunities(d, now);
  const ready = opportunities.filter((row) => row.status === "ready");
  return `<section class="pr-c24-g02-bridge">
    <h4>05 样本接入分店榜、异动、热点与选题</h4>
    <p>可对照榜样本 ${ranks.length} 条 · 防错 ${guards.length} 条 · 01可读机会 ${ready.length} 条。同名分店按原生ID分列，缺价留空，单日不判热点，过期热点不交接。</p>
    ${guards.length ? `<details open><summary>防错记录</summary>${guards.slice(0, 40).map((change) =>
      `<p>${esc([change.day, change.kind, change.shop, change.nativeId, change.detail, "原件 " + change.proof].join(" · "))}</p>`).join("")}</details>` : ""}
    ${opportunities.length ? `<details open><summary>01 可读机会与依据</summary>${opportunities.map((row) =>
      `<article><b>${esc(row.title)}</b><p>${esc(row.suggestion)}</p><p>${esc(row.evidence)}</p></article>`).join("")}</details>` : ""}
  </section>`;
}

export { show };
