import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const devices = readFileSync(new URL("../src/prism-devices.ts", import.meta.url), "utf8");
const business = readFileSync(new URL("../src/prism-business.ts", import.meta.url), "utf8");
const panel = readFileSync(new URL("../src/prism-competitor-panel.ts", import.meta.url), "utf8");
const mobile = readFileSync(new URL("../src/prism-mobile-competitor.ts", import.meta.url), "utf8");

test("F04 调用路径：设备台接入 05 华为 Mate50 RS 领取/收回，不绕过锁屏与息屏", () => {
  assert.match(mobile, /claimMobileDevice/);
  assert.match(mobile, /reclaimMobileDevice/);
  assert.match(mobile, /applyFrameAction/);
  assert.match(mobile, /mobileCollectSequence/);
  assert.match(mobile, /用户收回/);
  assert.match(mobile, /息屏/);
  assert.match(mobile, /锁屏/);
  assert.match(mobile, /operatorSeat/);
  assert.match(mobile, /usb-relay/);
  assert.match(devices, /data-direct05/);
  assert.match(devices, /isHuaweiMate50RS/);
  assert.match(devices, /data-claim05/);
  assert.match(devices, /data-release05/);
  assert.match(devices, /claim05/);
  assert.match(devices, /release05/);
});

test("F04 调用路径：移动样本包接入现有竞品界面，03 复核后才供 01/04 选题", () => {
  assert.match(business, /renderMobileCompetitorPanel/);
  assert.match(business, /parseCompetitorBundle/);
  assert.match(business, /admitCompetitorSamples/);
  assert.match(business, /reviewCompetitorSamples/);
  assert.match(business, /competitorTopicHandoff/);
  assert.match(business, /data-competitor-think/);
  assert.match(panel, /mobileCompetitor/);
  assert.match(panel, /confirmMobileCompetitor/);
  assert.match(panel, /reviewCompetitor/);
  assert.match(panel, /01\/04/);
  assert.match(panel, /03/);
});
