# PRISM1222-H08 离线测试证据

- 代码提交：`a395ed5911470cd6beecaf5b84e94380757047e6`（父 `960762fb1a909c3acc1384c2b4bdebc9242ea7d1`）
- 记录时间：2026-12-22 22:13 +0800
- 环境：macOS（本机 Mac），Node `v26.7.0`，esbuild `0.25.12`（既有会话已装，复用未新装）
- 全部验证离线运行；未接触真实设备、账号、验证码或生产网络；未运行 tsc/vite/cargo，esbuild 转译不冒充完整类型检查或构建。

## 正向测试（入库对象本身）

从提交 `a395ed5` 逐文件 `git show` 提取后重跑：

```text
node_modules/.bin/esbuild src/prism-team-v2.ts --bundle --platform=node --format=esm → exit 0
node --test tests/prism-team-v2.test.mjs → exit 0
tests 33 / pass 33 / fail 0
```

覆盖（正/反成对）：

1. 加载核查：默认播种下 strategy-dot/research-grok/merchant-ops 为 missing-member，林岚 loaded；06 纪律人设不参与成员库核查；自定义名称识别为保留；岗位为空报 position-broken；growth 岗位成员不被错认 research-grok（反例）
2. 保存回读：完整字段往返无损；缺 positionId 检出 lost（反例）
3. 迁移：lead 旧默认头衔部门总监→运营总监且自定义名不动；自定义头衔 keep-custom 不改写；copy 无映射进 needs-decision 绝不自动改（反例）；strategy-dot 空岗位修复 director；原对象非破坏；缺失补齐生成 3 席且 deputy-06 永不入库、已存在不重复（反例）
4. 注入纪律：未配置可注入且文本含标记与索引引用；已含标记 skip-native-present；deputy-06 主聊/群聊 blocked-06-channel 仅 sidechat 放行；方法关闭 skip-method-disabled 不自动重启；同人设同目标重复只留首个、未知人设拒绝；malformed 标记不算数（反例）
5. 排班去重：同岗同窗重叠只留一班且绑定账号优先；同岗不重叠与跨岗同窗合法保留（反例）；成员库同岗双绑定报重复、未绑定占位不算冲突（反例）
6. 事件复盘：30 天内 done 带岗位工单生成事件，缺岗位/在途/超期不猜（反例）；同事件同岗去重、暂停不自动重启、已完成不重开；无证据/空证据/暂停结项全拒绝（反例），证据齐放行；决策 reviewing 带证据 evidence-ready、工单事件 needs-evidence，非 reviewing 不触发（反例）
7. 契约镜像：TEAM_V2_HANDBOOK_MIRROR 与基线 src-tauri/prism/AGENTS.md 实际 15 段一致；TEAM_V2_SEEDED_ROLE_MIRROR 与 ROLE_DEFS 实际 10 席一致；每个成员库人设须有手册段落
8. 名册：V2 十二岗齐备，权限映射全部落既有岗位
9. 面板：缺失/异常可见、动作按钮仅 canWrite、XSS 转义（反例）；排班重复与复盘统计入汇总
10. 接线契约：prism-ui.ts 引入模块、面板紧跟成员编辑表单渲染行、两动作 handler 存在、save_prism_member 前过 validateMemberRoundtrip、兜底态先落库保护；prism-team.ts updateGroupMembers 经 composeGroupPersonaContext 且保留原始上下文表达式
11. 合成：绑定人设写入一次、临时招募与方法暂停不注入、已注入再合成不重复（反例）

## 负向对照

- neg-1：缺少 `src/prism-team-v2.ts` 时同一打包命令 exit 1（实现缺失测试无法构建，非空测）
- neg-2：模块在但 `src/prism-ui.ts`/`src/prism-team.ts` 为未接线基线时，33 项中恰 2 项接线契约失败（pass 31 / fail 2，exit 1），失败项精确指向接线缺失

## 语法级验证

- `esbuild src/prism-ui.ts src/prism-team.ts`（非打包转译）exit 0
- `esbuild tests/prism-team-v2.test.mjs` exit 0
- `src/prism-ui.ts` diff 为纯新增（0 行删除/改写）；`src/prism-team.ts` 除 import 外仅 updateGroupMembers 一处 8 行新增 + 1 行改用 composed.context（原表达式保留于 baseContext）

## 边界（未验证项）

- 未运行 tsc/vite 构建/cargo；不冒充类型检查或完整构建通过
- 未实机验证：面板渲染视觉效果（pr-v2-* 为新 class，无样式表条目，退化为基础排版）、save_prism_member 真实落库、注入后群聊实际表现、Dot/Grok 账号实在线行为
- 后端 Rust 未改：default_prism_members 播种逻辑未动，缺失人设由用户显式动作补齐而非静默播种
- 契约镜像为基线快照比对，后续若 AGENTS.md/ROLE_DEFS 变更须同步更新镜像
