// 05 云手机与抖音/小红书采集接口的隔离适配层（契约级）。
// 现阶段仅做隔离适配验证：不装 APK、不授权读屏、不接外部服务。
// 结构按 musedive-android 参考分四段：启动→接入→操作→回执，分开记录。
// 与 02 云电脑 merchant-web 路径互不共用身份要素：手机端用设备序列号与
// 平台账号主页唯一身份（抖音号/小红书号），不用商户选择器全名。

export type MobileBoot = {deviceSerial:string; model:string; seat:string; at:number};
export type MobileAttach = {deviceSerial:string; at:number; controlChannel:string};
import { applyFrameAction, type FrameState } from "./prism-mobile-frame.js";

export type MobileAct = {type:"act"; at:number; action:string; frameVersion?:number; currentFrameVersion?:number; pageKind?:FrameState["pageKind"]; pageId?:string; connected?:boolean};
export type MobileReceipt = {type:"receipt"; at:number; evidenceRef:string};
export type MobileStep = MobileAct|MobileReceipt;

export type MobileScope = {
  deviceSerial:string; seat:string; store:string; platform:string;
  accountAlias:string; businessDay:string;
};
export type MobileEvidence = MobileScope & {
  pageIdentity:string; metric:string; value:number|null;
  capturedAt:number; evidenceRef:string;
  // 竞品作品级:平台+原生作品编号;无编号为候选按evidenceRef区分不计正式榜
  workKey?:string;
  candidate?:boolean;
};

const id=(v:unknown):v is string=>typeof v==="string"&&!!v.trim();
const validMs=(at:number,now:number)=>Number.isSafeInteger(at)&&at>0&&at<=now;

export function mobileCollectStage(kind:"boot",v:MobileBoot):{status:"ok"|"rejected";reason?:string};
export function mobileCollectStage(kind:"attach",v:MobileAttach):{status:"ok"|"rejected";reason?:string};
export function mobileCollectStage(kind:string,v:{deviceSerial?:string;at?:number}){
  if(kind==="boot")return id(v.deviceSerial)?{status:"ok"}:{status:"rejected",reason:"设备序列号缺失"};
  if(kind==="attach")return id(v.deviceSerial)?{status:"ok"}:{status:"rejected",reason:"接入缺设备"};
  return {status:"rejected",reason:"未知阶段"};
}

// 四段必须按序：boot/attach 为前置段，act 必须至少一次，receipt 必须在 act 之后。
export function mobileCollectSequence(prelude:{status:string}[],...steps:MobileStep[]){
  return mobileCollectSequenceWithLease(null, 0, {serial:"", connected:true, locked:false}, prelude, ...steps);
}

export function mobileCollectSequenceWithLease(
  lease: DeviceLease | null,
  now: number,
  observed: {serial:string; connected:boolean; locked:boolean},
  prelude:{status:string}[],
  ...steps: MobileStep[]
){
  if (lease) {
    const held = reclaimMobileDevice(lease, now, observed);
    if (held.status !== "held") return {status:"rejected", reason: held.reason};
  }
  if(prelude.length<2||prelude.some(s=>s.status!=="ok"))return {status:"rejected",reason:"启动或接入未完成，不得操作"};
  let acted=false;
  for(const step of steps){
    if(step.type==="act"){
      if (step.frameVersion !== undefined) {
        const current: FrameState = {
          frameVersion: step.currentFrameVersion ?? step.frameVersion,
          pageKind: step.pageKind ?? "unknown",
          pageId: step.pageId ?? "unknown",
          connected: step.connected !== false,
        };
        const gated = applyFrameAction(
          current,
          { actionId: `${step.at}:${step.action}`, frameVersion: step.frameVersion, kind: "click", target: step.action },
          { ...current, frameVersion: step.frameVersion + 1, pageId: `${current.pageId}-next` },
        );
        if (gated.status !== "accepted") return {status:"rejected", reason: gated.reason};
      }
      acted=true;
    }
    if(step.type==="receipt"){
      if(!acted)return {status:"rejected",reason:"回执先于页面操作，顺序无效"};
      if(!id(step.evidenceRef))return {status:"rejected",reason:"回执缺证据引用"};
    }
  }
  if(!acted)return {status:"rejected",reason:"缺页面操作段"};
  if(!steps.some(s=>s.type==="receipt"))return {status:"rejected",reason:"缺回执段"};
  return {status:"ok"};
}

const scopeFields=["deviceSerial","seat","store","platform","accountAlias"] as const;
// 本地替身证据引用：不允许远程 URL 或流式读屏标识。
const localEvidenceRef=(ref:string)=>/^[\w][\w.-]{1,63}$/.test(ref)&&!/^https?:/i.test(ref);

export function validateMobileEvidence(
  request:MobileScope&{expectedIdentity:{douyin:string;xhs:string}},
  evidence:MobileEvidence,
  platform:string,
  now:number,
){
  const mismatched=scopeFields.filter(f=>request[f]!==evidence[f]);
  if(mismatched.length)return {status:"rejected",reason:"scope_mismatch",fields:mismatched} as const;
  if(evidence.businessDay!==request.businessDay)return {status:"rejected",reason:"business_day_mismatch"} as const;
  if(!localEvidenceRef(evidence.evidenceRef))return {status:"rejected",reason:"证据引用须为本地替身标识，不接受远程地址或读屏流"} as const;
  const expect=platform==="小红书"?request.expectedIdentity.xhs:request.expectedIdentity.douyin;
  const other=platform==="小红书"?request.expectedIdentity.douyin:request.expectedIdentity.xhs;
  // 唯一精确匹配：截断、加长、跨平台身份一律拒绝
  if(!evidence.pageIdentity||evidence.pageIdentity!==expect||evidence.pageIdentity===other)
    return {status:"rejected",reason:"page_identity_unverified"} as const;
  if(!validMs(evidence.capturedAt,now))return {status:"rejected",reason:"capture_time_invalid"} as const;
  if(evidence.value===null)return {status:"pending",reason:"metric_not_updated"} as const;
  if(!Number.isSafeInteger(evidence.value)||evidence.value<0)return {status:"rejected",reason:"metric_invalid"} as const;
  return {status:"accepted",value:evidence.value} as const;
}

