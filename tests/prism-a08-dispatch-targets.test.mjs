import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const commit = process.env.PRISM_A08_COMMIT;
const readGit = (path) => execFileSync("git", ["show", `${commit}:${path}`], { encoding: "utf8" });
const readSource = (path) => commit ? readGit(path) : fs.readFileSync(path, "utf8");
const dispatch = readSource("src-tauri/src/session_manager/prism_dispatch.rs");
const group = readSource("src-tauri/src/session_manager/group_chat.rs");
const rustTests = readSource("src-tauri/src/session_manager/tests.rs");

function mirror(text) {
  const out = {memberNumbers: [], allMembers: false, device: null, targetClouds: []};
  let rest = text.trimStart();
  const all = rest.match(/^(全体成员|所有人|全体|大家|各席|每席|各自)(?=[\s、,，:：]|查|核|看|巡|用|使|VM|vm|Mac|mac)/);
  if (all) {
    out.allMembers = true;
    rest = rest.slice(all[0].length).replace(/^[\s、,，:：]+/, "");
  } else {
    for (;;) {
      const m = rest.match(/^(0[1-9])(?![A-Za-z0-9])/);
      if (!m) break;
      if (!out.memberNumbers.includes(m[1])) out.memberNumbers.push(m[1]);
      rest = rest.slice(2);
      const sep = rest.match(/^[\s、,，/+]+(?:和|与|及)?/);
      if (!sep || !/^(0[1-9])(?![A-Za-z0-9])/.test(rest.slice(sep[0].length))) break;
      rest = rest.slice(sep[0].length);
    }
  }
  const actionMatch = rest.match(/查看云电脑|检查云电脑|巡检云电脑|查云电脑|核云电脑|看云电脑|查看云|检查云|巡检云|查云|核云|看云|云电脑/);
  const devicePrefix = actionMatch ? rest.slice(0, actionMatch.index) : rest;
  const device = devicePrefix.match(/(?:(?<=^)|(?<=[\s、,，:：]))(?:使用|用|在|从)\s*([^\s、,，;；/+]+)|\b((?:vm|VM)[A-Za-z0-9_-]*|macOS|Mac|mac|Windows|windows|Win|win)\b|(手机|本机)/);
  if (device) out.device = (device[1] && !/^\d+$/.test(device[1]) && !device[1].startsWith("一下")) ? device[1] : device[2] ?? device[3];
  for (const match of rest.matchAll(/云(?:电脑)?[\s:：#]*((?:01|02|03|04|05|10|11))(?![A-Za-z0-9])/g)) {
    if (!out.targetClouds.includes(match[1])) out.targetClouds.push(match[1]);
  }
  return out;
}

test("A08 mirror: member number and target cloud stay separate", () => {
  assert.deepEqual(mirror("02 查云 04"), {memberNumbers:["02"], allMembers:false, device:null, targetClouds:["04"]});
  assert.deepEqual(mirror("02 查云 02"), {memberNumbers:["02"], allMembers:false, device:null, targetClouds:["02"]});
  assert.deepEqual(mirror("查云 02"), {memberNumbers:[], allMembers:false, device:null, targetClouds:["02"]});
});

test("A08 mirror: everyone and one-shot multi-select", () => {
  assert.deepEqual(mirror("大家查云 02"), {memberNumbers:[], allMembers:true, device:null, targetClouds:["02"]});
  assert.deepEqual(mirror("各自 VM 查云 02"), {memberNumbers:[], allMembers:true, device:"VM", targetClouds:["02"]});
  assert.equal(mirror("02 用五店机查云 04").device, "五店机");
  assert.deepEqual(mirror("02、03 查云 04").memberNumbers, ["02","03"]);
  assert.deepEqual(mirror("查云 04").memberNumbers, []);
  assert.deepEqual(mirror("02 今天谁值班"), {memberNumbers:["02"], allMembers:false, device:null, targetClouds:[]});
  assert.deepEqual(mirror("今天谁值班"), {memberNumbers:[], allMembers:false, device:null, targetClouds:[]});
  assert.equal(mirror("02 现在值班查云 04").device, null);
});

test("A08 production contract is present in Rust group dispatch", () => {
  assert.match(dispatch, /struct GroupTargeting/);
  assert.match(dispatch, /member_numbers/);
  assert.match(dispatch, /device/);
  assert.match(dispatch, /target_clouds/);
  assert.match(dispatch, /pub\(super\) fn member_number/);
  assert.match(dispatch, /pub\(super\) fn device_matches/);
  assert.match(group, /parse_group_targeting/);
  assert.match(group, /resolve_numbered_group_targets_locked/);
  assert.match(group, /explicit_members\(\)/);
  assert.doesNotMatch(group, /strip_group_targeting/);
  assert.match(rustTests, /cloud_targeting_routes_member_once_and_everyone_to_nine_seats/);
  assert.match(rustTests, /cloud_targeting_uses_device_endpoint_without_confusing_target_cloud/);
});
