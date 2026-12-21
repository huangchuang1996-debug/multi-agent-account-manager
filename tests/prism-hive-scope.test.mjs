import test from "node:test";
import assert from "node:assert/strict";
import {build} from 'esbuild';
const result=await build({entryPoints:['src/prism-hive.ts'],bundle:true,write:false,platform:'node',format:'esm'});
const hive=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
function pairRoom() {
  return hive.hiveRoom({
    id: "h53e",
    store: "fiction",
    members: [{id: "a", seat: "01", name: "甲"}, {id: "b", seat: "04", name: "乙"}],
  });
}

function startPair() {
  const room = pairRoom();
  const [a, b] = hive.hivePost(room, {kind: "directed", text: "@甲 @乙 各自执行", author: "user", at: 100}).dispatched;
  a.state = "working";
  b.state = "working";
  return {room, a, b};
}

test("scope：点名本单不误停另一成员进行中任务", () => {
  const {room, a, b} = startPair();
  const result = hive.hivePost(room, {kind: "directed", author: "user", text: "@乙 只补充本单", taskId: b.id, at: 110});
  assert.deepEqual(result.wake, ["b"]);
  assert.equal(a.state, "working");
  assert.equal(b.state, "working");
  assert.equal(result.superseded.length, 0);
  assert.equal(result.continued[0]?.id, b.id);
  assert.equal(result.dispatched.length, 0);
});

test("scope：未知点名无副作用", () => {
  const {room, a, b} = startPair();
  const result = hive.hivePost(room, {kind: "directed", author: "user", text: "@不存在 另一个问题", taskId: b.id, at: 110});
  assert.deepEqual(result.wake, []);
  assert.equal(a.state, "working");
  assert.equal(b.state, "working");
  assert.equal(result.superseded.length, 0);
  assert.equal(result.dispatched.length, 0);
});

test("scope：引用点名无副作用", () => {
  const {room, a, b} = startPair();
  const result = hive.hivePost(room, {kind: "directed", author: "user", text: "> @乙 这是一段引用", taskId: b.id, at: 110});
  assert.deepEqual(result.wake, []);
  assert.equal(a.state, "working");
  assert.equal(b.state, "working");
  assert.equal(result.superseded.length, 0);
});

test("未知任务号与过期插话无副作用", () => {
  const {room, a, b} = startPair();
  const unknown = hive.hivePost(room, {kind: "directed", author: "user", text: "@乙 补充", taskId: "missing-task", at: 110});
  assert.equal(unknown.superseded.length, 0);
  assert.equal(unknown.dispatched.length, 0);
  assert.equal(a.state, "working");
  assert.equal(b.state, "working");
  const expired = hive.hivePost(room, {kind: "directed", author: "user", text: "先停一下", taskId: b.id, at: 90});
  assert.equal(expired.superseded.length, 0);
  assert.equal(a.state, "working");
  assert.equal(b.state, "working");
});

test("无 taskId 的未点名插话仍打断未完成任务", () => {
  const room = pairRoom();
  const first = hive.hivePost(room, {kind: "directed", text: "@乙 查材料", author: "user", at: 100});
  const stopped = hive.hivePost(room, {kind: "directed", text: "先停一下，等我确认", author: "user", at: 110});
  assert.equal(stopped.dispatched.length, 0);
  assert.equal(stopped.superseded.some((t) => t.id === first.dispatched[0].id), true);
  assert.equal(room.tasks.find((t) => t.id === first.dispatched[0].id).state, "failed");
});

test("无 taskId 时继续点名同一席位不重复派发", () => {
  const room = pairRoom();
  const first = hive.hivePost(room, {kind: "directed", text: "@乙 查材料", author: "user", at: 100});
  const second = hive.hivePost(room, {kind: "directed", text: "@乙 只补出处", author: "user", at: 110});
  assert.equal(second.dispatched.length, 0);
  assert.equal(second.continued[0]?.id, first.dispatched[0].id);
});

test("同一人不同任务号可并行，点名其一不打断另一单", () => {
  const room = pairRoom();
  const first = hive.hivePost(room, {kind: "directed", text: "@乙 任务一", author: "m-other", at: 100}).dispatched[0];
  const second = hive.hivePost(room, {kind: "directed", text: "@乙 任务二", author: "m-other", at: 101}).dispatched[0];
  first.state = "working";
  second.state = "working";
  assert.notEqual(first.id, second.id);
  const result = hive.hivePost(room, {kind: "directed", author: "user", text: "@乙 只补充任务二", taskId: second.id, at: 110});
  assert.equal(first.state, "working");
  assert.equal(second.state, "working");
  assert.equal(result.continued[0]?.id, second.id);
  assert.equal(result.dispatched.length, 0);
});

test("同轮明确改派只改对应任务，不误停同组独立工单", () => {
  const {room, a, b} = startPair();
  const result = hive.hivePost(room, {kind: "directed", author: "user", text: "@甲 本单改派给你", taskId: b.id, at: 110});
  assert.equal(b.assignee, "a");
  assert.equal(b.state, "working");
  assert.equal(a.state, "working");
  assert.equal(a.assignee, "a");
  assert.equal(result.superseded.length, 0);
  assert.equal(result.dispatched.length, 0);
  assert.equal(result.continued[0]?.id, b.id);
});
