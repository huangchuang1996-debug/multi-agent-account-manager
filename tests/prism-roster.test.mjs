// node --test tests/prism-roster.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const compiled = await build({
  stdin: { contents: 'export * from "./src/prism-team";export * from "./src/prism-ui";', resolveDir: process.cwd() },
  write: false, bundle: true, format: "esm", platform: "node",
});
const p = await import("data:text/javascript;base64," + Buffer.from(compiled.outputFiles[0].contents).toString("base64"));

function fixture(role = "owner") {
  return {
    platform: "macos", settings: { teamModeEnabled: role !== "owner" },
    teamSession: role ? { role, username: "tester", positions: [] } : null,
    accounts: Array.from({ length: 6 }, (_, index) => ({
      providerId: index ? "muse" : "dot", uuid: String(index), alias: "QA" + index, createdAtMs: index,
      authState: "authenticated", quotaPercent: index * 10 + 50,
    })),
    externalAgents: [], providers: ["muse", "dot"].map(id => ({ id, enabled: true })),
    workOrders: [], groupChats: [], accountErrors: [],
  };
}

test("owner and team admin can reach all ten cards without changing saved bindings", () => {
  for (const mode of ["owner", "admin"]) {
    const state = fixture(mode);
    const routes = p.directMemberRoutes(state);
    assert.equal(routes.size, 10);
    assert.equal(routes.get("lead").account.providerId, "dot");
    assert.equal([...routes.values()].filter(r => r.shared).length, 8);
    assert.ok(p.effectivePrismMembers(state).every(member => !member.account));
    const html = p.renderPrismPage(state, "prism-newchat");
    assert.equal(html.match(/data-prism-open-member=/g).length, 10);
    assert.equal(html.match(/data-prism-tpl-create=/g).length, 4);
    assert.equal(html.match(/class="pr-avatars"/g).length, 4);
    assert.ok(!html.includes("未绑账号") && html.includes("共用"));
    assert.ok(p.renderPrismSidebar(state, "prism-newchat", 0).includes("本机 · 全部管理权限") || mode === "admin");
    assert.deepEqual(p.directMemberRoutes({ ...state, accounts: [...state.accounts].reverse() }), routes);
  }
});

test("explicit route wins and each group account is unique", () => {
  const state = fixture();
  state.prismMembers = p.effectivePrismMembers(state);
  state.prismMembers[0].account = { providerId: "muse", uuid: "2" };
  assert.equal(p.directMemberRoutes(state).get("lead").account.uuid, "2");
  for (const template of p.effectiveTeamTemplates(state)) {
    const members = template.roles.map(role => state.prismMembers.find(m => m.id === role.roleId));
    const { bound, unbound } = p.bindAccountsForMembers(state, members);
    assert.equal(unbound.length, 0);
    assert.equal(new Set(bound.map(b => p.accountKeyId(b.account))).size, 6);
    assert.equal(bound[0].account.uuid, "2");
    assert.equal(bound[1].account.uuid, "5");
  }
});

test("restricted sessions never inherit admin routes or controls", () => {
  for (const role of [null, "readonly", "member"]) {
    const state = fixture(role);
    assert.equal(p.directMemberRoutes(state).size, 0);
    assert.equal(p.teamGate(state).canAdmin, false);
    if (role !== "member") {
      const html = p.renderPrismPage(state, "prism-newchat");
      assert.doesNotMatch(html, /data-pr-member-add|data-prism-tpl-create/);
    }
  }
});

test("skip signed out, exhausted, expired, disabled and broken accounts", () => {
  const state = fixture();
  state.accounts[0].authState = "logged_out";
  state.accounts[1].quotaPercent = 0;
  state.accounts[2].cookieExpiresAtMs = 1;
  state.accountErrors.push({ ...state.accounts[3], message: "offline" });
  state.accounts[4].quotaPercent = 15;
  const notices = p.prismNotifications(state);
  assert.equal(notices.length, 2);
  assert.ok(notices.some(n => n.body.includes("剩余 15%")));
  assert.equal(p.bindAccountsForMembers(state, p.effectivePrismMembers(state)).bound[0].account.uuid, "5");
  state.providers[0].enabled = false;
  assert.equal(p.directMemberRoutes(state).size, 0);
});

test("explicit CLI remains available to the owner but is never recruited by a message", () => {
  const state = fixture();
  state.accounts = [];
  state.externalAgents = [{ id: "test", kind: "local_cli" }];
  const members = p.effectivePrismMembers(state);
  assert.equal(p.directMemberRoutes(state).size, 0);
  assert.equal(p.bindAccountsForMembers(state, members).bound.length, 0);
  members[0].account = { providerId: "cli", uuid: "test" };
  assert.equal(p.bindAccountsForMembers(state, members).bound.length, 1);
  assert.equal(p.bindAccountsForMembers(state, members, { allowExternalAgents: false }).bound.length, 0);
});

