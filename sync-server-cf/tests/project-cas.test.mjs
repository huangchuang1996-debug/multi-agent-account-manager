import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker, { SyncHubDO } from "../src/index.js";

class MockWebSocket {
  constructor(){this.peer=null;this.attachment=null;this.inbox=[];this.closed=false}
  send(msg){if(!this.closed&&this.peer)this.peer.inbox.push(String(msg))}
  close(code=1000){this.closed=true;if(this.peer)this.peer.closed=true}
  serializeAttachment(data){this.attachment=data}
  deserializeAttachment(){return this.attachment}
}

function createHarness(){
  const db=new DatabaseSync(":memory:");
  const ctx={
    storage:{
      sql:{
        exec(query,...params){
          const trimmed=query.trim();
          const upper=trimmed.toUpperCase();
          if(upper.startsWith("CREATE ")||upper.startsWith("INSERT ")||upper.startsWith("UPDATE ")||upper.startsWith("DELETE ")){
            if(trimmed.includes(";"))db.exec(trimmed);else db.prepare(trimmed).run(...params);
            return {toArray:()=>[]};
          }
          return {toArray:()=>db.prepare(trimmed).all(...params)};
        }
      },
      transactionSync(fn){
        db.exec("BEGIN");
        try{const out=fn();db.exec("COMMIT");return out}catch(err){db.exec("ROLLBACK");throw err}
      }
    },
    acceptWebSocket(){},
    getWebSockets(){return[]}
  };
  let hub=null;
  const env={ALLOW_REGISTER:"true",SYNC_HUB:{idFromName:name=>name,get(){if(!hub)hub=new SyncHubDO(ctx,env);return hub}}};
  globalThis.WebSocketPair=class{constructor(){const a=new MockWebSocket(),b=new MockWebSocket();a.peer=b;b.peer=a;this[0]=a;this[1]=b}};
  async function req(method,path,{token,json}={}){
    const headers={};
    if(token)headers.Authorization=`Bearer ${token}`;
    let body;
    if(json!==undefined){headers["Content-Type"]="application/json";body=JSON.stringify(json)}
    return worker.fetch(new Request(`https://sync.example.com${path}`,{method,headers,body}),env);
  }
  return {req};
}

async function registerDevice(req,deviceName){
  const res=await req("POST","/v1/auth/register",{json:{username:"alice",password:"secret-password",deviceName,platform:"macos"}});
  if(res.status===200)return res.json();
  const login=await req("POST","/v1/auth/login",{json:{username:"alice",password:"secret-password",deviceName,platform:"macos"}});
  assert.equal(login.status,200);
  return login.json();
}

test("Cloudflare 自建服务提供项目/联测 opaque encrypted CAS shelf",async()=>{
  const {req}=createHarness();
  const deviceA=await registerDevice(req,"Mac A");
  const deviceB=await registerDevice(req,"Mac B");
  const profile="a".repeat(64);

  const unauth=await req("GET",`/v1/projects/${profile}`);
  assert.equal(unauth.status,401,"未认证设备必须拒绝");

  const badProfile=await req("GET",`/v1/projects/not-a-sha`,{token:deviceA.accessToken});
  assert.equal(badProfile.status,400,"profile 必须是 64 位 hex");

  const empty=await req("GET",`/v1/projects/${profile}`,{token:deviceA.accessToken});
  assert.equal(empty.status,200);
  const emptyJson=await empty.json();
  assert.equal(emptyJson.revision,0);
  assert.equal(emptyJson.ciphertext,null);
  assert.match(emptyJson.channel,/^[a-f0-9]{64}$/);
  const channel=emptyJson.channel;

  for(const body of[
    {channel,expectedRevision:0},
    {channel,expectedRevision:0,ciphertext:""},
    {channel,expectedRevision:0,ciphertext:"x",extra:true},
  ]){
    const bad=await req("PUT",`/v1/projects/${profile}`,{token:deviceA.accessToken,json:body});
    assert.ok([400,413].includes(bad.status),"畸形上传必须拒绝: "+JSON.stringify(body));
  }

  const wrongChannel=await req("PUT",`/v1/projects/${profile}`,{token:deviceA.accessToken,json:{channel:"b".repeat(64),expectedRevision:0,ciphertext:"cipher-1"}});
  assert.equal(wrongChannel.status,409,"错误 channel 不得写入");

  const first=await req("PUT",`/v1/projects/${profile}`,{token:deviceA.accessToken,json:{channel,expectedRevision:0,ciphertext:"cipher-1"}});
  assert.equal(first.status,200);
  assert.deepEqual(await first.json(),{channel,revision:1});

  const stale=await req("PUT",`/v1/projects/${profile}`,{token:deviceB.accessToken,json:{channel,expectedRevision:0,ciphertext:"stale-overwrite"}});
  assert.equal(stale.status,409,"旧 expectedRevision 必须 CAS 冲突");
  assert.equal((await stale.json()).currentRevision,1);

  const readback=await req("GET",`/v1/projects/${profile}`,{token:deviceB.accessToken});
  assert.equal((await readback.json()).ciphertext,"cipher-1","冲突不得覆盖先写设备");

  const second=await req("PUT",`/v1/projects/${profile}`,{token:deviceB.accessToken,json:{channel,expectedRevision:1,ciphertext:"cipher-2"}});
  assert.equal(second.status,200);
  assert.equal((await second.json()).revision,2);

  const finalRead=await req("GET",`/v1/projects/${profile}`,{token:deviceA.accessToken});
  const finalJson=await finalRead.json();
  assert.equal(finalJson.revision,2);
  assert.equal(finalJson.ciphertext,"cipher-2");
  assert.equal(finalJson.channel,channel,"channel 必须按 user:profile 稳定派生");
});
