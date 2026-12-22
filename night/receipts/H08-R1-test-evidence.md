# H08-R1 离线测试证据（项目级人设正文持久化）

证据时间：2026-12-22 01:40 前后（本地桌面 Local SWE-2.1 Max）。
基线：b1e5332eccbb86310837c6005350edcb59a6f970（prism1222/H08 最终，R1 父提交）。
代码提交：a707abcae6574f6035487820d1c77cedc8492197（prism1221/H08 首提交）。

## 通道论证（QA 缺口的核心证据）

| 通道 | 后端限制 | 3500×3 适配 | 结论 |
| --- | --- | --- | --- |
| sharedSkills.content | `sk.content.trim().chars().take(2000)`（group_chat.rs:1267 区） | 单席即截断 | 不合格 |
| sharedContext | `truncate_shared_context(&shared_context, 8000, false)` | 三席 10500+ 超帽 | 不合格 |
| memberRoles[].workNote | `mr.work_note.trim().chars().take(4000)`，逐成员注入（group_chat.rs:5531/5722） | 单席 3500+标记 ≈3563 放得下 | 唯一合规既有通道 |

注入形态如实记录：后端包成 `【只读资料 · 个人工作笔记】` 且经 `data()` 边界转义，
正文以参考材料身份逐轮到成员（非系统指令）。测试镜像 `mirrorDataEscape` 逐项
锚定 Rust data() 语义（转义锚定测试 5 组手工推导对）。

## 正向（入库对象 a707abc 提取重跑）

```
node --experimental-strip-types --test tests/prism-team-v2.test.mjs
exit=0  tests 50  pass 50  fail 0
```

## 负向对照（同套测试 + 同套夹具跑 R1 前基线 b1e5332）

```
exit=1  pass 31  fail 19
```

19 项失败覆盖全部 R1 新增断言与两条接线契约更新，证明测试非空测。

## R1 复现闭环（合成夹具，非真人人设资料）

三席（linlan/strategy-dot/research-grok）合成正文各精确 3500 UTF-16 字符、
互不相同、末行唯一标记（〖linlan-唯一末行标记-end〗等，截断金丝雀）：
播种 → composePersonaBodyNote 编辑保存 → JSON 序列化往返（模拟重开）→
extract 逐字节精确 + validatePersonaBodyReadback verified +
mirrorWorkNoteReference 注入文本中完整正文精确出现一次且末行标记在场。

## 关键正反项清单（50 项中 R1 相关 17 项）

1. 夹具自证：精确 3500/互异/末行标记独占末行
2. 转义镜像锚定：【→\u3010、换行→\n 字面、反斜杠、Tab 空格化、@` 转义
3. 复现：保存重开逐字节精确、无截断、回读 verified
4. 合成注入：成员实收文本完整正文精确一次、只读资料包装如实、末行标记在场
5. 项目 B 隔离：同账号席位 B 只有默认种子、不含 A 正文片段与末行标记
6. 席位隔离：编辑一席他席逐字节不动、未绑定席位 absent
7. 段外用户内容逐字节保留（追加与替换两路径）
8. 防静默覆盖：detectPersonaNoteConflicts 冲突/放行/未编辑不株连/纯用户笔记不扩大
9. 接线顺序证据：校验→冲突→落库→回读
10. 未授权证据：require_team_command + 仅管理页 + require_team_project_access(true) + canWrite 编辑门
11. 06 三层防护：compose/save/draft-validation 均拒 deputy-06
12. 超帽显式拒绝报数字，正边界 3500 放得下
13. 畸形五类诚实报告：开无闭/闭无开/重复段/空段/标记行注入/坏数据叠写
14. 回读分诊：missing-entry/missing-section/truncated/mismatch 各如实；截断永不 verified
15. 暂停不重启：methodEnabled=false 不播种、sharedContext 透传证据
16. 模态校验：改动畸形/超帽/未登记即报、未触碰不株连、合规 3500 放行
17. 播种纪律：缺席播种一次、重复合成 skip-native-present、临时招募/暂停/06 不播种

## 语法与打包

- esbuild 0.25.12（/tmp/f01-run 复用）bundle src/prism-team-v2.ts exit=0
- esbuild 语法检查 src/main.ts / src/prism-team.ts / src/prism-ui.ts / src/prism-team-v2.ts 均 exit=0
- node v26.7.0 --experimental-strip-types

## 未跑（约束内如实声明）

tsc/vite/cargo 未运行（不编译约束）；未实机验证模态框交互、真实落库往返、
群内注入表现；真人人设资料未读取未提交，全部合成夹具。
