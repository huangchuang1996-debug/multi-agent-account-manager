# h50-c09 无障碍键盘检查 · 简报

## 交付物（仅本目录）

| 文件 | 说明 |
| --- | --- |
| `keyboard-a11y.mjs` | 零依赖 ES 模块：键盘行为控制器、静态检查器、行为审计器、浏览器端口适配、离线假 DOM |
| `keyboard-a11y.test.mjs` | `node:test` 离线测试，44 条 |
| `BRIEF.md` | 本简报 |

所有 DOM 访问都经注入的端口（port）进行；测试只用 `createFakeDom()` 和虚构的「示例订单面板」，不依赖任何真实业务数据。

## 能力与关键设计

**Tab 顺序**：`computeTabOrder` 与浏览器规则一致，正 tabindex 升序排在前面，其余按文档顺序；`hidden`、`inert`、`display:none`、原生 `disabled`（含 `fieldset[disabled]`）都会排除。工具栏和 listbox 使用漫游 tabindex，整组只占一个停靠点，并记住上次所在项。控制器在面板内自行决定 Tab 落点；到达面板边界时不拦截，焦点交还浏览器。

**工具栏 / 列表**：方向键遵循 `aria-orientation`。工具栏默认循环，listbox 默认不循环，可用 `data-kb-wrap` 覆盖；Home/End 也支持。原生 `disabled` 项跳过；`aria-disabled` 项可以聚焦（便于发现），但不能激活。焦点在文本框内时不劫持方向键和 Space。listbox 的单选和多选（`aria-multiselectable`）会自动维护 `aria-selected`。

**模态框**：`openModal` 会移除 `hidden`，焦点落到 `initialFocus` 或第一个可 Tab 项；没有可聚焦内容时，由容器（`tabindex=-1`）接住焦点。Tab 和 Shift+Tab 在框内循环；焦点被移到框外时会拉回；框外点击会被吞掉，不触发激活。按 Esc 只关闭栈顶一层，长按 Esc 的 repeat 事件会被忽略。焦点恢复的候选顺序为：`restoreTo`、打开者、`fallbackFocus`、下层模态框最后的焦点、面板第一个可 Tab 项；打开者已被移除或禁用时会自动降级到下一个候选。

**Enter/Space 不重复触发**：
- Enter 在 keydown 时激活，Space 在 keyup 时激活，并且要求按下和松开发生在同一目标上。
- repeat 事件一律不激活。
- 控制器会对按键事件 `preventDefault`，抑制浏览器自己派发的合成 click。
- 对仍然漏发合成 click 的实现，同一目标在 `dedupeMs`（默认 400ms）内收到的 `detail=0` click 会被吞掉，长按期间窗口持续续期；`detail≥1` 的真实点击不受影响。
- 控制器在 document 捕获阶段监听 click，并对它 `stopPropagation`。`onActivate` 是唯一的激活出口，宿主不要再给元素单独绑 click。

**禁用安全**：`disabled`、`aria-disabled`（含祖先继承）、处于模态框背后，这三种情况下键盘和指针都不会激活；Space 按下后目标变成禁用，松开时同样不会激活。拦截原因通过 `controller.on('blocked')` 上报，可能的值有 `disabled`、`inert`、`duplicate`、`repeat`、`ime`、`focus-moved`。

**输入法安全**：以下按键全部忽略：
- `isComposing` 为真的按键；
- `keyCode === 229` 的按键；
- `compositionstart` 到 `compositionend` 之间的按键；
- `compositionend` 之后 `imeGraceMs`（默认 80ms）内的 Enter、Esc、Space（针对 Safari 补发提交键的问题）。

组字中途如果失焦、没有收到 `compositionend`，下一次 focusin 会自动解锁，键盘不会被永久锁死。

**静态检查器 `inspectKeyboard(port, root, { expectedOrder })`**：返回 `{ ok, issues, tabOrder }`。规则代码如下：
- `positive-tabindex`
- `roving-tabstops`
- `group-missing-name`
- `listbox-option-role`
- `listbox-empty`
- `non-focusable-activatable`
- `missing-accessible-name`
- `weak-accessible-name`
- `nested-interactive`
- `aria-hidden-focusable`
- `duplicate-id`
- `modal-missing-aria-modal`
- `modal-missing-name`
- `modal-no-focusable`
- `expected-order-mismatch`

建议在 `controller.start()` 之后调用，此时漫游组已经同步。

**行为审计器 `auditKeyboardBehavior(fakeDom, controller, cfg)`**：在假 DOM 上按脚本驱动键盘，依次检查：
- Tab 正向、反向顺序；
- 模态框打开后焦点进入、焦点陷阱、Esc 关闭并恢复焦点；
- Enter、Space、长按 Enter 都只触发一次；
- 禁用项不会被激活；
- 组字时的 Enter 和 Esc 被忽略。

