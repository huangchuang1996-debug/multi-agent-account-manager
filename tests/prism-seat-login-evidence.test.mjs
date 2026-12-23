import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// 跨设备登录证据分层（登录同步优先单）：
// - 每设备每席状态按证据分级，源机已登录绝不冒充目标机已登录
// - 可用判定须全链：授权关系匹配+目标设备本人授权+同席身份匹配+只读验证成功
// - 撤销后旧端旧回执不得恢复授权；无匹配绝不操作；断线/证据过期标待核
const bundle = await build({
  entryPoints: ["src/prism-seat-login-evidence.ts"],
  bundle: true, write: false, platform: "node", format: "esm",
});
const fresh = async (tag) => import("data:text/javascript;base64," + Buffer.from(
  Buffer.from(bundle.outputFiles[0].contents).toString("utf8") + "\n//" + tag,
).toString("base64"));

function memStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    _map: map,
  };
}

const KEY = "test-sync-group";
const MAC = "mac-studio"; // Mac 非 084——084 是五店机 ops 角色，Mac 独立身份（误分类修正）
const LENOVO = "lenovo-notebook";
const STORE5 = "merchant-windows-01"; // 五店机（ops 角色 084）
const seatKey = { providerId: "muse", uuid: "muse-01-uuid" };
const META_FP = "meta-account-fp-a1b2"; // 平台身份指纹（脱敏哈希形状）

function dirEntry(device, overrides = {}) {
  return {
    account: seatKey, alias: "01 总控", available: true,
    positions: ["p-zongkong"], memberNames: ["01"],
    hostDeviceId: device, hostDeviceName: device, updatedAtMs: 1000,
    ...overrides,
  };
}

// ---------- 状态分层 ----------
test("state ladder: directory presence alone is directory_only, never usable", async () => {
  const m = await fresh("ladder-1");
  const s = memStorage();
  m.upsertDirectoryEntry(s, KEY, dirEntry(MAC, { available: false }), 1000);
  const v = m.evaluateSeatLogin(s, KEY, seatKey, MAC, 2000);
  assert.equal(v.state, "directory_only");
  assert.equal(v.usable, false);

  // 本端有登录自报但无身份回读：已有本地独立登录≠授权可用——目标身份未知
  const s2 = memStorage();
  m.upsertDirectoryEntry(s2, KEY, dirEntry(MAC, { available: true }), 1000);
  const v2 = m.evaluateSeatLogin(s2, KEY, seatKey, MAC, 2000);
  assert.equal(v2.state, "identity_unknown");
  assert.equal(v2.usable, false);
  assert.match(v2.reason, /身份未知/);
});

test("host offline does not count as usable even with available self-report", async () => {
  const m = await fresh("ladder-2");
  const s = memStorage();
  m.upsertDirectoryEntry(s, KEY, dirEntry(MAC), 1000);
  // 心跳过期（updatedAt 1000，评估时刻远超心跳窗）
  const v = m.evaluateSeatLogin(s, KEY, seatKey, MAC, 1000 + 20 * 60 * 1000);
  assert.notEqual(v.usable, true, "offline host cannot be usable");
  assert.match(v.state, /stale|offline|unknown/, "stale evidence must be explicit");
});

test("source device login never implies target device login (核心诚实纪律)", async () => {
  const m = await fresh("honest-1");
  const s = memStorage();
  // Mac 完整证据链：可用自报+身份指纹+只读验证
  m.upsertDirectoryEntry(s, KEY, dirEntry(MAC), 1000);
  m.attestIdentity(s, KEY, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });
  m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "chat-history-readback", atMs: 1200 });
  const macView = m.evaluateSeatLogin(s, KEY, seatKey, MAC, 2000);
  assert.equal(macView.usable, true, "source device with full chain is usable");

  // Lenovo 无任何本机证据——Mac 的证据绝不延伸
  const lenovoView = m.evaluateSeatLogin(s, KEY, seatKey, LENOVO, 2000);
  assert.equal(lenovoView.usable, false, "target device must not inherit source login");
  assert.match(lenovoView.state, /unknown|absent|directory_only|auth_pending/, "target honestly unknown/pending");
});

