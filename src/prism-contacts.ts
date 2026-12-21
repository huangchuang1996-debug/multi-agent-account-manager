import type {AccountRecord, ProviderInfo} from "./types";

// Preserve hidden accounts and their original order. A temporary network error
// doesn't revoke a valid binding, and a quota limit isn't a logout.
export function pairedContacts(providers:ProviderInfo[], accounts:AccountRecord[], all:boolean, now=Date.now()){
  const enabled=providers.filter(p=>p.enabled);
  const paired=accounts.filter(a=>a.authState==="authenticated" &&
    (a.cookieExpiresAtMs==null || a.cookieExpiresAtMs>now));
  const visible=all?accounts:paired;
  const ids=new Set(visible.map(a=>a.providerId));
  const available=enabled.filter(p=>all || ids.has(p.id));
  const reconnect=accounts.filter(a=>!paired.includes(a) && enabled.some(p=>p.id===a.providerId)).length;
  return {available,visible,reconnect};
}
export function nextVisible(ids:string[],current:string,dir:string,visible:string[]){
  const at=visible.indexOf(current);
  if(at<0)return -1;
  return ids.indexOf(visible[at+(dir==="up"?-1:1)]);
}
