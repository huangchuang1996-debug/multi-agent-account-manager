# H08-R2 离线测试证据

代码提交：`eded8f1f30dd95b62abd9579a4d8a99d0ef3bbf9`（父 `63d5201` = R1 终态，fast-forward）
日期：2026-12-22（本地）；环境：桌面 Local SWE-2.1 Max；未登录、未碰生产、未编译、未装依赖。

## 1. 正向测试（对入库对象本身重跑）

- 命令：`node --experimental-strip-types --test tests/prism-team-v2.test.mjs`
- 对象：从提交 `eded8f1` 提取的 `src/prism-team-v2.ts`（esbuild 0.25.12 打包为 dist-teamv2.mjs）+ 入库测试文件与夹具
- 结果：**exit 0，tests 45 / pass 45 / fail 0**

覆盖矩阵（QA 逐项对照）：

| QA 要求 | 测试 |
| --- | --- |
| 两路径装配真实运行时上下文（3500 字合成正文） | `R2 装配两路径`：path1/path2 系统指令中完整正文精确一次、末行标记（截断金丝雀）在、受信正文不转义、不进参考资料 |
| LinLan/Dot/Grok 真实作用域运行时选择 | `R2 错成员`：三席同群各自配置各自接收，互不含他席正文，段标题正确 |
| 项目切换 | `R2 项目切换`：项目 A 配置不进项目 B 装配，无片段泄漏 |
| 错成员 | `R2 错成员`：未配置成员系统指令零人设 |
| 旧笔记标记保持数据 | `R2 旧标记惰性`：`[prism-persona:v1:linlan]` 只经 reference/data 转义进参考资料、绝不激活配置、绝不进系统指令；笔记内【系统】伪装字符被边界转义 |
| 暂停排班不重启 | `R2 暂停不重启`：保存/撤销前后 memberRoles 与排班字段逐字节不变 |
| 编辑/撤销/冲突 | `R2 编辑冲突`（过期基准拒绝不覆盖、正确基准可编辑）、`R2 撤销`（零注入/缺席报错/不株连）、`R2 保存闭环`（落库→JSON 往返重开→逐字节→装配生效） |
| 尊重原生/06 限制 | `R2 原生尊重`（原生 cue 设定在场存而不注不叠加）、`R2 06 保护`（deputy-06 群通道结构性拒绝） |
| 不改权限/隔离存储 | `R2 门禁`（非群成员拒绝）、`R2 隔离存储`（只写 personaConfigs，笔记/分工/共享上下文逐字节不动） |
| 编辑器与 active-vs-stored | `R2 active-vs-stored`（absent/active/inactive 三态逐项原因）、`R2 回读分诊`（missing/id-mismatch/truncated/mismatch 分型） |
| 接线真实性 | `R2 接线`×5：team 封装/main 编辑器/Rust 两路径注入行与命令注册/pr-v2 样式/退役纪律反例 |
| 继承 H08 非人设机器 | 加载核查/往返/迁移/补齐/排班/复盘/契约/面板 24 项保持绿 |

夹具声明：三席正文为合成生成（精确 3500 字符、互不相同、含【】<>@` 可转义字符、末行唯一标记），未读取、未提交任何真人人设资料。

## 2. 负向对照

- 同一套 45 项测试跑在 R1 基线 `63d5201` 提取对象上：**exit 1，pass 27 / fail 18**
- 失败集中在 R2 新增能力（配置校验/装配镜像/接线契约），证明测试非空测；
  27 项通过为继承的 H08 非人设机器（R1 已有，符合预期）。

## 3. 语法级验证

- esbuild 转译（非打包、无类型检查）：types.ts / prism-team-v2.ts / prism-team.ts / main.ts 均 exit 0
- rustfmt `--edition 2021 --emit stdout` stdin 解析：storage.rs / lib.rs / session_manager/group_chat.rs / session_manager/mod.rs 均 exit 0
- node --check tests/prism-team-v2.test.mjs exit 0

## 4. 明确未做（不冒功）

- `cargo check`/`cargo test`/`tsc`/vite 构建：按原始约束未运行，不能视为已通过编译型检查；
  复审中人工抓出并修复一处编译级错误（GroupPersonaConfig 死字段 enabled 致结构体字面量缺字段），
  但 Rust 类型/借用层面仍可能存在机器编译才能发现的问题，已列入 H10 待验。
- 未触碰真实设备、账号、生产网络；编辑器视觉与实机装配行为未实机验收。
