import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
const bundle = await build({ entryPoints: ["src/group-timing.ts"], write: false, bundle: true, format: "esm", platform: "node" });
globalThis.document = { documentElement: {} };
globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
const { describeTiming, createTimingView, describeGroupTiming } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
test("each stage is a duration and first text is cumulative, not the queue time", () => {
  const summary = describeTiming([["context",20],["connecting",100],["thread",1900],["response",2000],["first",3100],["end",4050]]);
  assert.equal(summary.summary, "首段 3.1 秒 · 共 4.0 秒");
  assert.ok(summary.details.includes("接续预热 1.8 秒"));
  assert.ok(summary.details.includes("等待首段 1.1 秒"));
  assert.equal(describeTiming([["context",1],["route",10],["end",110]]).summary,"共 0.11 秒");
  assert.equal(describeTiming([["context",5],["response",120]]).summary,"等待首段");
});
test("exclude invalid or out-of-order stage data and escape display text", () => {
  for (const data of [[], [["unknown", 0]], [["<b>", 2]], [["end", -2]], [["first",10],["end",9]], [["end",0],["response",1]]]) {
    assert.equal(describeTiming(data), null);
  }
  const view = createTimingView();
  assert.match(view.record("one", ["g","m",[["context",1],["end",2]]]), /&lt;0.01/);
});
test("independent groups, bounded storage, no data retained across owners", () => {
  const view = createTimingView();
  const event = n => ["g", String(n), [["context",1],["ready",2],["end",20]]];
  for(let i=0; i<129; i++) view.record("one",event(i));
  assert.equal(view.get("one","g","0"),"");
  assert.equal(view.get("one","another","128"),"");
  assert.match(view.get("one","g","128"),/连接已就绪/);
  assert.equal(view.get("two","g","128"),"");
  assert.equal(view.get("one","g","128"),"");
  assert.equal(view.record("team:unauth", event(1)),"");
});

test("preflight, lock contention and receipt handling stay separate from model wait", () => {
  const marks = [["member",9],["scope",1809],["context",1820],["attachments",1840],
    ["profile",1870],["seat",1970],["lookup",2270],["ready",2271],["thread",2272],
    ["prepare",2972],["submit",2982],["response",3002],["first",3202],["settle",3502],["end",3552]];
  const view = describeTiming(marks);
  assert.ok(view.details.includes("等待同席群任务 1.8 秒"));
  assert.ok(view.details.includes("准备附件上下文 0.03 秒"));
  assert.ok(view.details.includes("等待账号空闲 0.30 秒"));
  assert.ok(view.details.includes("定位群旁聊 0.70 秒"));
  assert.ok(view.details.includes("等待首段 0.20 秒"));
  assert.ok(view.details.includes("整理回执 0.05 秒"));
  assert.equal(view.summary, "首段 3.2 秒 · 共 3.6 秒");
  assert.equal(describeTiming([null]),null);
});


test("nine mixed seats collapse into one order summary whose parts total nine", () => {
  assert.equal(typeof describeGroupTiming, "function");
  const timed = [["member",1],["scope",20],["context",30],["ready",50],["response",80],["first",120],["settle",150],["end",180]];
  const seats = [
    ...[1,2,3,4].map(n=>({message:`s${n}`,member:`成员${n}`,status:"done",evidence:`实际回复 ${n}`,marks:timed})),
    ...[5,6].map(n=>({message:`s${n}`,member:`成员${n}`,status:"error",evidence:`失败证据 ${n}`,marks:timed})),
    ...[7,8,9].map(n=>({message:`s${n}`,member:`成员${n}`,status:n===7?"queued":n===8?"sending":"streaming",evidence:""}))
  ];
  const order = describeGroupTiming(seats);
  assert.ok(order);
  assert.equal(order.total,9);
  assert.equal(order.success,4);
  assert.equal(order.failure,2);
  assert.equal(order.pending,3);
  assert.equal(order.success+order.failure+order.pending,9);
  assert.match(order.summary,/同单 9 席/);
  assert.match(order.summary,/成功 4/);
  assert.match(order.summary,/失败 2/);
  assert.match(order.summary,/未回 3/);
  assert.equal((order.html.match(/data-seat-message=/g)??[]).length,9);
  assert.ok(order.html.includes("证据：实际回复 1"));
  assert.ok(order.html.includes("证据：失败证据 5"));
  assert.ok(order.html.includes("尚无回执"));
  assert.ok(!order.html.includes("好的，收到"));
  assert.ok(!order.html.includes("收到，马上"));
});

