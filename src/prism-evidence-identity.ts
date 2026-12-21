// 交付证据身份分类：区分 Bot 实收 / API 代答 / 网页代答 / 飞书原件回读。
// 合规基线：禁止静默用别的模型冒名代答——每条交付必须标注来源身份类别，
// 业务入账只认 bot-confirmed 与 feishu-original；代答降级为参考并明示。
// 身份规则：gork(04旧别名)/Grok网页/Grok Bot/Grok 模型分开登记；
// 同账号多 Bot 不算独立主审。

export type EvidenceKind = "bot-confirmed"|"api-reply"|"web-relay"|"feishu-original"|"unknown";
export type LedgerGrade = "ledger"|"reference"|"rejected";

export interface Identity {
  id:string; seat:string; kind:EvidenceKind; platform:string;
  appId?:string; accountId?:string;
}
export function identityRegistry(){
  const map=new Map<string,Identity>();
  return {
    register(id:Identity){
      if(!id.id||!id.seat||!id.kind||!id.platform)throw new Error("身份要素不全拒绝登记(identity incomplete)");
      if((id.kind==="bot-confirmed"||id.kind==="api-reply"||id.kind==="web-relay")&&!id.accountId)
        throw new Error("缺accountId，身份要素不全拒绝登记");
      map.set(id.id,{...id});
    },
    lookup(id:string){ return map.get(id)??null; },
  };
}
export function ledgerGrade(ev:{kind:EvidenceKind|null|undefined}):LedgerGrade{
  if(!ev||!ev.kind||ev.kind==="unknown")return "rejected";
  if(ev.kind==="bot-confirmed"||ev.kind==="feishu-original")return "ledger";
  return "reference";
}
export function reviewIndependence(pair:{
  deliverer:{appId?:string;accountId?:string};
  reviewer:{appId?:string;accountId?:string};
}):{independent:boolean;reason:string}{
  const d=pair.deliverer, r=pair.reviewer;
  if(!d.appId||!r.appId)return {independent:false,reason:"身份要素缺失，无法证明独立(not independent)"};
  if(d.appId===r.appId)
    return {independent:false,reason: d.accountId===r.accountId
      ? "同一应用同一账号=同一实体，复核不独立(not independent)"
      : "同一应用多Bot不算独立主审(not independent)"};
  return {independent:true,reason:"不同应用不同账号，独立成立"};
}