// ---------- 全链可用判定 ----------
test("usable requires the full evidence chain; missing any link blocks", async () => {
  const m = await fresh("chain-1");
  const s = memStorage();
  m.upsertDirectoryEntry(s, KEY, dirEntry(MAC), 1000);
  // 缺身份指纹：只读验证通过也不够
  m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "chat-history-readback", atMs: 1200 });
  let v = m.evaluateSeatLogin(s, KEY, seatKey, MAC, 2000);
  assert.equal(v.usable, false, "no identity fingerprint -> not usable");
  assert.match(v.reason, /身份/);

  // 补身份、缺验证
  const s2 = memStorage();
  m.upsertDirectoryEntry(s2, KEY, dirEntry(MAC), 1000);
  m.attestIdentity(s2, KEY, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });
  v = m.evaluateSeatLogin(s2, KEY, seatKey, MAC, 2000);
  assert.equal(v.usable, false, "no read-only verification -> not usable");
  assert.match(v.reason, /验证/);
});

test("identity mismatch (同名异号) never operates", async () => {
  const m = await fresh("chain-mismatch");
  const s = memStorage();
  m.upsertDirectoryEntry(s, KEY, dirEntry(MAC), 1000);
  m.attestIdentity(s, KEY, { deviceId: MAC, account: seatKey, identityFp: "meta-account-fp-DIFFERENT", atMs: 1100 });
  m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "chat-history-readback", atMs: 1200 });
  // 席位期望身份指纹登记为 META_FP（席位身份登记）
  m.registerSeatIdentity(s, KEY, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  const v = m.evaluateSeatLogin(s, KEY, seatKey, MAC, 2000);
  assert.equal(v.usable, false, "mismatched identity must never be usable");
  assert.match(v.state, /mismatch/, "explicit mismatch state");
});

test("identity switch invalidates prior attestations (切换身份)", async () => {
  const m = await fresh("chain-switch");
  const s = memStorage();
  m.upsertDirectoryEntry(s, KEY, dirEntry(MAC), 1000);
  m.registerSeatIdentity(s, KEY, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  m.attestIdentity(s, KEY, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });
  m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "chat-history-readback", atMs: 1200 });
  assert.equal(m.evaluateSeatLogin(s, KEY, seatKey, MAC, 2000).usable, true, "baseline usable");
  // 身份切换：指纹变更——此前验证全数失效
  m.attestIdentity(s, KEY, { deviceId: MAC, account: seatKey, identityFp: "meta-account-fp-NEW", atMs: 2100 });
  const v = m.evaluateSeatLogin(s, KEY, seatKey, MAC, 2200);
  assert.equal(v.usable, false, "identity switch invalidates prior verification");
});

// ---------- 撤销纪律 ----------
test("revocation: old receipts never reinstate authorization (撤销后旧回执不得复权)", async () => {
  const m = await fresh("revoke-1");
  const s = memStorage();
  m.upsertDirectoryEntry(s, KEY, dirEntry(MAC), 1000);
  m.registerSeatIdentity(s, KEY, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  m.attestIdentity(s, KEY, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });
  m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "chat-history-readback", atMs: 1200 });
  assert.equal(m.evaluateSeatLogin(s, KEY, seatKey, MAC, 2000).usable, true);

  m.revokeSeatAuthorization(s, KEY, { deviceId: MAC, account: seatKey, atMs: 3000, reason: "本人撤销" });
  let v = m.evaluateSeatLogin(s, KEY, seatKey, MAC, 3100);
  assert.equal(v.usable, false, "revoked: not usable");
  assert.match(v.state, /revoked/);

  // 迟到的旧回执（撤销前时间戳）不得复权
  m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "chat-history-readback", atMs: 1500 });
  v = m.evaluateSeatLogin(s, KEY, seatKey, MAC, 3200);
  assert.equal(v.usable, false, "late pre-revocation receipt must not reinstate");
});