// 作品级证据(有workKey):按作品键去重——跨设备重采同作品不重复,不同作品同指标分别保留。
// 门店日汇总级(无workKey):保持原六元组键——设备/门店/平台/账号/指标/业务日。
const evidenceKey=(e:MobileEvidence)=>{
  if(typeof e.workKey==="string"&&e.workKey.trim())return "work:"+e.workKey.trim();
  return [e.deviceSerial,e.store,e.platform,e.accountAlias,e.metric,e.businessDay].join("/");
};
export function admitMobileRows(existing:MobileEvidence[],incoming:MobileEvidence[],_scope:MobileScope,_now:number){
  const rows=[...existing];
  const added:MobileEvidence[]=[];
  const quarantined:{row:MobileEvidence;reason:string}[]=[];
  let replayed=0;
  let staleDropped=0;
  for(const raw of incoming){
    const e:MobileEvidence=(!raw.workKey&&raw.candidate===undefined)?{...raw,candidate:true}:raw;
    const key=evidenceKey(e);
    const prior=rows.find(r=>evidenceKey(r)===key);
    if(prior){
      if(typeof e.workKey==="string"&&e.workKey.trim()){
        // 作品级时序:晚到旧观察不覆盖;同值重放;晚到新观察原位更新指标
        if(e.capturedAt<prior.capturedAt){
          if(e.value===prior.value&&e.pageIdentity===prior.pageIdentity)replayed++;
          else staleDropped++;
          continue;
        }
        if(e.value===prior.value&&prior.pageIdentity===e.pageIdentity){
          replayed++;
          continue;
        }
        const idx=rows.indexOf(prior);
        rows[idx]={...e};
        continue;
      }
      // 门店级原语义:同值重放,异值冲突隔离
      if(prior.value===e.value&&prior.pageIdentity===e.pageIdentity)replayed++;
      else quarantined.push({row:e,reason:"同次采集数值冲突,保留原记录"});
      continue;
    }
    rows.push(e);
    added.push(e);
  }
  return {rows,added,quarantined,replayed,staleDropped};
}

// E01 设备领取/收回：双人争用仅一人得权；超时、拔线、锁屏、设备更换均失效。
// 仅内存租约，不启动 ADB、镜像或真实采集。
export type DeviceLease = {
  deviceId: string;
  serial: string;
  holder: string;
  claimedAt: number;
  expiresAt: number;
  connected: boolean;
  locked: boolean;
};

export type DeviceClaimRequest = {
  deviceId: string;
  serial: string;
  holder: string;
  now: number;
  ttlMs: number;
  connected: boolean;
  locked: boolean;
};

export type DeviceClaimResult =
  | {status:"granted"; lease:DeviceLease}
  | {status:"rejected"; reason:string};

export function claimMobileDevice(
  current: DeviceLease | null,
  request: DeviceClaimRequest,
): DeviceClaimResult {
  if (!id(request.deviceId) || !id(request.serial) || !id(request.holder)) {
    return {status:"rejected", reason:"设备或领取人缺失"};
  }
  if (!request.connected) return {status:"rejected", reason:"设备已拔线，不能领取"};
  if (request.locked) return {status:"rejected", reason:"设备锁屏，不能领取"};
  if (!Number.isSafeInteger(request.now) || !Number.isSafeInteger(request.ttlMs) || request.ttlMs <= 0) {
    return {status:"rejected", reason:"领取时限无效"};
  }
  if (current && leaseStillValid(current, request.now, request.serial, request.connected, request.locked)) {
    if (current.holder !== request.holder) {
      return {status:"rejected", reason:"双人争用仅一人得权"};
    }
  }
  return {
    status:"granted",
    lease: {
      deviceId: request.deviceId,
      serial: request.serial,
      holder: request.holder,
      claimedAt: request.now,
      expiresAt: request.now + request.ttlMs,
      connected: true,
      locked: false,
    },
  };
}

export function leaseStillValid(
  lease: DeviceLease,
  now: number,
  serial: string,
  connected: boolean,
  locked: boolean,
): boolean {
  if (!connected || !lease.connected) return false;
  if (locked || lease.locked) return false;
  if (serial !== lease.serial) return false;
  if (now >= lease.expiresAt) return false;
  return true;
}

export function reclaimMobileDevice(
  lease: DeviceLease | null,
  now: number,
  observed: {serial:string; connected:boolean; locked:boolean},
): {status:"released"|"held"|"invalid"; reason:string; lease:DeviceLease | null} {
  if (!lease) return {status:"released", reason:"当前无领取", lease:null};
  if (!observed.connected) return {status:"invalid", reason:"拔线后领取失效", lease:null};
  if (observed.locked) return {status:"invalid", reason:"锁屏后领取失效", lease:null};
  if (observed.serial !== lease.serial) return {status:"invalid", reason:"设备更换后领取失效", lease:null};
  if (now >= lease.expiresAt) return {status:"invalid", reason:"超时后领取失效", lease:null};
  return {status:"held", reason:"领取仍有效", lease};
}

export function releaseMobileDevice(lease: DeviceLease | null, holder: string): DeviceLease | null {
  if (!lease) return null;
  if (lease.holder !== holder) return lease;
  return null;
}
