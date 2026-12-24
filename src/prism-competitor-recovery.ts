type Check = (value: unknown) => boolean;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const id: Check = (value) => typeof value === "string" && !!value.trim();
const text: Check = (value) => typeof value === "string";
const flag: Check = (value) => typeof value === "boolean";
const integer: Check = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const optional = (test: Check): Check => (value) => value === undefined || test(value);
const list = (test: Check): Check => (value) => Array.isArray(value) && value.every(test);
const one = (...values: string[]): Check => (value) => id(value) && values.includes(String(value));
const fields = (spec: Record<string, Check>): Check => (value) => record(value) &&
  Object.keys(value).every((key) => Object.hasOwn(spec, key)) &&
  Object.entries(spec).every(([key, test]) => test(value[key]));

const finiteNumber: Check = (value) => typeof value === "number" && Number.isFinite(value);
const numberOrNull: Check = (value) => value === null || finiteNumber(value);
const integerOrNull: Check = (value) => value === null || integer(value);
const positiveIntegerOrNull: Check = (value) => value === null || (integer(value) && Number(value) > 0);
const localEvidenceId: Check = (value) => id(value) && typeof value === "string" && /^[\w][\w.-]{1,63}$/.test(value);
const emptyOrLocalEvidenceId: Check = (value) => value === "" || localEvidenceId(value);
const competitorScope = {
  businessDistrict: id,
  category: id,
  benchmark: id,
  branchId: id,
};
const competitorSurface = one("first-card", "expanded-branch", "detail");

export const competitorSampleRecord = fields({
  platform: one("点评", "美团", "抖音", "小红书"),
  operatorSeat: one("05"),
  accessPath: one("direct-usb"),
  ...competitorScope,
  surface: competitorSurface,
  collapsedBranch: flag,
  listDetail: fields({
    consistent: (value) => value === null || flag(value),
    listEvidenceRef: emptyOrLocalEvidenceId,
    detailEvidenceRef: emptyOrLocalEvidenceId,
    discrepancyNote: optional(text),
  }),
  ranking: (value) => value === null || fields({
    region: id,
    listName: id,
    rank: positiveIntegerOrNull,
    surface: competitorSurface,
  })(value),
  metrics: fields({
    heat: integerOrNull,
    starRating: numberOrNull,
    collections: integerOrNull,
    checkIns: integerOrNull,
    reviews: integerOrNull,
    packagePrice: numberOrNull,
    interactions: fields({
      likes: integerOrNull,
      collections: integerOrNull,
      comments: integerOrNull,
      shares: integerOrNull,
    }),
  }),
  adMarked: (value) => value === null || flag(value),
  work: (value) => value === null || fields({
    id,
    format: one("视频", "图文"),
    title: id,
    publishedAt: positiveIntegerOrNull,
  })(value),
  candidate: flag,
  capturedAt: (value) => integer(value) && Number(value) > 0,
  sourceLabel: id,
  observedAt: (value) => integer(value) && Number(value) > 0,
  evidenceRef: localEvidenceId,
  timeEvidenceRef: localEvidenceId,
  city: optional(id),
  searchTerm: optional(id),
});

export const competitorReviewRecord = fields({
  id,
  reviewerSeat: one("03"),
  verdict: one("pass", "fail"),
  reviewedAt: (value) => integer(value) && Number(value) > 0,
  scope: fields(competitorScope),
  evidenceRefs: list(localEvidenceId),
  sameStoreEvidenceRef: localEvidenceId,
  note: optional(text),
});