// ---------- 三实例离线重放 ----------
test("three independent instances converge via event replay; Mac usable does not leak to 五店机", async () => {
  const mMac = await fresh("t3-mac");
  const mLenovo = await fresh("t3-lenovo");
  const mStore = await fresh("t3-store5");
  const sMac = memStorage(), sLenovo = memStorage(), sStore = memStorage();

  // Mac 产生完整证据链并导出事件
  mMac.upsertDirectoryEntry(sMac, KEY, dirEntry(MAC), 1000);
  mMac.registerSeatIdentity(sMac, KEY, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  mMac.attestIdentity(sMac, KEY, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });
  mMac.attestVerification(sMac, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "chat-history-readback", atMs: 1200 });
  const events = mMac.exportEvents(sMac, KEY);
  assert.ok(events.length >= 3, "events exported for sync");

  // Lenovo/五店机离线后重放——收敛同一事实视图
  for (const [m, s] of [[mLenovo, sLenovo], [mStore, sStore]]) {
    for (const ev of events) m.applyEvent(s, KEY, ev);
  }
  const macOnLenovo = mLenovo.evaluateSeatLogin(sLenovo, KEY, seatKey, MAC, 2000);
  assert.equal(macOnLenovo.usable, true, "replicated evidence: Mac viewable as usable from Lenovo");
  const storeView = mStore.evaluateSeatLogin(sStore, KEY, seatKey, STORE5, 2000);
  assert.equal(storeView.usable, false, "五店机 itself still not usable without own evidence");

  // 幂等重放：重复应用同一事件流不改变结论
  for (const ev of events) mStore.applyEvent(sStore, KEY, ev);
  const again = mStore.evaluateSeatLogin(sStore, KEY, seatKey, MAC, 2000);
  assert.equal(again.usable, true, "replay idempotent");
});

test("revocation replays across instances: revoked on Mac propagates, no resurrection", async () => {
  const mMac = await fresh("t4-mac");
  const mStore = await fresh("t4-store");
  const sMac = memStorage(), sStore = memStorage();
  mMac.upsertDirectoryEntry(sMac, KEY, dirEntry(MAC), 1000);
  mMac.registerSeatIdentity(sMac, KEY, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  mMac.attestIdentity(sMac, KEY, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });
  mMac.attestVerification(sMac, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "chat-history-readback", atMs: 1200 });
  for (const ev of mMac.exportEvents(sMac, KEY)) mStore.applyEvent(sStore, KEY, ev);
  assert.equal(mStore.evaluateSeatLogin(sStore, KEY, seatKey, MAC, 2000).usable, true);

  mMac.revokeSeatAuthorization(sMac, KEY, { deviceId: MAC, account: seatKey, atMs: 3000, reason: "测试撤销" });
  const revEvents = mMac.exportEvents(sMac, KEY).filter((e) => e.kind === "revoke");
  assert.equal(revEvents.length, 1, "revocation exported as event");
  for (const ev of revEvents) mStore.applyEvent(sStore, KEY, ev);
  const v = mStore.evaluateSeatLogin(sStore, KEY, seatKey, MAC, 3100);
  assert.equal(v.usable, false, "revocation propagates across instances");
  assert.match(v.state, /revoked/);
});

// ---------- A/B 混淆 ----------
test("A/B confusion: same alias different uuid are distinct seats, never merged", async () => {
  const m = await fresh("ab-1");
  const s = memStorage();
  const seatB = { providerId: "muse", uuid: "muse-01-uuid-B" };
  m.upsertDirectoryEntry(s, KEY, dirEntry(MAC), 1000);
  m.registerSeatIdentity(s, KEY, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  m.attestIdentity(s, KEY, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });
  m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "chat-history-readback", atMs: 1200 });
  // 同别名不同 uuid 的 B 席无任何证据——A 的证据绝不串用
  const vB = m.evaluateSeatLogin(s, KEY, seatB, MAC, 2000);
  assert.equal(vB.usable, false, "same-alias different-uuid must not inherit A's evidence");
});

// ---------- 指令关键用例补充 ----------

