import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({stdin:{contents:'export * from "./src/prism-evidence-identity";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const p=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));

test("身份四分类登记：网页/API代答/Bot实收/飞书原件，gork旧别名与Grok模型分开",()=>{
  const reg=p.identityRegistry();
  reg.register({id:"grok-bot",seat:"05",kind:"bot-confirmed",platform:"feishu",appId:"cli_abaf803c6cb8dd3c",accountId:"ou_e39fb2ee5576b7687eb03fb5b7fc7217"});
  reg.register({id:"gork-alias",seat:"04",kind:"web-relay",platform:"x-web",accountId:"gork-legacy"});
  assert.equal(reg.lookup("grok-bot").kind,"bot-confirmed");
  assert.notEqual(reg.lookup("grok-bot").seat,reg.lookup("gork-alias").seat,"05与04不同席");
  assert.throws(()=>reg.register({id:"x",seat:"05",kind:"api-reply",platform:"xai"}),/缺accountId|identity.*incomplete/,"身份要素不全拒绝登记");
});

test("业务入账级证据只认 bot实收 与 飞书原件；代答降级为参考，不得静默冒充",()=>{
  assert.equal(p.ledgerGrade({kind:"bot-confirmed"}),"ledger");
  assert.equal(p.ledgerGrade({kind:"feishu-original"}),"ledger");
  assert.equal(p.ledgerGrade({kind:"api-reply"}),"reference");
  assert.equal(p.ledgerGrade({kind:"web-relay"}),"reference");
  assert.equal(p.ledgerGrade({kind:"unknown"}),"rejected","未标注身份拒收");
  assert.equal(p.ledgerGrade({kind:null}),"rejected","缺身份拒收不静默");
});

test("同账号多Bot不算独立主审：复核人与交付人同appId同账号复核不成立",()=>{
  const verdict=p.reviewIndependence({
    deliverer:{appId:"cli_abaf803c6cb8dd3c",accountId:"ou_e39fb2ee5576b7687eb03fb5b7fc7217"},
    reviewer:{appId:"cli_abaf803c6cb8dd3c",accountId:"ou_e39fb2ee5576b7687eb03fb5b7fc7217"},
  });
  assert.equal(verdict.independent,false,"同app同账号=同一实体");
  assert.match(verdict.reason,/同一应用|同账号|not independent/);
  const okCase=p.reviewIndependence({
    deliverer:{appId:"cli_abaf803c6cb8dd3c",accountId:"ou_e39fb2ee5576b7687eb03fb5b7fc7217"},
    reviewer:{appId:"cli_abaf8703ddb89d0a",accountId:"ou_dotxxxx"},
  });
  assert.equal(okCase.independent,true,"不同app不同账号才独立");
  const sameApp=p.reviewIndependence({
    deliverer:{appId:"cli_abaf803c6cb8dd3c",accountId:"ou_bot_a"},
    reviewer:{appId:"cli_abaf803c6cb8dd3c",accountId:"ou_bot_b"},
  });
  assert.equal(sameApp.independent,false,"同app即使不同bot账号也不算独立");
});
