# h50-c02 渠道缺报来源展示 · 简报

## 交付物

| 文件 | 说明 |
| --- | --- |
| `coverage-gap-report.mjs` | 独立 ES 模块，零依赖，输出可插入页面的 HTML 片段（不含 `<script>`），附带可卸载的筛选表单接线器 |
| `coverage-gap-report.test.mjs` | `node:test` 离线单测，31 项 |
| `BRIEF.md` | 本简报 |

## 本轮修正（验收）

1. `status` 新增中文映射：缺报、部分、完整、未接入、权限不足、无数据；原有英文映射全部保留。
2. 新增 `wireFilterForm`：切换筛选后立即重新渲染，焦点回到同名的筛选控件；整体可卸载。
3. “完整”状态的显示文案由原来的“已报”改为“完整”，和中文输入保持一致。
4. 测试从 20 项增加到 31 项，简报同步更新。

## 接口

```js
import { renderCoverageReport, wireFilterForm } from './coverage-gap-report.mjs';

// 方式一：只要 HTML
const html = renderCoverageReport(coverage, {
  filters: { day: '2026-12-01', store: ['示例店A'], platform: '平台甲' }, // 均可省略；字符串或数组；空值表示全部
  idPrefix: 'cov',        // 同页多实例时区分 id，非法字符会被清除
  title: '渠道缺报来源',
});

// 方式二：渲染并接管筛选表单和键盘导航
const ctl = wireFilterForm(container, coverage, {
  filters: {},                          // 初始筛选
  idPrefix: 'cov',
  onFilterChange: (filters) => {},      // 用户切换筛选后回调（可选，用于宿主持久化）
});
ctl.update({ day: '2026-12-02' });     // 宿主主动改筛选；焦点原本在筛选控件上则保持，否则不抢焦点
ctl.getFilters();                       // 当前筛选（副本）
ctl.destroy();                          // 卸载监听，可重复调用
```

输入：`coverage[{ day, rows: [{ store, platform, status, reason, gapSource, value }] }]`。
另导出 `escapeHtml`、`normalizeStatus`、`classifyValue`、`flattenCoverage`、`filterRows`、`summarize`、`nextRowIndex`、`attachKeyboardNav`、`STATUS`、`GAP_COLUMNS`。

## status 映射

| 内部键 | 中文输入 | 英文输入（不区分大小写） | 展示列 | 数值 |
| --- | --- | --- | --- | --- |
| `missing` | 缺报 | missing / absent / unreported | 缺报 | 一律显示缺失 |
| `partial` | 部分 | partial | 部分 | 有数值时显示，并标“部分值” |
| `not_connected` | 未接入 | not_connected / unconnected | 未接入 | 一律显示缺失 |
| `no_permission` | 权限不足 | no_permission / forbidden / permission_denied | 权限不足 | 一律显示缺失 |
| `no_data` | 无数据 | no_data / nodata | 缺报列，单元格显示“无数据” | 一律显示缺失 |
| `ok` | 完整 | ok / reported / complete | 四个缺口列都为空 | 正常显示，0 标“真实零” |
| `unknown` | 其他任意值 | 其他任意值 | 四个缺口列都为空，原因列标出原始值 | 一律显示缺失 |

输入两端的空白（含全角空格）会被去掉。“无数据”没有单独占一列，表格仍是四个缺口列；在汇总里它和“缺报”分开计数，只有出现时才显示。

## 展示规则

- 表格列依次为：日期、店铺、平台、缺报、部分、未接入、权限不足、缺报来源、原因、数值。
- **缺失不填零**：所有表示缺失的状态，即使上游带了数值（包括 0），也显示“— 缺失”；`null`、`undefined`、`NaN`、`Infinity`、字符串和对象也都当作缺失，不做隐式转数字。
- **真实零**：只有 `number` 类型的 `0`（含 `-0`）在完整或部分状态下才显示为 `0`，并加“真实零”标签。
- 缺口行的来源或原因为空时显示“未注明”。行按日期、店铺、平台排序；汇总计数基于筛选后的结果。
- 所有文本和属性值都会转义 `& < > " '` 以及反引号，包括通过筛选控件传回的值。
- 空态分两种：`data-empty="no-data"`（没有任何数据）和 `data-empty="no-match"`（筛选后没有结果），均带 `role="status"`。即使是空态，筛选表单也会保留，方便继续切换。
- 格式无效的记录会被跳过，并提示“已跳过 N 条”；`coverage` 不是数组（且不是 null/undefined）时抛出 `TypeError`；不修改输入。
- 键盘浏览：表格区域 `role="region"` 且 `tabindex="0"`；行使用漫游 tabindex；可用 ↑/↓/Home/End 逐行移动；行头用 `th scope="row"`，筛选控件有 `label for` 关联。

## 筛选接线器行为

- 事件委托挂在 `container` 上，所以 `innerHTML` 重建后不需要重新绑定。只响应 `day`、`store`、`platform` 三个 `select[data-filter]` 的 `change`，其他控件的 `change` 一律忽略。
- 每次重新渲染前会先解绑旧的键盘导航，渲染后再绑定新的，不会残留监听。
- 重建 DOM 会让原来聚焦的 select 失效，所以渲染后会把焦点移到新生成的同名 select 上；选出空结果时也一样。
- 已接线的表单带 `data-unwired="false"`，`destroy()` 后改回 `"true"`。`destroy()` 会移除 `change`、`submit` 和键盘监听；之后再调用 `update()` 返回 `false`，不再写入 DOM。
- 表单的 `submit`（例如按回车）会被阻止，避免页面跳转。
- 传入的 `container` 不能监听事件时，抛出 `TypeError`。

## 测试结果

命令（仅本目录）：`node --test coverage-gap-report.test.mjs`
环境：Node v26.7.0
结果：tests 31 / pass 31 / fail 0 / skipped 0，耗时约 472ms。

新增 11 项测试：中文映射 1 项、中文状态渲染 1 项、接线器 9 项。接线器测试覆盖首次渲染、切换后焦点恢复、空结果时的焦点、键盘导航换绑、`update` 的焦点策略、忽略无关事件和阻止提交、转义、卸载、非法容器。

## 未接线项

1. **真实浏览器**：接线器和键盘导航只在测试里自建的最小模拟 DOM 上验证过（这个模拟 DOM 在重写 innerHTML 时会丢焦点，和浏览器一致），没有在真实浏览器或 jsdom 中跑过。
2. **多选筛选**：表单是单选 `select`；数组形式的多选筛选只能通过 `update()` 或初始 `filters` 传入，表单上会把命中的项都标成选中，但用户无法在界面上直接多选。
3. **重渲染粒度**：每次切换筛选都整块替换 `innerHTML`。表格内的行焦点和滚动位置不会保留，只恢复筛选控件的焦点。
4. **读屏播报**：切换筛选后结果条数没有通过 `aria-live` 单独播报，空态依赖 `role="status"`。也没有用真实屏幕阅读器验收。
5. **样式**：只输出 `cov-*` 类名和 `data-*` 钩子，不带 CSS。
6. **数据源**：没有接任何真实接口，测试全部使用虚构、脱敏的样例；上游字段到 `status` 的映射需要接入方确认，尤其是“无数据”应不应该和“缺报”合并。
7. **数值格式**：使用 `Intl.NumberFormat('zh-CN')`（千分位，最多保留 6 位小数），没有单位和币种处理。
