# 折光 R76 私有开发批次 1221
隔离导入 R76 工作源文件，省略发布工作流和开发历史。主分支为另一版本。仅在此私有仓库开发；所有任务通过后由 Devin 在 prism1221/integration 集成，禁止直接写 main。20 个 Devin，8 个 Cursor。
## 公共验收
自然中文群聊，点名只发给选中成员，普通问答和成员VM不得拼入桌面协议，电脑控制逐次核目的、设备和授权。06主聊不动。任务ID、成员、目标、轮次、代次匹配，送达不等于完成，写入结果不明先核。Mac、Windows、手机同单同版，撤销优先，断线重放无双写。七云01/02/03/04/05/10/11部署包需支持预检、灰度、回滚，境外业务统一Vultr出口，境内业务统一五店机出口，禁止不受控回落。真实账号12月22日上午10点由用户协同验收。此阶段只开发、离线测试，不发验证码、不碰商家和生产网络、不读取凭据、不安装插件、不付费扩容。不要委托子任务。共同文件只改指定职责，禁止全文件格式化。测试证据不能冒充实机验收。
## 分工
- [A00](A00.md) Devin SWE-2.1 Max · 冻结现有差异，构造脱敏的“各自 VM 查云 02”输入和纯聊天输入
- [A01](A01.md) Devin SWE-2.1 Max · M/group_chat.rs:4395、4696、4896 分别覆盖并行及普通分支
- [A02](A02.md) Devin SWE-2.1 Max · M/notes_desktop_tools.rs:942 与 R/desktop_tools.rs:218 将在线设备发现和本轮工具授权分开
- [A03](A03.md) Devin SWE-2.1 Max · M/direct_chat.rs:1793、2392、3916 三处统一决策，覆盖单聊、旁聊、重试
- [A04](A04.md) Devin SWE-2.1 Max · M/notes_desktop_tools.rs:1833–1878 核 WebView 主机更新与旧提示缓存
- [A05](A05.md) Devin SWE-2.1 Max · M/notes_desktop_tools.rs:1172、1681、1879、2130 核执行端，R/context_guard.rs 保留材料边界
- [A06](A06.md) Devin SWE-2.1 Max · M/group_chat.rs:4759、4966 及 M/group_execution.rs 按实际传输路径检查正文与系统内容
- [A07](A07.md) Devin SWE-2.1 Max · 对纯文本渠道移除强制代码块、默认本机和外发教程
- [A08](A08.md) Devin SWE-2.1 Max · M/prism_dispatch.rs 与群目标解析分开维护成员号、设备和目标云
- [A09](A09.md) Devin SWE-2.1 Max · 明确引用绑定原消息
- [B01](B01.md) Devin SWE-2.1 Max · M/group_chat.rs:2785 核聊天完成文本与执行终态的消费方，M/group_execution.rs 拆分送达与执行
- [B02](B02.md) Devin SWE-2.1 Max · 按任务、成员、目标、尝试和代次关联旁聊与群聊
- [B03](B03.md) Devin SWE-2.1 Max · 后台审批进入统一待办，拒绝、过期和撤回均回填
- [B04](B04.md) Devin SWE-2.1 Max · F/group-timing.ts 分段计时，群里同单折叠，展开看人和证据
- [B05](B05.md) Devin SWE-2.1 Max · 复用 F/prism-decisions.ts，拍板范围绑定目标、动作、到期和撤销
- [B06](B06.md) Devin SWE-2.1 Max · 分别验证断线重连、进程重启和结果不明
- [C01](C01.md) Devin SWE-2.1 Max · F/prism-ops-status-sync.ts 沿用脱敏事实、generation 与 receiptId
- [C02](C02.md) Devin SWE-2.1 Max · M/project_sync.rs、cloud_sync.rs 与 F/prism-project-sync.ts 验证版本冲突和取消
- [C03](C03.md) Devin SWE-2.1 Max · 在执行端核唯一持有者和最新代次，过期端禁止继续写
- [C04](C04.md) Devin SWE-2.1 Max · R/hive_lark.rs 对接同一任务的暂停和回执，保留现有权限
- [D01](D01.md) Cursor Grok 4.7 High Fast · M/ops_schedule.rs、F/prism-ops-schedule.ts 核十路清单和旧调度来源
- [D02](D02.md) Cursor Grok 4.7 High Fast · M/ops_report.rs 分开业务日、采集时间、交易日和来源版本
- [D03](D03.md) Cursor Grok 4.7 High Fast · 隔离超时补采队列和十分钟增量队列
- [D04](D04.md) Cursor Grok 4.7 High Fast · 评价草稿优先平台模板，生日券、商品整改、未决评价按业务对象核销
- [E01](E01.md) Cursor Grok 4.7 High Fast · R/prism_devices.rs、F/prism-mobile-collect.ts 建设备领取和收回测试
- [E02](E02.md) Cursor Grok 4.7 High Fast · 动作绑定当前画面版本，限定公开页面，核对返回变化
- [E03](E03.md) Cursor Grok 4.7 High Fast · 区分 Chromium 外部唤起、站内升级、授权、业务整改和未知
- [E04](E04.md) Cursor Grok 4.7 High Fast · 云机就绪条件拆成资源、桌面、授权、同店读取、交接