test("both Windows operate independently with Mac OFF (Mac 全程缺席)", async () => {
  const mLenovo = await fresh("win-lenovo");
  const mStore = await fresh("win-store");
  const sLenovo = memStorage(), sStore = memStorage();

  // Lenovo 自建全链证据（席位身份登记经同步到达）——Mac 从未参与
  mLenovo.upsertDirectoryEntry(sLenovo, KEY, dirEntry(LENOVO), 1000);
  mLenovo.registerSeatIdentity(sLenovo, KEY, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  mLenovo.attestIdentity(sLenovo, KEY, { deviceId: LENOVO, account: seatKey, identityFp: META_FP, atMs: 1100 });
  mLenovo.attestVerification(sLenovo, KEY, { deviceId: LENOVO, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "chat-history-readback", atMs: 1200 });

  // 事件经同步服务流向五店机（Mac OFF：零 Mac 事件）
  const events = mLenovo.exportEvents(sLenovo, KEY);
  for (const ev of events) mStore.applyEvent(sStore, KEY, ev);

  // 五店机独立建本端链
  mStore.upsertDirectoryEntry(sStore, KEY, dirEntry(STORE5), 1050);
  mStore.attestIdentity(sStore, KEY, { deviceId: STORE5, account: seatKey, identityFp: META_FP, atMs: 1150 });
  mStore.attestVerification(sStore, KEY, { deviceId: STORE5, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "chat-history-readback", atMs: 1250 });

  const lenovoSelf = mLenovo.evaluateSeatLogin(sLenovo, KEY, seatKey, LENOVO, 2000);
  assert.equal(lenovoSelf.usable, true, "Lenovo independently usable without Mac");
  const storeSelf = mStore.evaluateSeatLogin(sStore, KEY, seatKey, STORE5, 2000);
  assert.equal(storeSelf.usable, true, "五店机 independently usable without Mac");
  const storeSeesLenovo = mStore.evaluateSeatLogin(sStore, KEY, seatKey, LENOVO, 2000);
  assert.equal(storeSeesLenovo.usable, true, "五店机可见 Lenovo 已授权（同步证据）");
  // Mac 视角缺席：无任何 Mac 证据——双 Windows 判定从不依赖 Mac
  const macView = mStore.evaluateSeatLogin(sStore, KEY, seatKey, MAC, 2000);
  assert.equal(macView.usable, false, "Mac absent: no evidence, honestly not usable");
});

test("no manual PASS: manual or undeclared-origin verification rejected at intake", async () => {
  const m = await fresh("nomanual-1");
  const s = memStorage();
  m.upsertDirectoryEntry(s, KEY, dirEntry(MAC), 1000);
  m.registerSeatIdentity(s, KEY, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  m.attestIdentity(s, KEY, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });

  // 手工 PASS：入证即拒
  assert.equal(m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "manual", atMs: 1200 }), false,
    "manual PASS rejected at intake");
  // 未声明来源：入证即拒
  assert.equal(m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", atMs: 1250 }), false,
    "undeclared-origin verification rejected");
  // 伪造 readback 经回放注入：回放通道同样校验 origin 字段存在——但来源真实性
  // 依赖生产接缝只从真实回读产出（见接线文档）；本层保证非 readback 不计
  const v = m.evaluateSeatLogin(s, KEY, seatKey, MAC, 2000);
  assert.equal(v.usable, false, "no valid verification -> not usable");
  assert.equal(v.state, "auth_pending");
});

test("late results after revocation never resurrect; post-revoke chain re-authorizes honestly", async () => {
  const m = await fresh("late-1");
  const s = memStorage();
  m.upsertDirectoryEntry(s, KEY, dirEntry(MAC), 1000);
  m.registerSeatIdentity(s, KEY, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  m.attestIdentity(s, KEY, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });
  m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "rb", atMs: 1200 });
  m.revokeSeatAuthorization(s, KEY, { deviceId: MAC, account: seatKey, atMs: 3000, reason: "撤销测试" });
  // 迟到旧回执（撤销前时间）——不得复权
  m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "rb", atMs: 1500 });
  assert.equal(m.evaluateSeatLogin(s, KEY, seatKey, MAC, 3100).state, "revoked");

  // 撤销后重新授权：新身份回读+新验证全链在撤销之后——诚实恢复
  m.attestIdentity(s, KEY, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 3200 });
  m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "rb", atMs: 3300 });
  const v = m.evaluateSeatLogin(s, KEY, seatKey, MAC, 3400);
  assert.equal(v.usable, true, "post-revoke full chain re-authorizes honestly");
  assert.equal(v.state, "verified");
});

