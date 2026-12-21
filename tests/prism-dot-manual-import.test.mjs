import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

test("T047 Dot 手动补入入口、命令、权限和标记链路完整",()=>{
  const main=readFileSync("src/main.ts","utf8");
  const lib=readFileSync("src-tauri/src/lib.rs","utf8");
  const acl=readFileSync("src-tauri/src/session_manager/team_accounts.rs","utf8");
  const direct=readFileSync("src-tauri/src/session_manager/direct_chat.rs","utf8");
  assert.match(main,/data-dot-manual-msg-id/);
  assert.match(main,/dotManualOriginalAccept\(file\)/);
  assert.match(main,/import_dot_original_image/);
  assert.match(main,/group-media-provenance/);
  assert.match(lib,/async fn import_dot_original_image/);
  assert.match(lib,/import_dot_original_image,/);
  assert.match(acl,/"import_dot_original_image"/);
  assert.match(direct,/manual-user-file/);
  assert.match(direct,/未重发/);
  assert.match(direct,/cached_dot_image/);
});