test("same order timing updates collapse to the first seat and repeated frames count once", () => {
  assert.equal(typeof describeGroupTiming, "function");
  const view = createTimingView();
  assert.equal(typeof view.recordUpdate, "function");
  const roster = [
    {message:"m1",member:"甲席",status:"done",evidence:"甲的真实回复"},
    {message:"m2",member:"乙席",status:"error",evidence:"乙的失败原因"},
    {message:"m3",member:"丙席",status:"queued",evidence:""},
  ];
  const meta = id => ({order:"u1", seats:roster, ...roster.find(s=>s.message===id)});
  const first = view.record("one",["g","m1",[["context",1],["first",10],["end",20]]],meta("m1"));
  assert.match(first,/同单 3 席/);
  const second = view.record("one",["g","m2",[["context",2],["first",12],["end",30]]],meta("m2"));
  assert.equal(second,"");
  assert.match(view.get("one","g","m1"),/成功 1 · 失败 1 · 未回 1/);
  assert.equal(view.get("one","g","m2"),"");
  const updates = view.recordUpdate("one",["g","m2",[["context",2],["first",12],["end",30]]],meta("m2"));
  const byId = new Map(updates);
  assert.ok(byId.get("m1"));
  assert.equal((byId.get("m1").match(/data-seat-message=/g)??[]).length,3);
  assert.equal(byId.get("m2"),"");
  assert.equal(byId.get("m3"),"");
  assert.equal((byId.get("m1").match(/乙席/g)??[]).length,1);
});

test("snapshot seat roster refreshes final outcomes without inventing pleasantries", () => {
  assert.equal(typeof describeGroupTiming, "function");
  const view = createTimingView();
  assert.equal(typeof view.syncOrder, "function");
  view.syncOrder("one","g","u1",[
    {message:"m1",member:"甲席",status:"queued",evidence:""},
    {message:"m2",member:"乙席",status:"sending",evidence:""},
  ]);
  assert.match(view.get("one","g","m1"),/未回 2/);
  view.syncOrder("one","g","u1",[
    {message:"m1",member:"甲席",status:"done",evidence:"实际结论"},
    {message:"m2",member:"乙席",status:"error",evidence:"真实失败"},
  ]);
  const html = view.get("one","g","m1");
  assert.match(html,/成功 1 · 失败 1 · 未回 0/);
  assert.ok(html.includes("证据：实际结论"));
  assert.ok(html.includes("证据：真实失败"));
  assert.ok(!html.includes("好的，收到"));
});

test("group order evidence escapes member and evidence html", () => {
  assert.equal(typeof describeGroupTiming, "function");
  const order = describeGroupTiming([
    {message:"m<1>",member:"<script>alert(1)</script>",status:"done",evidence:'<img alt="proof">',marks:[["context",1],["end",2]]},
  ]);
  assert.ok(order);
  assert.ok(order.html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(order.html.includes("&lt;img alt=&quot;proof&quot;&gt;"));
  assert.ok(!order.html.includes("<script>alert"));
});


test("nine-seat snapshot renders one collapsed ui timing block with balanced totals", () => {
  const view = createTimingView();
  const seats = [
    ...[1,2,3,4].map(n=>({message:"done"+n,member:"成功席"+n,status:"done",evidence:"真实回复 "+n})),
    ...[1,2].map(n=>({message:"fail"+n,member:"失败席"+n,status:"error",evidence:"真实失败 "+n})),
    {message:"pending1",member:"未回席1",status:"queued",evidence:""},
    {message:"pending2",member:"未回席2",status:"sending",evidence:""},
    {message:"pending3",member:"未回席3",status:"streaming",evidence:""},
  ];
  const updates = view.syncOrder("one","g","u-nine",seats);
  assert.equal(updates.length,9);
  const canonical = seats[0].message;
  const html = view.get("one","g",canonical);
  assert.equal((html.match(/<details/g)??[]).length,1);
  assert.equal((html.match(/data-seat-message=/g)??[]).length,9);
  assert.match(html,/同单 9 席 · 成功 4 · 失败 2 · 未回 3/);
  for (const seat of seats.slice(1)) assert.equal(view.get("one","g",seat.message),"");
  const byId = new Map(updates);
  for (const seat of seats.slice(1)) assert.equal(byId.get(seat.message),"");
  assert.ok(!html.includes("好的，收到"));
  assert.ok(!html.includes("收到，马上"));
});

test("malformed group timing rosters are rejected instead of padded", () => {
  assert.equal(describeGroupTiming([]),null);
  assert.equal(describeGroupTiming([null]),null);
  assert.equal(describeGroupTiming([{message:"",member:"空",status:"done",evidence:"x"}]),null);
  const view = createTimingView();
  assert.deepEqual(view.syncOrder("one","g","bad",[]),[]);
  assert.equal(view.get("one","g","done1"),"");
});

test("group ui wires order roster sync and multi-seat timing host updates", () => {
  const main = readFileSync("src/main.ts","utf8");
  const expectations = [
    [/groupTimings\.syncOrder\(timingOwner, activeGroup\.id, order, seats\)/, "render syncs roster"],
    [/groupTimings\.recordUpdate\(prismOwnerKey\(snapshot\), payload/, "listener records updates"],
    [/for \(const \[id, html\] of updates\)/, "listener updates every affected host"],
    [/groupTimingSeats\(snapshot, groupRecord, order\)/, "listener passes same-order roster"],
    [/member: seatMessage \? resolveGroupMessageSenderName\(snapshot, seatMessage\) : undefined/, "listener passes member label"],
  ];
  for (const [pattern, label] of expectations) assert.ok(pattern.test(main), label);
});
