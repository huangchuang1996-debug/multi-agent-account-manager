import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";

// 静态接线契约：宿主绑定不能是孤立 helper，必须由 manager 主线在快照到达时调用。
const root=process.cwd();
const main=readFileSync(join(root,"src/main.ts"),"utf8");

test("manager 主线接线五店机 H48 宿主：导入、排队消费、事件与首启两处调用",()=>{
  assert.match(main,/import\s*\{\s*createOpsFiveStoreH48Host,\s*OPS_H47_ENVELOPE_MARKER\s*\}\s*from\s*"\.\/prism-ops-fivestore-host"/);
  assert.match(main,/function queueOpsFiveStoreHostIngest\(state:\s*ManagerSnapshot\)/);
  assert.match(main,/createOpsFiveStoreH48Host\(\{\s*invoke,\s*getSnapshot:\s*\(\)\s*=>\s*snapshot\s*\}\)/);
  assert.match(main,/opsFiveStoreHostOwnerKey/,"owner 变化时必须能识别宿主代次");
  assert.match(main,/opsFiveStoreHost\s*=\s*null/,"owner 变化时必须作废旧宿主内存状态");
  const listener=main.indexOf('safeListen<ManagerSnapshot>("manager-state-changed"');
  assert.notEqual(listener,-1);
  const download=main.indexOf('safeListen<DownloadNoticeEvent>("download-event"',listener);
  const listenerBody=main.slice(listener,download);
  assert.match(listenerBody,/queueOpsFiveStoreHostIngest\(nextSnapshot\)/);
  const initial=main.lastIndexOf('snapshot = await invoke<ManagerSnapshot>("get_manager_state")');
  assert.notEqual(initial,-1);
  const afterInitial=main.slice(initial,initial+1200);
  assert.match(afterInitial,/queueOpsFiveStoreHostIngest\(snapshot\)/);
});
