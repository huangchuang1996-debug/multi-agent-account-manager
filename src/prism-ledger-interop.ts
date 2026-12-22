// Type-only ledger contracts mirrored from F04/G02 so H07 can preserve their
// optional storage fields without merging either feature implementation.
export type RankSample={
  city:string;district:string;platform:string;category:string;board:string;
  nativeId:string;shop:string;brand:string;cardKind:string;scene:string;benchKind:string;
  day:string;captured:string;reviewed:boolean;detailChecked:boolean;definition:string;
  rank:number|null;heat:number|null;stars:number|null;reviews:number|null;saves:number|null;checkins:number|null;
  packageName:string;price:number|null;ad:string;proof:string;
};

export type CompetitorSurface="first-card"|"expanded-branch"|"detail";
export type CompetitorScope={
  businessDistrict:string;category:string;benchmark:string;branchId:string;
};
export type CompetitorListDetail={
  consistent:boolean|null;listEvidenceRef:string;detailEvidenceRef:string;discrepancyNote?:string;
};
export type CompetitorRanking={
  region:string;listName:string;rank:number|null;surface:CompetitorSurface;
};
export type CompetitorInteractions={
  likes:number|null;collections:number|null;comments:number|null;shares:number|null;
};
export type CompetitorMetrics={
  heat:number|null;starRating:number|null;collections:number|null;checkIns:number|null;
  reviews:number|null;packagePrice:number|null;interactions:CompetitorInteractions;
};
export type CompetitorWork={
  id:string;format:"视频"|"图文";title:string;publishedAt:number|null;
};
export type CompetitorSample=CompetitorScope&{
  platform:"点评"|"美团"|"抖音"|"小红书";
  operatorSeat:string;accessPath:"direct-usb"|"usb-relay";
  surface:CompetitorSurface;collapsedBranch:boolean;
  listDetail:CompetitorListDetail;ranking:CompetitorRanking|null;metrics:CompetitorMetrics;
  adMarked:boolean|null;work:CompetitorWork|null;candidate:boolean;
  capturedAt:number;sourceLabel:string;observedAt:number;evidenceRef:string;timeEvidenceRef:string;
};
export type CompetitorReview={
  id:string;reviewerSeat:string;verdict:"pass"|"fail";reviewedAt:number;
  scope:CompetitorScope;evidenceRefs:string[];sameStoreEvidenceRef:string;note?:string;
};