test("verification expiry marks stale for recheck, never fabricates continuity", async () => {
  const m = await fresh("expiry-1");
  const s = memStorage();
  m.upsertDirectoryEntry(s, KEY, dirEntry(MAC), 1000);
  m.registerSeatIdentity(s, KEY, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  m.attestIdentity(s, KEY, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });
  m.attestVerification(s, KEY, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "rb", atMs: 1200 });
  // 目录心跳仍新鲜（假设持续上报），但验证证据远超 30 分钟窗
  m.upsertDirectoryEntry(s, KEY, dirEntry(MAC), 1200 + 31 * 60 * 1000);
  const v = m.evaluateSeatLogin(s, KEY, seatKey, MAC, 1200 + 31 * 60 * 1000 + 1000);
  assert.equal(v.usable, false);
  assert.equal(v.state, "stale");
  assert.match(v.reason, /过期|待核/);
});

test("cross-device revocation: Lenovo revokes STORE5 authorization, revoker identity recorded", async () => {
  const m = await fresh("xrevoke-1");
  const s = memStorage();
  m.upsertDirectoryEntry(s, KEY, dirEntry(STORE5), 1000);
  m.registerSeatIdentity(s, KEY, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  m.attestIdentity(s, KEY, { deviceId: STORE5, account: seatKey, identityFp: META_FP, atMs: 1100 });
  m.attestVerification(s, KEY, { deviceId: STORE5, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "rb", atMs: 1200 });
  assert.equal(m.evaluateSeatLogin(s, KEY, seatKey, STORE5, 2000).usable, true, "precondition: usable");

  // 本人在 Lenovo 上发起、撤销五店机的授权——目标设备≠发起设备
  m.revokeSeatAuthorization(s, KEY, { deviceId: STORE5, account: seatKey, atMs: 2100, reason: "更换执行端", revokerDeviceId: LENOVO });
  const events = m.exportEvents(s, KEY);
  const revokeEv = events.find((e) => e.kind === "revoke");
  assert.equal(revokeEv.deviceId, STORE5, "target device recorded");
  assert.equal(revokeEv.payload.revokerDeviceId, LENOVO, "revoker device recorded for envelope auth");
  assert.equal(m.evaluateSeatLogin(s, KEY, seatKey, STORE5, 2200).state, "revoked");
});

// ---------- 22:34 指令六项:真实同步组隔离矩阵 ----------

test("group isolation: same-named seats in two groups never cross-contaminate", async () => {
  const m = await fresh("groups-1");
  const sA = memStorage(), sB = memStorage(); // 两个独立设备/存储
  const GROUP_A = "sync-a.example.com:user-01";
  const GROUP_B = "sync-b.example.com:user-99";
  const keyA = m.evidenceLedgerKey(GROUP_A);
  const keyB = m.evidenceLedgerKey(GROUP_B);

  // 两组同名席位(同 providerId+uuid):A 组全链 verified
  m.upsertDirectoryEntry(sA, keyA, dirEntry(MAC), 1000);
  m.registerSeatIdentity(sA, keyA, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  m.attestIdentity(sA, keyA, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });
  m.attestVerification(sA, keyA, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "rb", atMs: 1200 });

  // B 组同名席位只有目录——不得因 A 组证据泄漏而升级
  m.upsertDirectoryEntry(sB, keyB, dirEntry(MAC), 1050);
  const vB = m.evaluateSeatLogin(sB, keyB, seatKey, MAC, 2000);
  assert.equal(vB.state, "identity_unknown", "B 组同名席位不受 A 组证据影响");
  assert.equal(vB.usable, false);
  const vA = m.evaluateSeatLogin(sA, keyA, seatKey, MAC, 2000);
  assert.equal(vA.usable, true, "A 组独立可用");
});

