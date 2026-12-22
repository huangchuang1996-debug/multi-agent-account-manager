import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// PRISM1222-H10 集成合成测试：人设编辑过期基线语义。
// 虚构群组/成员/正文，不触达真实席位、账号、平台、生产数据。
// 语义要求：编辑基线必须保持在用户开始编辑时所见的服务端正文；
// 提交前状态被并发改写为 B 时，过期保存/撤销必须明确冲突失败，
// 不得静默替换/删除 B；未按过的 pristine 路径保持活态推导兼容。

const here = dirname(fileURLToPath(import.meta.url));
const result = await build({
  stdin: {
    contents: 'export { saveGroupPersonaConfig, revokeGroupPersonaConfig } from "./src/prism-team";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const impl = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));

const MEMBER = { providerId: "cue", uuid: "u-fiction-1" };
const PID = "linlan";
const BODY_A = "基线正文A：排班以交接单为准。";
const BODY_B = "并发正文B：他处已改成新口径。";
const CONFLICT_RE = /已被他处修改|冲突|不一致/;

function snapWith(body) {
  return {
    settings: {},
    approvalActions: [],
    approvalEvents: [],
    groupChats: [
      {
        id: "g-fiction-1",
        members: [{ ...MEMBER }],
        personaConfigs: body == null ? [] : [{ member: { ...MEMBER }, personaId: PID, body, updatedAtMs: 1 }],
      },
    ],
  };
}

function keyOf(m) {
  return `${m.providerId}:${m.uuid}`;
}

/** 模拟后端：update 按 Rust 语义原子比对 expected_body；revoke 无比对直接删。 */
function makeCtx(initial) {
  let snap = initial;
  const calls = [];
  return {
    calls,
    mutate(fn) {
      fn(snap);
    },
    invoke: async (cmd, args) => {
      calls.push({ cmd, args: JSON.parse(JSON.stringify(args ?? {})) });
      const g = snap.groupChats.find((x) => x.id === args.groupId);
      if (!g) throw new Error("未找到对应的群聊");
      if (cmd === "update_group_persona_config") {
        const curC = (g.personaConfigs ?? []).find((c) => keyOf(c.member) === keyOf(args.member));
        const curBody = curC?.body ?? "";
        const curPid = curC?.personaId ?? "";
        if (curBody !== args.expectedBody || curPid !== (args.expectedPersonaId ?? "")) {
          throw new Error("人设配置在编辑期间已被他处修改，拒绝静默覆盖；请重新打开最新内容再编辑");
        }
        g.personaConfigs = (g.personaConfigs ?? []).filter((c) => keyOf(c.member) !== keyOf(args.member));
        g.personaConfigs.push({ member: { ...args.member }, personaId: args.personaId, body: args.body.trim(), updatedAtMs: 2 });
        return snap;
      }
      if (cmd === "revoke_group_persona_config") {
        // 模拟新后端：锁内原子身份比对（personaId+body），不符即拒绝且丝毫不改
        const curC = (g.personaConfigs ?? []).find((c) => keyOf(c.member) === keyOf(args.member));
        if (!curC) throw new Error("该成员在本项目群内没有人设配置可撤销");
        const curBody = curC.body;
        const curPid = curC.personaId;
        if (curBody !== args.expectedBody || curPid !== (args.expectedPersonaId ?? "")) {
          throw new Error("人设配置在编辑期间已被他处修改，拒绝静默撤销；请重新打开最新内容再操作");
        }
        g.personaConfigs = (g.personaConfigs ?? []).filter((c) => keyOf(c.member) !== keyOf(args.member));
        return snap;
      }
      throw new Error("unknown cmd " + cmd);
    },
    getState: () => snap,
    setState: (s) => {
      snap = s;
    },
  };
}

function liveBody(ctx, groupId = "g-fiction-1") {
  const g = ctx.getState().groupChats.find((x) => x.id === groupId);
  return (g.personaConfigs ?? []).find((c) => keyOf(c.member) === keyOf(MEMBER))?.body ?? "";
}

test("成功路径：基线A编辑后提交，后端收到真实基线A，写后回读验证通过", async () => {
  const ctx = makeCtx(snapWith(BODY_A));
  await impl.saveGroupPersonaConfig(ctx, {
    groupId: "g-fiction-1",
    member: { ...MEMBER },
    personaId: PID,
    body: BODY_A + "（本人补充一句）",
    expectedBody: BODY_A,
    expectedPersonaId: PID,
  });
  const call = ctx.calls.find((c) => c.cmd === "update_group_persona_config");
  assert.ok(call, "必须真实调用 update_group_persona_config");
  assert.equal(call.args.expectedBody, BODY_A, "传给后端的比对基线必须是编辑起点A，而非提交时活态");
  assert.equal(call.args.expectedPersonaId, PID, "比对身份须含 personaId");
  assert.equal(liveBody(ctx), BODY_A + "（本人补充一句）");
});

test("过期保存：编辑期间状态A→B，携带基线A的保存必须冲突失败且B不被替换", async () => {
  const ctx = makeCtx(snapWith(BODY_A));
  // 用户基于A编辑期间，他处把服务端改成B
  ctx.mutate((s) => {
    const c = s.groupChats[0].personaConfigs[0];
    c.body = BODY_B;
  });
  await assert.rejects(
    impl.saveGroupPersonaConfig(ctx, {
      groupId: "g-fiction-1",
      member: { ...MEMBER },
      personaId: PID,
      body: BODY_A + "（过期编辑）",
      expectedBody: BODY_A,
      expectedPersonaId: PID,
    }),
    CONFLICT_RE,
    "过期保存必须抛出冲突类错误"
  );
  assert.equal(liveBody(ctx), BODY_B, "B 不得被静默替换");
});

test("pristine 兼容：未显式给基线时按活态推导，正常保存仍可用", async () => {
  const ctx = makeCtx(snapWith(BODY_A));
  await impl.saveGroupPersonaConfig(ctx, {
    groupId: "g-fiction-1",
    member: { ...MEMBER },
    personaId: PID,
    body: BODY_A + "（新写）",
  });
  assert.equal(liveBody(ctx), BODY_A + "（新写）");
});

test("撤销成功路径：所见即基线且与服务端一致，撤销执行并回读确认缺席", async () => {
  const ctx = makeCtx(snapWith(BODY_A));
  await impl.revokeGroupPersonaConfig(ctx, {
    groupId: "g-fiction-1",
    member: { ...MEMBER },
    expectedBody: BODY_A,
    expectedPersonaId: PID,
  });
  assert.equal(liveBody(ctx), "", "撤销后配置缺席");
  assert.ok(ctx.calls.some((c) => c.cmd === "revoke_group_persona_config"), "一致时必须真实调用撤销");
});

test("过期撤销：所见A但服务端已是B，撤销必须在调用后端前拒绝且不动B", async () => {
  const ctx = makeCtx(snapWith(BODY_A));
  ctx.mutate((s) => {
    s.groupChats[0].personaConfigs[0].body = BODY_B;
  });
  await assert.rejects(
    impl.revokeGroupPersonaConfig(ctx, {
      groupId: "g-fiction-1",
      member: { ...MEMBER },
      expectedBody: BODY_A,
      expectedPersonaId: PID,
    }),
    CONFLICT_RE,
    "过期撤销必须抛出冲突类错误"
  );
  assert.equal(
    ctx.calls.filter((c) => c.cmd === "revoke_group_persona_config").length,
    0,
    "过期撤销不得触达后端"
  );
  assert.equal(liveBody(ctx), BODY_B, "B 不得被静默删除");
});

test("身份比对：正文相同但 personaId 被并发改写，保存必须冲突", async () => {
  const ctx = makeCtx(snapWith(BODY_A));
  ctx.mutate((s) => {
    s.groupChats[0].personaConfigs[0].personaId = "strategy-dot";
  });
  await assert.rejects(
    impl.saveGroupPersonaConfig(ctx, {
      groupId: "g-fiction-1",
      member: { ...MEMBER },
      personaId: PID,
      body: BODY_A,
      expectedBody: BODY_A,
      expectedPersonaId: PID,
    }),
    CONFLICT_RE,
    "同文异 persona 必须按身份冲突"
  );
  assert.equal(ctx.getState().groupChats[0].personaConfigs[0].personaId, "strategy-dot", "并发 persona 不被覆盖");
});

test("原子撤销：前端缓存A守卫放行，提交前后端已并发改B，后端原子拒绝且B保留", async () => {
  const ctx = makeCtx(snapWith(BODY_A));
  // 前端快照仍是A（守卫按缓存放行），模拟 invoke 到达前后端已被并发改写为B：
  const origInvoke = ctx.invoke;
  let first = true;
  ctx.invoke = async (cmd, args) => {
    if (first && cmd === "revoke_group_persona_config") {
      first = false;
      ctx.mutate((s) => {
        s.groupChats[0].personaConfigs[0].body = BODY_B;
      });
    }
    return origInvoke(cmd, args);
  };
  await assert.rejects(
    impl.revokeGroupPersonaConfig(ctx, {
      groupId: "g-fiction-1",
      member: { ...MEMBER },
      expectedBody: BODY_A,
      expectedPersonaId: PID,
    }),
    CONFLICT_RE,
    "后端必须原子拒绝过期撤销"
  );
  assert.equal(liveBody(ctx), BODY_B, "B 在锁内比对下保留");
});

test("身份比对：撤销时 personaId 被并发改写同样冲突", async () => {
  const ctx = makeCtx(snapWith(BODY_A));
  ctx.mutate((s) => {
    s.groupChats[0].personaConfigs[0].personaId = "strategy-dot";
  });
  await assert.rejects(
    impl.revokeGroupPersonaConfig(ctx, {
      groupId: "g-fiction-1",
      member: { ...MEMBER },
      expectedBody: BODY_A,
      expectedPersonaId: PID,
    }),
    CONFLICT_RE
  );
  assert.equal(liveBody(ctx), BODY_A, "正文保留");
  assert.equal(ctx.getState().groupChats[0].personaConfigs[0].personaId, "strategy-dot", "并发 persona 保留");
});

test("接线静态断言：main.ts 基线捕获/草稿保留/显式重载/保存撤销传基线", () => {
  const main = readFileSync(join(here, "..", "src", "main.ts"), "utf8");
  assert.match(main, /personaEdits\?: Record</, "modal 类型携带逐成员编辑条目");
  assert.match(main, /baselineBody/, "条目含编辑起点基线");
  assert.match(main, /脏条目|draftBody !== ex\.baselineBody/, "脏条目跨重渲染保留逻辑在场");
  assert.match(main, /data-persona-reload-provider/, "显式重载按钮在场");
  assert.match(main, /expectedBody: editEntry\?\.baselineBody/, "保存传编辑起点基线");
  assert.match(main, /expectedBody: seenBody/, "撤销传所见基线");
  assert.match(main, /delete currentModal\.personaEdits/, "成功后条目复归镜像");
  assert.match(main, /editEntry\.conflicted = true/, "冲突标记保留草稿提示");
});

test("接线静态断言：prism-team.ts 封装契约——显式基线优先、撤销先守后调、后端比对不弱化", () => {
  const team = readFileSync(join(here, "..", "src", "prism-team.ts"), "utf8");
  assert.match(team, /expectedBody\?: string/, "封装接受显式基线");
  assert.match(team, /args\.expectedBody\?\? personaConfigFor\(live, memberKey\)/, "显式基线优先于活态推导");
  assert.match(team, /拒绝静默撤销/, "过期撤销前端守卫在场");
  assert.match(team, /validatePersonaConfigReadback/, "写后回读验证保留");
  assert.match(team, /snapshotInvoke\(ctx, "update_group_persona_config"/, "保存仍经受信命令");
  assert.match(team, /expectedPersonaId/, "封装携带 personaId 身份比对");
});

test("接线静态断言：Rust 锁内原子身份比对（save+revoke）与命令接线", () => {
  const gc = readFileSync(join(here, "..", "src-tauri", "src", "session_manager", "group_chat.rs"), "utf8");
  const lib = readFileSync(join(here, "..", "src-tauri", "src", "lib.rs"), "utf8");
  assert.match(gc, /expected_persona_id: String/, "save/revoke 携带 personaId 基线参数");
  const revokeFn = gc.slice(gc.indexOf("pub async fn revoke_group_persona_config"));
  assert.ok(revokeFn.indexOf("expected_body") >= 0, "revoke 携带 body 基线参数");
  assert.match(revokeFn, /current_body != expected_body|current_persona_id != expected_persona_id|!= expected/, "revoke 锁内比对在场");
  assert.match(revokeFn, /拒绝静默撤销/, "revoke 原子冲突文案在场");
  assert.match(lib, /expected_persona_id: String/, "lib.rs 命令参数接线");
  const tests = readFileSync(join(here, "..", "src-tauri", "src", "session_manager", "tests.rs"), "utf8");
  assert.match(tests, /persona_revoke_stale_baseline_rejected_atomically|stale.*revoke|revoke.*stale/is, "Rust 单元覆盖过期撤销在场");
});
