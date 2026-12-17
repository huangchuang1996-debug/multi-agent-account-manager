import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

test("折光决策与群聊预连接须在桌面命令、编译清单和本机权限中同步登记",()=>{
  const read=name=>readFileSync("src-tauri/"+name,"utf8");
  const handler=read("src/lib.rs").split(".invoke_handler(tauri::generate_handler![")[1].split("])")[0];
  const build=read("build.rs");
  const acl=JSON.parse(read("capabilities/manager.json"));
  assert.equal(acl.local,true);
  assert.deepEqual(acl.webviews,["manager"]);
  assert.equal(acl.remote,undefined);
  for(const cmd of ["submit_prism_decision","resolve_prism_decision","manage_decision_cycle","create_decision_lab","export_decision_report","prepare_group_routes"]){
    assert.ok(handler.includes(cmd+","),cmd);
    assert.ok(build.includes(JSON.stringify(cmd)),cmd);
    assert.ok(acl.permissions.includes("allow-"+cmd.replaceAll("_","-")),cmd);
  }
});