test("source online but target absent: remote directory presence never implies target usability", async () => {
  const m = await fresh("src-online-1");
  const s = memStorage();
  const GROUP = "sync.example.com:user-01";
  const key = m.evidenceLedgerKey(GROUP);
  // Mac(源)在线且全链 verified;目标 Lenovo 无任何证据
  m.upsertDirectoryEntry(s, key, dirEntry(MAC), 1000);
  m.registerSeatIdentity(s, key, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  m.attestIdentity(s, key, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });
  m.attestVerification(s, key, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "rb", atMs: 1200 });
  assert.equal(m.evaluateSeatLogin(s, key, seatKey, MAC, 2000).usable, true, "source verified");
  const targetV = m.evaluateSeatLogin(s, key, seatKey, LENOVO, 2000);
  assert.equal(targetV.usable, false, "target absent: source online never implies target usable");
  // 他端目录可见而本端无登记:identity_unknown 且理由明示「他端已登录不等于本端已登录」——
  // 这正是「Mac 同席在线、目标 Windows 无授权」时来源与本端必须区分的语义
  assert.equal(targetV.state, "identity_unknown");
  assert.match(targetV.reason, /不等于本端/);
  // 他端目录在簿时,任意无登记设备一致得到「仅见他端目录」——不随设备名漂移
  const neverSeen = m.evaluateSeatLogin(s, key, seatKey, "never-seen-device", 2000);
  assert.equal(neverSeen.state, "identity_unknown");
  // absent 仅当该席位全网无任何目录事件(全新账本)
  const sEmpty = memStorage();
  assert.equal(m.evaluateSeatLogin(sEmpty, key, seatKey, LENOVO, 2000).state, "absent");
});

test("group switch late events: inbox entries only merge into their own group ledger", async () => {
  const m = await fresh("grpswitch-1");
  const s = memStorage();
  const GROUP_A = "sync-a.example.com:user-01";
  const GROUP_B = "sync-b.example.com:user-99";
  const keyA = m.evidenceLedgerKey(GROUP_A);
  const keyB = m.evidenceLedgerKey(GROUP_B);

  // A 组期间构造事件并导出(模拟 rust inbox 落地形状)
  m.upsertDirectoryEntry(s, keyA, dirEntry(MAC), 1000);
  const eventsA = m.exportEvents(s, keyA);
  const inboxEntries = eventsA.map((ev) => ({ groupKey: GROUP_A, receivedAtMs: 1100, event: ev }));

  // 切组到 B 后迟到的 A 组 inbox——不得合入 B 组账本
  const appliedToB = m.applyInboxEntries(s, GROUP_B, inboxEntries);
  assert.equal(appliedToB, 0, "late group-A events never merge into group-B ledger");
  assert.equal(m.exportEvents(s, keyB).length, 0, "group-B ledger stays empty");

  // 同组归组:A 组账本正常合并(幂等——已存在不重计)
  const appliedToA = m.applyInboxEntries(s, GROUP_A, inboxEntries);
  assert.equal(appliedToA, 0, "already-present events idempotent");
});

test("isolated revocation: revoke in group A never affects group B same-named seat", async () => {
  const m = await fresh("isorevoke-1");
  const s = memStorage();
  const GROUP_A = "sync-a.example.com:user-01";
  const GROUP_B = "sync-b.example.com:user-99";
  const keyA = m.evidenceLedgerKey(GROUP_A);
  const keyB = m.evidenceLedgerKey(GROUP_B);
  for (const [key, t0] of [[keyA, 1000], [keyB, 1050]]) {
    m.upsertDirectoryEntry(s, key, dirEntry(MAC), t0);
    m.registerSeatIdentity(s, key, { account: seatKey, expectedIdentityFp: META_FP, atMs: t0 - 100 });
    m.attestIdentity(s, key, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: t0 + 100 });
    m.attestVerification(s, key, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "rb", atMs: t0 + 200 });
  }
  assert.equal(m.evaluateSeatLogin(s, keyA, seatKey, MAC, 2000).usable, true);
  assert.equal(m.evaluateSeatLogin(s, keyB, seatKey, MAC, 2000).usable, true);

  m.revokeSeatAuthorization(s, keyA, { deviceId: MAC, account: seatKey, atMs: 3000, reason: "A组撤销" });
  assert.equal(m.evaluateSeatLogin(s, keyA, seatKey, MAC, 3100).state, "revoked", "A revoked");
  assert.equal(m.evaluateSeatLogin(s, keyB, seatKey, MAC, 3100).usable, true, "B unaffected by A revocation");
});