test("native template IDs and legacy fallback IDs display the same short captions", () => {
  const state = fixture();
  for (const prefix of ["prism-team-", "prism-tpl-"]) {
    state.teamTemplates = p.PRISM_DEFAULT_TEAM_TEMPLATES.map(t => ({ ...t, id: t.id.replace("prism-tpl-", prefix) }));
    const html = p.renderPrismPage(state, "prism-newchat");
    for (const caption of ["方向判断", "受众反馈", "分镜、摄影", "交互与动效演示"]) assert.ok(html.includes(caption));
  }
});

test("a template click creates one group, binds distinct roles and confirms workflow only on success", async () => {
  const original = globalThis.document;
  try {
    for (const failAt of [null, "update_group_knowledge", "update_group_workflow"]) {
      const state = fixture();
      const tpl = p.effectiveTeamTemplates(state)[0];
      let click;
      const button = { dataset: { prismTplCreate: tpl.id }, addEventListener: (_, fn) => { click = fn; } };
      globalThis.document = {
        querySelectorAll: selector => selector === "[data-prism-tpl-create]" ? [button] : [],
        querySelector: () => null,
      };
      const calls = [];
      const messages = [];
      p.bindPrismEvents({
        getState: () => state, rerender() {}, isGroupEligible: () => true,
        notice: msg => messages.push(msg), closeModal() {}, setGroupsView: () => calls.push("show"),
        async callCommand(cmd, args) {
          calls.push(cmd);
          if (cmd === failAt) return false;
          if (cmd === "create_group_chat") {
            state.groupChats.push({ id: "local", ...args, messages: [], memberRoles: [] });
          } else {
            assert.equal(args.groupId, "local");
            Object.assign(state.groupChats[0], args);
          }
          return true;
        },
      });
      click();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(state.groupChats.length, 1);
      assert.deepEqual(calls.slice(0, 3), ["create_group_chat", "show", "update_group_knowledge"]);
      if (failAt) {
        assert.match(messages.at(-1), /失败/);
        assert.ok(!messages.some(m => m.startsWith("已建群")));
      } else {
        const g = state.groupChats[0];
        assert.equal(p.groupForTemplate(state, tpl).id, "local");
        assert.equal(g.memberRoles.length, 6);
        assert.equal(p.parsePrismRoleId(g.memberRoles[0].role), "lead");
        assert.deepEqual(g.commander, g.memberRoles[0].member);
        assert.equal(calls.at(-1), "update_group_workflow");
        assert.match(messages.at(-1), /^已建群/);
      }
    }
  } finally {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  }
});

test("exhausted plan with remaining top-ups stays eligible after ordinary quota, unlike a monthly cap", () => {
  const state = fixture();
  for (const a of state.accounts.slice(1, 4)) {
    a.quotaPercent = 0;
    a.quotaDetail = { planUsedPercent: 100, extraLabel: "额外的使用额度", extraUsedPercent: 9 };
  }
  assert.equal(p.prismQuota(state.accounts[1]).label, "额外剩余 91%");
  assert.equal(p.prismNotifications(state).length, 0);
  const members = p.effectivePrismMembers(state);
  const { bound } = p.bindAccountsForMembers(state, members);
  assert.equal(bound.length, 6);
  assert.deepEqual(bound.slice(0, 3).map(b => b.account.uuid), ["5", "4", "0"]);
  assert.equal(new Set([...p.directMemberRoutes(state).values()].map(r => r.account.uuid)).size, 6);
  state.accounts[1].quotaDetail.extraLabel = "本月上限";
  state.accounts[2].quotaDetail.extraUsedPercent = 100;
  assert.equal(p.bindAccountsForMembers(state, members).bound.length, 4);
  assert.equal(p.prismNotifications(state).length, 2);
});

test("group symbols stay attached to template IDs in a filtered or reordered roster", () => {
  const state = fixture();
  state.teamTemplates = [...p.PRISM_DEFAULT_TEAM_TEMPLATES].reverse().map(t => ({
    ...t, id: t.id.replace("prism-tpl-", "prism-team-"),
  }));
  const html = p.renderPrismPage(state, "prism-newchat");
  assert.doesNotMatch(html, /pr-hash/);
  for (const id of ["director-office", "content-growth", "film", "product-demo"]) {
    assert.ok(html.includes('class="pr-channel-icon ' + id + ' big"'));
  }
  try {
    p.prismPage.newChatQuery = "影像制作";
    const filtered = p.renderPrismPage(state, "prism-newchat");
    assert.match(filtered, /pr-channel-icon film big/);
    assert.doesNotMatch(filtered, /pr-channel-icon director-office/);
  } finally {
    p.prismPage.newChatQuery = "";
  }
});