正确接线的面板在三种假浏览器下都能全部通过：默认、漏发 click、Safari 式输入法。测试里另写了一个故意做错的实现（键盘与 click 双接线、没有输入法守卫、Esc 不恢复焦点），审计器能把这些缺陷逐项报出来。

## 宿主接入示例（浏览器，未在本环境执行）

```html
<div id="panel" role="region" aria-label="示例订单面板">
  <div role="toolbar" aria-label="操作">
    <button id="tb-new">新建</button>
    <button id="tb-edit" aria-disabled="true">编辑</button>
    <button id="tb-filter">筛选</button>
  </div>
  <input id="search" type="search" aria-label="搜索">
  <ul role="listbox" aria-label="订单">
    <li role="option" id="opt-1">示例订单 A-001</li>
    <li role="option" id="opt-2">示例订单 A-002</li>
  </ul>
  <button id="open-dialog">打开详情</button>
  <div id="dialog" role="dialog" aria-modal="true" aria-labelledby="dlg-title" hidden>
    <h2 id="dlg-title">订单详情</h2>
    <input id="dlg-note" aria-label="备注">
    <button id="dlg-ok">确定</button>
    <button id="dlg-cancel">取消</button>
  </div>
</div>
<script type="module">
  import { createDomPort, createKeyboardController, inspectKeyboard } from './keyboard-a11y.mjs';

  const port = createDomPort(document);
  const root = document.getElementById('panel');
  const $ = (id) => document.getElementById(id);

  const actions = {
    'open-dialog': () => kb.openModal($('dialog'), { initialFocus: $('dlg-note') }),
    'dlg-ok': () => kb.closeModal('confirm'),
    'dlg-cancel': () => kb.closeModal('cancel'),
  };

  const kb = createKeyboardController({
    port,
    root,
    fallbackFocus: () => $('search'),
    onActivate(node, { source }) {
      // 键盘与指针已合并去重：这里是唯一的激活入口，不要再给元素单独绑 click
      actions[node.id]?.();
    },
  }).start();

  kb.on('blocked', ({ node, reason }) => console.debug('[kb] blocked', node.id, reason));

  // 开发期自检：动态增删节点后先 kb.sync() 再检查
  const report = inspectKeyboard(port, root);
  if (!report.ok) console.table(report.issues.map(({ code, severity, id, message }) => ({ code, severity, id, message })));

  // 卸载面板时：kb.stop();
</script>
```

接入要点：
1. 动态增删工具栏或列表项之后调用 `kb.sync()`。
2. 模态框关闭时统一走 `kb.closeModal(reason)`，焦点才会恢复。
3. 原生 checkbox、radio、select 交由浏览器处理，变化请监听 `change`。
4. 想让浏览器自己管理面板内的 Tab，可传 `manageTab: false`，模态框内仍然会做焦点陷阱。

## 测试结果

命令（只在本目录执行）：`node --test keyboard-a11y.test.mjs`，Node v26.7.0。

```
ℹ tests 44
ℹ pass 44
ℹ fail 0
ℹ duration_ms ≈130
```

覆盖范围：Tab 顺序与边界放行、工具栏和列表的方向键与停靠点记忆、模态框的陷阱 / 嵌套 / Esc repeat / 焦点恢复降级、Enter/Space 去重（含漏发 click 和长按）、禁用（含祖先继承、按下后才禁用）、输入法（组字、Safari 补发、229、中途失焦）、生命周期、端口校验、静态检查器的全部规则、行为审计正例与反例、`createDomPort` 的映射（用假 document 测试）。

## 未接线项 / 已知限制

1. **真实浏览器未验证**：`createDomPort` 只用假 document 测过映射关系。浏览器真实的默认动作（例如 Chrome/Firefox/Safari 在 Space keydown 上 `preventDefault` 后是否还派发 click）没有实测，由 `dedupeMs` 兜底。
2. **读屏软件未验证**：NVDA、JAWS、VoiceOver 的虚拟光标会派发 `detail=0` 的 click。如果在键盘激活后 400ms 内对同一元素触发，会被当作重复吞掉。实际影响很小，但没有用真实读屏软件测过。
3. **样式可见性**：只识别 `display:none`、`hidden`、`inert`。`visibility:hidden`、零尺寸、`content-visibility`、以及 Shadow DOM 内部的遍历（只取了 `composedPath()[0]` 作为事件目标）都没有处理。
4. **未实现的模式**：listbox 的 `aria-activedescendant` 焦点管理（检查器能识别这种模式，但控制器不驱动它）、首字母 typeahead、RTL 下左右键反转、grid、tree、menu 的完整键盘模型、`fieldset` 首个 `legend` 内控件的禁用例外。
5. **整页 inert**：模态框打开时，只把面板范围内的点击当作背景处理；页面其他区域的点击不拦截（focusin 会被拉回）。如果需要整页 inert，应由宿主给兄弟节点加 `inert`。
6. **宿主侧未接线**：示例 HTML 只是文档样例，没有在任何真实页面、应用或业务系统中加载或部署。
