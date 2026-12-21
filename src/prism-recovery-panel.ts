import { checkpoint, recover, recoveryKey, validRecord } from "./prism-recovery";
import { teamGate } from "./prism-team";
import type { ManagerSnapshot } from "./types";
import type { PrismUiCtx } from "./prism-ui";

function backup(key:string,raw:string) {
  const target=recoveryKey(key), value=checkpoint(key,raw);
  if(localStorage.getItem(key)!==raw)throw Error("本机内容已改变，请刷新后核对");
  if(localStorage.getItem(target)!==value)localStorage.setItem(target,value);
  if(localStorage.getItem(target)!==value)throw Error("副本回读失败");
}

// A failed auxiliary copy must not cause the caller to retry a successful
// primary write (particularly while recording a pending approval).
export function saveWithRecovery(key:string,raw:string):boolean {
  const old=localStorage.getItem(key);
  if(old===null ? localStorage.getItem(recoveryKey(key))!==null : !validRecord(key,old))
    throw Error("本机记录异常，请先到连接中心核对恢复副本");
  if(!validRecord(key,raw))throw Error("记录格式异常，未覆盖本机内容");
  localStorage.setItem(key,raw);
  if(localStorage.getItem(key)!==raw)throw Error("本机保存回读不一致");
  try{backup(key,raw);return true;}catch{return false;}
}

const names=["经营账本","独立项目","智库讨论"] as const;
export function recoveryPanel(){
  return `<details class="pr-card p2-guidance" data-pr-recovery><summary>本机备份与恢复</summary>
    <p>按当前身份保留最近一次校验通过的副本，仅在本机保存。原记录缺失或损坏时可手动恢复。清除本机存储也会清除副本。</p>
    <p>不备份登录账号和聊天原文。项目恢复后关闭自动同步。智库仅恢复只读议题、依据、方案和提报记录。</p>
    ${names.map((name,i)=>`<div class="po-row"><b>${name}</b><span class="pr-muted" role="status" data-recovery-status="${i}"></span>
      <button type="button" class="pr-btn ghost" data-recovery-action="${i}" hidden></button>
      <button type="button" class="pr-link" data-recovery-cancel="${i}" hidden>取消</button></div>`).join("")}
  </details>`;
}
type Keys=(state:ManagerSnapshot)=>[string,string,string];
export function bindRecovery(ctx:PrismUiCtx,keys:Keys,officeBusy:()=>boolean,resetOffice:()=>void) {
  const root=document.querySelector<HTMLElement>("[data-pr-recovery]");
  const initial=ctx.getState();
  if(!root || !initial || !teamGate(initial).canAdmin)return;
  const first=keys(initial);
  names.forEach((name,i)=>{
    const status=root.querySelector<HTMLElement>(`[data-recovery-status="${i}"]`)!;
    const btn=root.querySelector<HTMLButtonElement>(`[data-recovery-action="${i}"]`)!;
    const cancel=root.querySelector<HTMLButtonElement>(`[data-recovery-cancel="${i}"]`)!;
    const key=first[i];
    const active=()=>{
      const s=ctx.getState();
      if(!root.isConnected || !s || !teamGate(s).canAdmin || keys(s)[i]!==key)throw Error("身份发生变化，请重新打开连接中心");
      if(i===2 && officeBusy())throw Error("智库仍在处理，请结束后再核对");
    };
    function refresh(){
      btn.hidden=cancel.hidden=true;
      try{
        active();
        const raw=localStorage.getItem(key), saved=localStorage.getItem(recoveryKey(key));
        const valid=raw!==null && validRecord(key,raw);
        const restored=recover(key,saved);
        if(valid && restored && checkpoint(key,raw)===saved){
          status.textContent="本机记录与副本一致";
          return;
        }
        if(!valid && !restored){
          status.textContent=raw===null && !saved?"暂无本机记录":"无可用副本，已保留原记录";
          return;
        }
        status.textContent=valid?"副本缺失或未更新":raw===null?"原记录缺失，有可用副本":"原记录异常，有可用副本";
        btn.textContent=valid?"保存当前副本":"恢复副本";
        btn.hidden=false;
        let confirming=false;
        btn.onclick=()=>{
          try{
            active();
            if(localStorage.getItem(key)!==raw || localStorage.getItem(recoveryKey(key))!==saved)
              throw Error("记录或副本已变化，请重新核对");
            if(valid)backup(key,raw);
            else if(restored){
              if(!confirming){
                confirming=true;
                status.textContent="确认用最近的本机副本替换"+name+"？";
                btn.textContent="确认恢复";
                cancel.hidden=false;
                return;
              }
              localStorage.setItem(key,restored);
              if(localStorage.getItem(key)!==restored)throw Error("恢复后回读不一致，请核对本机存储");
              if(i===2)resetOffice();
            }
            ctx.notice(name+(valid?"副本已保存并回读":"已恢复并回读"));
          }catch(e){ctx.notice(e instanceof Error?e.message:"本机保存失败，请检查存储空间");}
          refresh();
        };
        cancel.onclick=refresh;
      }catch{status.textContent="暂时无法核对，请检查身份、存储空间或进行中的讨论";}
    }
    refresh();
  });
}