test("source process exit: two independent processes with isolated storages, bidirectional readback after restart", async () => {
  // 进程隔离模拟:两个模块实例+两个独立存储,经"同步服务"(事件搬运)交换
  const m1 = await fresh("proc-1");
  const m2 = await fresh("proc-2");
  const sP1 = memStorage(), sP2 = memStorage();
  const GROUP = "sync.example.com:user-01";
  const key = m1.evidenceLedgerKey(GROUP);

  // P1(源):建链 verified,事件经同步流向 P2
  m1.upsertDirectoryEntry(sP1, key, dirEntry(MAC), 1000);
  m1.registerSeatIdentity(sP1, key, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  m1.attestIdentity(sP1, key, { deviceId: MAC, account: seatKey, identityFp: META_FP, atMs: 1100 });
  m1.attestVerification(sP1, key, { deviceId: MAC, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "rb", atMs: 1200 });
  const sync1 = m1.exportEvents(sP1, key).map((ev) => ({ groupKey: GROUP, receivedAtMs: 1300, event: ev }));
  m2.applyInboxEntries(sP2, GROUP, sync1);
  assert.equal(m2.evaluateSeatLogin(sP2, key, seatKey, MAC, 2000).usable, true, "P2 sees P1 verified");

  // P2 建自己本端链,反向流回 P1——双向回读
  m2.upsertDirectoryEntry(sP2, key, dirEntry(LENOVO), 1400);
  m2.registerSeatIdentity(sP2, key, { account: seatKey, expectedIdentityFp: META_FP, atMs: 900 });
  m2.attestIdentity(sP2, key, { deviceId: LENOVO, account: seatKey, identityFp: META_FP, atMs: 1500 });
  m2.attestVerification(sP2, key, { deviceId: LENOVO, account: seatKey, verifierSeat: "03", result: "pass", origin: "readback", evidenceDetail: "rb", atMs: 1600 });
  const sync2 = m2.exportEvents(sP2, key)
    .filter((ev) => ev.deviceId === LENOVO) // 出站只推本端事件(防回环)
    .map((ev) => ({ groupKey: GROUP, receivedAtMs: 1700, event: ev }));
  m1.applyInboxEntries(sP1, GROUP, sync2);
  assert.equal(m1.evaluateSeatLogin(sP1, key, seatKey, LENOVO, 2000).usable, true, "P1 reads back Lenovo chain");

  // 源进程退出:P1 模块与存储整体销毁,P2 不受影响继续独立工作
  const sP1Restart = memStorage(); // P1 冷启动空存储
  assert.equal(m2.evaluateSeatLogin(sP2, key, seatKey, MAC, 3000).usable, true, "P2 unaffected by P1 exit");
  // P1 重启:从同步服务重放恢复(事件流是唯一事实源,非内存)
  const m1r = await fresh("proc-1-restart");
  m1r.applyInboxEntries(sP1Restart, GROUP, sync1);
  m1r.applyInboxEntries(sP1Restart, GROUP, sync2);
  assert.equal(m1r.evaluateSeatLogin(sP1Restart, key, seatKey, MAC, 3000).usable, true, "P1 restart replays own chain");
  assert.equal(m1r.evaluateSeatLogin(sP1Restart, key, seatKey, LENOVO, 3000).usable, true, "P1 restart reads Lenovo chain");
});

test("syncGroupKeyFromCloudAccount: no official authorization means null, never fabricated group", async () => {
  const m = await fresh("grpkey-1");
  assert.equal(m.syncGroupKeyFromCloudAccount(null), null);
  assert.equal(m.syncGroupKeyFromCloudAccount({ loggedIn: false, serverUrl: "https://sync.example.com", userId: "u1" }), null, "logged out -> null");
  assert.equal(m.syncGroupKeyFromCloudAccount({ loggedIn: true, serverUrl: "", userId: "u1" }), null, "empty url -> null");
  assert.equal(m.syncGroupKeyFromCloudAccount({ loggedIn: true, serverUrl: "https://sync.example.com", userId: "" }), null, "empty uid -> null");
  assert.equal(
    m.syncGroupKeyFromCloudAccount({ loggedIn: true, serverUrl: "https://sync.example.com", userId: "u1" }),
    "https://sync.example.com:u1",
    "real group key derived only from official cloud account"
  );
});