test("profile summary counts distinct stores without disclosing network addresses", () => {
  const state = fixture();
  state.accounts[0].proxyUrl = "https://example.invalid";
  state.accounts[1].proxyPoolId = "fixture-pool";
  const html = p.renderProfileSummary(state);
  assert.match(html, /6 份独立网页资料/);
  assert.match(html, /4 个跟随系统网络/);
  assert.match(html, /2 个已配代理/);
  assert.doesNotMatch(html, /example.invalid|fixture-pool/);
  state.accounts[1].uuid = state.accounts[0].uuid;
  assert.match(p.renderProfileSummary(state), /资料标识异常/);
  for (const role of ["member", "readonly", null]) assert.equal(p.renderProfileSummary(fixture(role)), "");
});

test("exit badges show the current scan only and never expose addresses", async () => {
  const state = fixture();
  state.accounts[0].proxyUrl = "https://example.invalid";
  let calls = 0;
  const ctx = {
    getState: () => state, rerender() {},
    async invoke(command) {
      assert.equal(command, "check_account_exits");
      calls++;
      return state.accounts.map(({ uuid }, i) => ({
        uuid, state: i < 2 ? "shared" : "unique", group: i < 2 ? 1 : i, count: i < 2 ? 2 : 1,
      }));
    },
  };
  assert.equal(p.renderExitBadge(state, "0"), "");
  await Promise.all([p.checkAccountExits(ctx), p.checkAccountExits(ctx)]);
  assert.equal(calls, 1);
  assert.match(p.renderExitBadge(state, "0"), /共用 #1 · 2 个/);
  assert.match(p.renderExitBadge(state, "3"), /独立出口/);
  assert.match(p.renderProfileSummary(state), /测得 5 个出口/);
  p.prismPage.opsTab = "agents";
  const html = p.renderPrismPage(state, "prism-ops");
  assert.equal(html.match(/class="pr-exit shared"/g).length, 2);
  assert.doesNotMatch(html, /example.invalid/);
  state.accounts[0].proxyUrl = null;
  assert.equal(p.renderExitBadge(state, "3"), "");
  for (const role of ["member", "readonly", null]) {
    await p.checkAccountExits({ ...ctx, getState: () => fixture(role) });
    assert.equal(p.renderExitBadge(fixture(role), "0"), "");
  }
  assert.equal(calls, 1);
});

test("failed, partial and late exit checks cannot leave green badges", async () => {
  const state = fixture("admin");
  const ctx = {
    getState: () => state, rerender() {},
    async invoke() {
      return state.accounts.map(({ uuid }, i) => ({
        uuid, state: i ? "unknown" : "failed", group: 0, count: 0,
      }));
    },
  };
  await p.checkAccountExits(ctx);
  assert.match(p.renderExitBadge(state, "0"), /连接异常/);
  assert.match(p.renderExitBadge(state, "1"), /待确认/);
  await p.checkAccountExits({ ...ctx, async invoke() { throw Error("hidden"); } });
  assert.equal(p.renderExitBadge(state, "0"), "");
  assert.match(p.renderProfileSummary(state), /请重试/);
  const pending = p.checkAccountExits(ctx);
  state.teamSession.username = "other";
  await pending;
  assert.equal(p.renderExitBadge(state, "0"), "");
});

test("desktop exit check is registered for the local manager", () => {
  const read = path => readFileSync(new URL("../src-tauri/" + path, import.meta.url), "utf8");
  const capability = JSON.parse(read("capabilities/manager.json"));
  assert.equal(capability.local, true);
  assert.deepEqual(capability.webviews, ["manager"]);
  assert.ok(capability.permissions.includes("allow-check-account-exits"));
  assert.ok(read("build.rs").includes('"check_account_exits"'));
  assert.ok(read("permissions/autogenerated/check_account_exits.toml").includes('commands.allow = ["check_account_exits"]'));
});

test("composer recognizes only bound role labels and can recruit beyond four", () => {
  const key = {providerId:"muse", uuid:"one"};
  const alias = {key, alias:"Demo"};
  const group = {memberRoles:[
    {member:key,role:"小林 · 独立主审 [prism-role:audit]"},
    {member:key,role:"其他 · 未验证 [prism-role:audit] 后缀"},
    {member:{...key, uuid:"absent"},role:"缺席 · 设计 [prism-role:visual]"}
  ]};
  assert.deepEqual(p.withGroupRoles(group,[alias]).map(r => r.alias),["Demo","小林","独立主审"]);
  assert.equal(p.parseAutoTeamMarker("[auto-team:film,edit,copy,visual,red,social,product,motion,ops|测试]").positionIds.length,8);
});

test("the backend strips exactly the default recruitment block and no project notes", () => {
  assert.equal(readFileSync("src-tauri/prism/recruitment.txt", "utf8").trim(), p.PRISM_AUTO_TEAM_PROTOCOL);
});
