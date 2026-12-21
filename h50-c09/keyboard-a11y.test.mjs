import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createFakeDom, createKeyboardController, createDomPort, computeTabOrder, inspectKeyboard,
  auditKeyboardBehavior, assertPort, syncRoving,
} from './keyboard-a11y.mjs';

// 虚构样例：订单面板（无真实业务数据）
function buildPanel(domOpts = {}, ctrlOpts = {}) {
  const dom = createFakeDom(domOpts);
  const { h } = dom;
  const root = dom.mount(h('div', { id: 'panel', role: 'region', 'aria-label': '示例订单面板' }, [
    h('div', { id: 'toolbar', role: 'toolbar', 'aria-label': '操作' }, [
      h('button', { id: 'tb-new', text: '新建' }),
      h('button', { id: 'tb-edit', text: '编辑', 'aria-disabled': 'true' }),
      h('button', { id: 'tb-del', text: '删除', disabled: true }),
      h('button', { id: 'tb-filter', text: '筛选' }),
    ]),
    h('input', { id: 'search', type: 'search', 'aria-label': '搜索' }),
    h('ul', { id: 'list', role: 'listbox', 'aria-label': '订单' }, [
      h('li', { id: 'opt-1', role: 'option', text: '示例订单 A-001' }),
      h('li', { id: 'opt-2', role: 'option', text: '示例订单 A-002' }),
      h('li', { id: 'opt-3', role: 'option', text: '示例订单 A-003', 'aria-disabled': 'true' }),
    ]),
    h('button', { id: 'open-dialog', text: '打开详情' }),
    h('div', { id: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dlg-title', hidden: true }, [
      h('h2', { id: 'dlg-title', text: '订单详情' }),
      h('input', { id: 'dlg-note', type: 'text', 'aria-label': '备注' }),
      h('button', { id: 'dlg-ok', text: '确定' }),
      h('button', { id: 'dlg-cancel', text: '取消' }),
    ]),
  ]));
  const $ = (id) => dom.byId(id);
  const activations = [];
  const ctrl = createKeyboardController({
    port: dom.port,
    root,
    onActivate(node, info) {
      const id = dom.port.attr(node, 'id');
      activations.push({ id, source: info.source });
      if (id === 'open-dialog') ctrl.openModal($('dialog'));
      else if (id === 'dlg-cancel') ctrl.closeModal('cancel');
      else if (id === 'dlg-ok') ctrl.closeModal('confirm');
    },
    ...ctrlOpts,
  }).start();
  const blocked = [];
  ctrl.on('blocked', (b) => blocked.push({ id: dom.port.attr(b.node, 'id'), reason: b.reason }));
  const countOf = (id) => activations.filter((a) => a.id === id).length;
  const activeId = () => (dom.active ? dom.port.attr(dom.active, 'id') : null);
  return { dom, root, ctrl, $, activations, blocked, countOf, activeId };
}

// ───────── Tab 顺序 ─────────

test('computeTabOrder：正 tabindex 在前，隐藏/inert/disabled/display:none 排除', () => {
  const dom = createFakeDom();
  const { h } = dom;
  const root = dom.mount(h('div', {}, [
    h('button', { id: 'a', text: 'a' }),
    h('button', { id: 'b', text: 'b', tabindex: '2' }),
    h('button', { id: 'c', text: 'c', tabindex: '1' }),
    h('button', { id: 'd', text: 'd', disabled: true }),
    h('div', { hidden: true }, [h('button', { id: 'e', text: 'e' })]),
    h('div', { inert: true }, [h('button', { id: 'f', text: 'f' })]),
    h('div', { style: 'display: none' }, [h('button', { id: 'g', text: 'g' })]),
    h('fieldset', { disabled: true }, [h('input', { id: 'i', 'aria-label': 'i' })]),
    h('span', { id: 'j', tabindex: '-1' }),
    h('a', { id: 'k', href: '#', text: 'k' }),
    h('a', { id: 'l', text: '无 href' }),
    h('input', { id: 'm', type: 'hidden' }),
  ]));
  assert.deepEqual(computeTabOrder(dom.port, root).map((n) => n.attrs.get('id')), ['c', 'b', 'a', 'k']);
});

test('面板 Tab 顺序：漫游组只占一个停靠点，关闭的模态框不在序列中', () => {
  const { dom, ctrl, $, activeId } = buildPanel();
  assert.deepEqual(ctrl.tabOrder().map((n) => n.attrs.get('id')), ['tb-new', 'search', 'opt-1', 'open-dialog']);
  dom.port.focus($('tb-new'));
  const seen = [activeId()];
  for (let i = 0; i < 3; i++) {
    const ev = dom.press('Tab');
    assert.equal(ev.defaultPrevented, true);
    seen.push(activeId());
  }
  assert.deepEqual(seen, ['tb-new', 'search', 'opt-1', 'open-dialog']);
  const shift = dom.press('Tab', { shiftKey: true });
  assert.equal(shift.defaultPrevented, true);
  assert.equal(activeId(), 'opt-1');
});

test('面板边界放行：最后一项再 Tab 不拦截，焦点交还浏览器', () => {
  const { dom, $ } = buildPanel();
  dom.port.focus($('open-dialog'));
  const ev = dom.press('Tab');
  assert.equal(ev.defaultPrevented, false);
  assert.equal(dom.active, null);
});

test('Ctrl+Tab 不被拦截', () => {
  const { dom, $, activeId } = buildPanel();
  dom.port.focus($('tb-new'));
  const ev = dom.press('Tab', { ctrlKey: true });
  assert.equal(ev.defaultPrevented, false);
  assert.equal(activeId(), 'tb-new');
});

// ───────── 工具栏 ─────────

test('工具栏方向键：跳过原生 disabled，保留 aria-disabled 可聚焦，环绕，Home/End', () => {
  const { dom, $, activeId } = buildPanel();
  dom.port.focus($('tb-new'));
  dom.press('ArrowRight');
  assert.equal(activeId(), 'tb-edit');
  dom.press('ArrowRight');
  assert.equal(activeId(), 'tb-filter');
  dom.press('ArrowRight');
  assert.equal(activeId(), 'tb-new');
  dom.press('ArrowLeft');
  assert.equal(activeId(), 'tb-filter');
  dom.press('Home');
  assert.equal(activeId(), 'tb-new');
  dom.press('End');
  assert.equal(activeId(), 'tb-filter');
  dom.press('ArrowDown');
  assert.equal(activeId(), 'tb-filter', '水平工具栏不响应上下键');
});

test('工具栏记忆停靠点：方向键移到"筛选"后 Tab 出去再 Shift+Tab 回来仍在"筛选"', () => {
  const { dom, $, activeId } = buildPanel();
  dom.port.focus($('tb-new'));
  dom.press('End');
  assert.equal($('tb-filter').attrs.get('tabindex'), '0');
  assert.equal($('tb-new').attrs.get('tabindex'), '-1');
  dom.press('Tab');
  assert.equal(activeId(), 'search');
  dom.press('Tab', { shiftKey: true });
  assert.equal(activeId(), 'tb-filter');
});

test('垂直工具栏与 data-kb-wrap=false', () => {
  const dom = createFakeDom();
  const { h } = dom;
  const root = dom.mount(h('div', { role: 'toolbar', 'aria-label': '竖排', 'aria-orientation': 'vertical', 'data-kb-wrap': 'false' }, [
    h('button', { id: 'v1', text: '1' }),
    h('button', { id: 'v2', text: '2' }),
  ]));
  createKeyboardController({ port: dom.port, root }).start();
  dom.port.focus(dom.byId('v1'));
  dom.press('ArrowUp');
  assert.equal(dom.active, dom.byId('v1'));
  dom.press('ArrowDown');
  assert.equal(dom.active, dom.byId('v2'));
  dom.press('ArrowDown');
  assert.equal(dom.active, dom.byId('v2'));
  dom.press('ArrowRight');
  assert.equal(dom.active, dom.byId('v2'));
});

test('工具栏内文本框不劫持方向键', () => {
  const dom = createFakeDom();
  const { h } = dom;
  const root = dom.mount(h('div', { role: 'toolbar', 'aria-label': 't' }, [
    h('button', { id: 'x1', text: '1' }),
    h('input', { id: 'x2', type: 'text', 'aria-label': '字号' }),
  ]));
  createKeyboardController({ port: dom.port, root }).start();
  dom.port.focus(dom.byId('x1'));
  dom.press('ArrowRight');
  assert.equal(dom.active, dom.byId('x2'));
  const ev = dom.press('ArrowLeft');
  assert.equal(ev.defaultPrevented, false);
  assert.equal(dom.active, dom.byId('x2'));
});

// ───────── 列表 ─────────

test('listbox：上下键不环绕，Enter 选择设置 aria-selected，禁用项不可选', () => {
  const { dom, $, activeId, countOf, blocked } = buildPanel();
  dom.port.focus($('opt-1'));
  dom.press('ArrowUp');
  assert.equal(activeId(), 'opt-1');
  dom.press('ArrowDown');
  dom.press('Enter');
  assert.equal(countOf('opt-2'), 1);
  assert.equal($('opt-2').attrs.get('aria-selected'), 'true');
  assert.equal($('opt-1').attrs.get('aria-selected'), 'false');
  dom.press('ArrowDown');
  dom.press('ArrowDown');
  assert.equal(activeId(), 'opt-3');
  dom.press(' ');
  assert.equal(countOf('opt-3'), 0);
  assert.equal($('opt-3').attrs.get('aria-selected'), 'false');
  assert.equal($('opt-2').attrs.get('aria-selected'), 'true');
  assert.deepEqual(blocked.at(-1), { id: 'opt-3', reason: 'disabled' });
});

test('listbox 多选：Space 切换', () => {
  const dom = createFakeDom();
  const { h } = dom;
  const root = dom.mount(h('ul', { role: 'listbox', 'aria-label': 'm', 'aria-multiselectable': 'true' }, [
    h('li', { id: 'm1', role: 'option', text: '1' }),
    h('li', { id: 'm2', role: 'option', text: '2' }),
  ]));
  createKeyboardController({ port: dom.port, root }).start();
  dom.port.focus(dom.byId('m1'));
  dom.press(' ');
  dom.advance(1000);
  dom.press('ArrowDown');
  dom.press(' ');
  assert.equal(dom.byId('m1').attrs.get('aria-selected'), 'true');
  assert.equal(dom.byId('m2').attrs.get('aria-selected'), 'true');
  dom.advance(1000);
  dom.press(' ');
  assert.equal(dom.byId('m2').attrs.get('aria-selected'), 'false');
});

// ───────── 模态框 ─────────

test('模态框：Enter 打开、焦点进入、Tab/Shift+Tab 环绕、Esc 关闭并恢复到打开者', () => {
  const { dom, ctrl, $, activeId } = buildPanel();
  dom.port.focus($('open-dialog'));
  dom.press('Enter');
  assert.equal(ctrl.activeModal(), $('dialog'));
  assert.equal($('dialog').attrs.has('hidden'), false);
  assert.equal(activeId(), 'dlg-note');
  dom.press('Tab');
  dom.press('Tab');
  assert.equal(activeId(), 'dlg-cancel');
  dom.press('Tab');
  assert.equal(activeId(), 'dlg-note');
  dom.press('Tab', { shiftKey: true });
  assert.equal(activeId(), 'dlg-cancel');
  dom.advance(1000);
  dom.press('Escape');
  assert.equal(ctrl.activeModal(), null);
  assert.equal($('dialog').attrs.has('hidden'), true);
  assert.equal(activeId(), 'open-dialog');
});

test('模态框：焦点被程序移到外部时拉回；外部点击被吞且不激活', () => {
  const { dom, ctrl, $, activeId, countOf, blocked } = buildPanel();
  dom.port.focus($('open-dialog'));
  dom.press('Enter');
  dom.press('Tab');
  assert.equal(activeId(), 'dlg-ok');
  dom.port.focus($('search'));
  assert.equal(activeId(), 'dlg-ok');
  const ev = dom.click($('tb-new'));
  assert.equal(ev.defaultPrevented, true);
  assert.equal(countOf('tb-new'), 0);
  assert.ok(blocked.some((b) => b.id === 'tb-new' && b.reason === 'inert'));
  assert.equal(activeId(), 'dlg-ok');
  assert.equal(ctrl.activeModal(), $('dialog'));
});

test('模态框：按钮关闭（Space）同样恢复焦点', () => {
  const { dom, ctrl, $, activeId } = buildPanel();
  dom.port.focus($('open-dialog'));
  dom.press('Enter');
  dom.port.focus($('dlg-cancel'));
  dom.advance(1000);
  dom.press(' ');
  assert.equal(ctrl.activeModal(), null);
  assert.equal(activeId(), 'open-dialog');
});

test('嵌套模态框：按住 Esc（repeat）只关一层', () => {
  const { dom, ctrl, $, root, activeId } = buildPanel();
  const confirm = dom.append(root, dom.h('div', { id: 'confirm', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': '确认', hidden: true }, [
    dom.h('button', { id: 'cf-yes', text: '是' }),
  ]));
  dom.port.focus($('open-dialog'));
  dom.press('Enter');
  dom.port.focus($('dlg-ok'));
  ctrl.openModal(confirm);
  assert.equal(ctrl.modalDepth(), 2);
  assert.equal(activeId(), 'cf-yes');
  dom.advance(1000);
  dom.keyDown('Escape');
  for (let i = 0; i < 5; i++) dom.keyDown('Escape', { repeat: true });
  dom.keyUp('Escape');
  assert.equal(ctrl.modalDepth(), 1);
  assert.equal(activeId(), 'dlg-ok');
  dom.press('Escape');
  assert.equal(ctrl.modalDepth(), 0);
  assert.equal(activeId(), 'open-dialog');
});

test('closeOnEscape:false 的 alertdialog 不被 Esc 关闭', () => {
  const { dom, ctrl, root } = buildPanel();
  const alert = dom.append(root, dom.h('div', { role: 'alertdialog', 'aria-modal': 'true', 'aria-label': '必须确认' }, [
    dom.h('button', { id: 'al-ok', text: '知道了' }),
  ]));
  ctrl.openModal(alert, { closeOnEscape: false });
  dom.press('Escape');
  assert.equal(ctrl.activeModal(), alert);
});

test('打开者被移除/禁用：焦点回退到 fallbackFocus 或面板首个可 Tab 项', () => {
  const { dom, ctrl, $, activeId } = buildPanel();
  dom.port.focus($('open-dialog'));
  dom.press('Enter');
  dom.remove($('open-dialog'));
  dom.advance(1000);
  dom.press('Escape');
  assert.equal(activeId(), 'tb-new');

  const p2 = buildPanel({}, { fallbackFocus: () => p2.$('search') });
  p2.dom.port.focus(p2.$('open-dialog'));
  p2.dom.press('Enter');
  p2.dom.port.setAttr(p2.$('open-dialog'), 'disabled', '');
  p2.dom.advance(1000);
  p2.dom.press('Escape');
  assert.equal(p2.activeId(), 'search');
  assert.equal(ctrl.activeModal(), null);
});

test('无可聚焦内容的模态框：容器获得 tabindex=-1 并接住焦点，Tab 不外逃', () => {
  const { dom, ctrl, root } = buildPanel();
  const info = dom.append(root, dom.h('div', { id: 'info', role: 'dialog', 'aria-modal': 'true', 'aria-label': '提示', hidden: true }, ['仅文本']));
  ctrl.openModal(info);
  assert.equal(dom.active, info);
  assert.equal(info.attrs.get('tabindex'), '-1');
  const ev = dom.press('Tab');
  assert.equal(ev.defaultPrevented, true);
  assert.equal(dom.active, info);
});

test('initialFocus 与 restoreTo 选项', () => {
  const { dom, ctrl, $, activeId } = buildPanel();
  dom.port.focus($('tb-new'));
  ctrl.openModal($('dialog'), { initialFocus: () => $('dlg-ok'), restoreTo: $('search') });
  assert.equal(activeId(), 'dlg-ok');
  const restored = ctrl.closeModal('api');
  assert.equal(restored, $('search'));
  assert.equal(activeId(), 'search');
});

// ───────── Enter / Space 不重复触发 ─────────

test('Enter 只触发一次：控制器 preventDefault 抑制原生合成 click', () => {
  const { dom, $, countOf } = buildPanel();
  dom.port.focus($('tb-new'));
  const ev = dom.press('Enter');
  assert.equal(ev.defaultPrevented, true);
  assert.equal(countOf('tb-new'), 1);
});

test('漏 click 的实现（leakyClicks）：Enter 与 Space 依然各只触发一次', () => {
  const { dom, $, countOf, blocked } = buildPanel({ leakyClicks: true });
  dom.port.focus($('tb-new'));
  dom.press('Enter');
  assert.equal(countOf('tb-new'), 1);
  assert.ok(blocked.some((b) => b.reason === 'duplicate'));
  dom.advance(1000);
  dom.press(' ');
  assert.equal(countOf('tb-new'), 2);
});

test('按住 Enter（repeat）不连发', () => {
  const { dom, $, countOf } = buildPanel({ leakyClicks: true });
  dom.port.focus($('tb-new'));
  dom.keyDown('Enter');
  for (let i = 0; i < 10; i++) dom.keyDown('Enter', { repeat: true });
  dom.keyUp('Enter');
  assert.equal(countOf('tb-new'), 1);
});

test('Space 在 keyup 才激活；按住 Space 不连发；按下后焦点移走则不激活', () => {
  const { dom, $, countOf, blocked } = buildPanel();
  dom.port.focus($('tb-new'));
  const down = dom.keyDown(' ');
  assert.equal(down.defaultPrevented, true, '阻止页面滚动');
  dom.keyDown(' ', { repeat: true });
  dom.keyDown(' ', { repeat: true });
  assert.equal(countOf('tb-new'), 0);
  dom.keyUp(' ');
  assert.equal(countOf('tb-new'), 1);

  dom.advance(1000);
  dom.keyDown(' ');
  dom.port.focus($('search'));
  dom.keyUp(' ');
  assert.equal(countOf('tb-new'), 1);
  assert.deepEqual(blocked.at(-1), { id: 'tb-new', reason: 'focus-moved' });
});

test('Enter 打开模态框后，打开者上的漏发 click 与新焦点都不会被二次触发', () => {
  const { dom, ctrl, $, countOf } = buildPanel({ leakyClicks: true });
  dom.port.focus($('open-dialog'));
  dom.press('Enter');
  assert.equal(ctrl.activeModal(), $('dialog'));
  assert.equal(countOf('open-dialog'), 1);
  assert.equal(countOf('dlg-ok') + countOf('dlg-cancel'), 0);
});

test('Space 打开模态框后，keyup 不会落到模态框按钮上', () => {
  const { dom, ctrl, $, countOf } = buildPanel({ leakyClicks: true });
  dom.port.focus($('open-dialog'));
  dom.keyDown(' ');
  dom.keyUp(' ');
  assert.equal(ctrl.activeModal(), $('dialog'));
  assert.equal(countOf('open-dialog'), 1);
  assert.equal(countOf('dlg-ok') + countOf('dlg-cancel'), 0);
});

test('真实指针点击（detail≥1）即使紧随键盘激活也正常触发；读屏 click(detail=0) 在窗口外正常触发', () => {
  const { dom, $, countOf } = buildPanel();
  dom.port.focus($('tb-new'));
  dom.press('Enter');
  dom.click($('tb-new'), { detail: 1 });
  assert.equal(countOf('tb-new'), 2);
  dom.advance(1000);
  dom.click($('tb-filter'), { detail: 0 });
  assert.equal(countOf('tb-filter'), 1);
});

test('点击按钮内部子元素按按钮激活一次', () => {
  const dom = createFakeDom();
  const { h } = dom;
  const icon = h('span', { text: '★' });
  const root = dom.mount(h('div', {}, [h('button', { id: 'star', 'aria-label': '收藏' }, [icon])]));
  const hits = [];
  createKeyboardController({ port: dom.port, root, onActivate: (n) => hits.push(n) }).start();
  dom.click(icon);
  assert.deepEqual(hits, [dom.byId('star')]);
});

test('带 Ctrl/Meta 的 Enter/Space 不被控制器劫持；浏览器自行派发的 click 也只触发一次', () => {
  const { dom, $, countOf, activations } = buildPanel();
  dom.port.focus($('tb-new'));
  const ev = dom.press('Enter', { ctrlKey: true });
  assert.equal(ev.defaultPrevented, false);
  assert.equal(countOf('tb-new'), 1);
  assert.equal(activations.at(-1).source, 'pointer');
  dom.advance(1000);
  const sp = dom.press(' ', { metaKey: true });
  assert.equal(sp.defaultPrevented, false);
  assert.equal(countOf('tb-new'), 2);
});

test('自定义 role=button 上的 Ctrl+Enter 不激活（无原生 click 兜底）', () => {
  const dom = createFakeDom();
  const { h } = dom;
  const root = dom.mount(h('div', {}, [h('div', { id: 'rb', role: 'button', tabindex: '0', text: '自定义' })]));
  const hits = [];
  createKeyboardController({ port: dom.port, root, onActivate: (n) => hits.push(n) }).start();
  dom.port.focus(dom.byId('rb'));
  dom.press('Enter', { altKey: true });
  assert.equal(hits.length, 0);
  dom.press('Enter');
  assert.equal(hits.length, 1);
});

// ───────── 禁用 ─────────

test('aria-disabled：Enter/Space/点击都不激活；原生 disabled 不可聚焦也不接收点击', () => {
  const { dom, $, countOf, blocked } = buildPanel();
  assert.equal(dom.port.focus($('tb-edit')), true);
  dom.press('Enter');
  dom.advance(1000);
  dom.press(' ');
  dom.click($('tb-edit'));
  assert.equal(countOf('tb-edit'), 0);
  assert.equal(blocked.filter((b) => b.id === 'tb-edit' && b.reason === 'disabled').length, 3);
  assert.equal(dom.port.focus($('tb-del')), false);
  assert.equal(dom.click($('tb-del')), null);
  assert.equal(countOf('tb-del'), 0);
});

test('Space 按下后目标变为禁用，keyup 不激活', () => {
  const { dom, $, countOf } = buildPanel();
  dom.port.focus($('tb-filter'));
  dom.keyDown(' ');
  dom.port.setAttr($('tb-filter'), 'aria-disabled', 'true');
  dom.keyUp(' ');
  assert.equal(countOf('tb-filter'), 0);
});

test('aria-disabled 由祖先继承', () => {
  const dom = createFakeDom();
  const { h } = dom;
  const root = dom.mount(h('div', { 'aria-disabled': 'true' }, [h('div', { id: 'c', role: 'button', tabindex: '0', text: '继承禁用' })]));
  const hits = [];
  createKeyboardController({ port: dom.port, root, onActivate: (n) => hits.push(n) }).start();
  dom.port.focus(dom.byId('c'));
  dom.press('Enter');
  assert.equal(hits.length, 0);
});

// ───────── 输入法 ─────────

test('IME：组字中 Enter 提交不激活、不拦截；文本框内 Space 不拦截', () => {
  const { dom, $, activations } = buildPanel();
  dom.port.focus($('search'));
  dom.compose('dingdan', { commit: 'Enter' });
  assert.equal(activations.length, 0);
  dom.advance(1000);
  const sp = dom.keyDown(' ');
  assert.equal(sp.defaultPrevented, false);
});

test('IME：组字中 Esc（取消候选）不关闭模态框；之后正常 Esc 关闭', () => {
  const { dom, ctrl, $, blocked, activeId } = buildPanel();
  dom.port.focus($('open-dialog'));
  dom.press('Enter');
  dom.compose('bei', { commit: 'Escape' });
  assert.equal(ctrl.activeModal(), $('dialog'));
  assert.ok(blocked.some((b) => b.reason === 'ime'));
  dom.advance(1000);
  dom.press('Escape');
  assert.equal(ctrl.activeModal(), null);
  assert.equal(activeId(), 'open-dialog');
});

test('IME：Safari 式 compositionend 后补发的 Esc/Enter 在宽限窗口内被忽略', () => {
  const { dom, ctrl, $, blocked } = buildPanel({ safariCompositionKeys: true });
  dom.port.focus($('open-dialog'));
  dom.press('Enter');
  dom.compose('bei', { commit: 'Escape' });
  assert.equal(ctrl.activeModal(), $('dialog'));
  assert.ok(blocked.filter((b) => b.reason === 'ime').length >= 2);
});

test('IME：keyCode 229 的 Enter 不激活按钮', () => {
  const { dom, $, countOf } = buildPanel();
  dom.port.focus($('tb-new'));
  dom.press('Enter', { keyCode: 229 });
  assert.equal(countOf('tb-new'), 0);
});

test('IME：组字中途失焦（未收到 compositionend）不会永久锁死键盘', () => {
  const { dom, $, countOf } = buildPanel();
  dom.port.focus($('search'));
  dom.dispatch('compositionstart', { target: $('search') });
  dom.port.focus($('tb-new'));
  dom.advance(1000);
  dom.press('Enter');
  assert.equal(countOf('tb-new'), 1);
});

// ───────── 生命周期 ─────────

test('stop() 后不再处理任何事件；start() 幂等', () => {
  const { dom, ctrl, $, countOf } = buildPanel();
  ctrl.start();
  dom.port.focus($('tb-new'));
  dom.press('Enter');
  assert.equal(countOf('tb-new'), 1);
  ctrl.stop();
  assert.equal(ctrl.started, false);
  dom.advance(1000);
  dom.press('Enter');
  assert.equal(countOf('tb-new'), 1);
});

test('端口校验：缺方法时报出名称', () => {
  assert.throws(() => assertPort({ parent() {} }), /port 缺少方法: children/);
  assert.throws(() => createKeyboardController({ port: createFakeDom().port }), /root 必填/);
});

// ───────── 静态检查器 ─────────

test('inspectKeyboard：示例面板（sync 后）零问题，且 Tab 顺序与期望一致', () => {
  const { dom, root } = buildPanel();
  const r = inspectKeyboard(dom.port, root, { expectedOrder: ['tb-new', 'search', 'opt-1', 'open-dialog'] });
  assert.deepEqual(r.issues.map((i) => `${i.code}@${i.id}`), []);
  assert.equal(r.ok, true);
});

test('inspectKeyboard：问题面板逐条报出', () => {
  const dom = createFakeDom();
  const { h } = dom;
  const root = dom.mount(h('div', { id: 'bad' }, [
    h('div', { id: 'tb', role: 'toolbar' }, [h('button', { id: 'b1', text: 'A' }), h('button', { id: 'b2', text: 'B' })]),
    h('span', { id: 'fake', role: 'button', text: '假按钮' }),
    h('button', { id: 'icon' }),
    h('input', { id: 'q', placeholder: '搜索' }),
    h('div', { id: 'pos', tabindex: '3', 'aria-label': '正序' }),
    h('div', { 'aria-hidden': 'true' }, [h('button', { id: 'hid', text: '隐藏' })]),
    h('button', { id: 'outer', text: '外' }, [h('a', { id: 'inner', href: '#', text: '内' })]),
    h('i', { id: 'dup' }),
    h('i', { id: 'dup' }),
    h('div', { id: 'dlg', role: 'dialog', hidden: true }, ['只有文字']),
    h('ul', { id: 'lb', role: 'listbox', 'aria-label': 'L' }, [
      h('li', { id: 'o1', role: 'option', text: 'o1' }),
      h('button', { id: 'stray', text: 'x' }),
    ]),
  ]));
  const r = inspectKeyboard(dom.port, root, { expectedOrder: ['b1'] });
  const got = new Set(r.issues.map((i) => `${i.code}@${i.id}`));
  for (const want of [
    'group-missing-name@tb', 'roving-tabstops@tb', 'non-focusable-activatable@fake',
    'missing-accessible-name@icon', 'weak-accessible-name@q', 'positive-tabindex@pos',
    'aria-hidden-focusable@hid', 'nested-interactive@inner', 'duplicate-id@dup',
    'modal-missing-aria-modal@dlg', 'modal-missing-name@dlg', 'modal-no-focusable@dlg',
    'listbox-option-role@stray', 'roving-tabstops@lb', 'expected-order-mismatch@bad',
  ]) assert.ok(got.has(want), `缺少 ${want}；实际 ${[...got].join(', ')}`);
  assert.equal(r.ok, false);
  assert.equal(r.tabOrder[0], 'pos');

  syncRoving(dom.port, dom.byId('tb'));
  const r2 = inspectKeyboard(dom.port, root);
  assert.equal(r2.issues.some((i) => i.code === 'roving-tabstops' && i.id === 'tb'), false);
});

test('inspectKeyboard：aria-activedescendant 模式的 listbox 不要求 option 可聚焦', () => {
  const dom = createFakeDom();
  const { h } = dom;
  const root = dom.mount(h('div', {}, [
    h('ul', { id: 'ad', role: 'listbox', tabindex: '0', 'aria-label': 'AD', 'aria-activedescendant': 'ad1' }, [
      h('li', { id: 'ad1', role: 'option', text: '一' }),
    ]),
  ]));
  const r = inspectKeyboard(dom.port, root);
  assert.equal(r.issues.filter((i) => i.severity === 'error').length, 0, JSON.stringify(r.issues.map((i) => i.code)));
});

// ───────── 行为审计 ─────────

const AUDIT_CFG = {
  root: null, openerId: 'open-dialog', modalId: 'dialog', modalInputId: 'dlg-note',
  probeId: 'tb-filter', disabledIds: ['tb-edit', 'tb-del', 'opt-3'], imeInputId: 'search',
};

test('auditKeyboardBehavior：正确接线的面板全部通过（含漏 click 浏览器）', () => {
  for (const domOpts of [{}, { leakyClicks: true }, { safariCompositionKeys: true }]) {
    const { dom, ctrl, root } = buildPanel(domOpts);
    const r = auditKeyboardBehavior(dom, ctrl, { ...AUDIT_CFG, root });
    assert.equal(r.ok, true, `${JSON.stringify(domOpts)} → ${JSON.stringify(r.checks.filter((c) => !c.ok))}`);
    assert.ok(r.checks.length >= 12);
  }
});

test('auditKeyboardBehavior：能抓出朴素实现的重复触发、IME 与焦点恢复缺陷', () => {
  const dom = createFakeDom({ leakyClicks: true });
  const { h } = dom;
  const root = dom.mount(h('div', {}, [
    h('button', { id: 'open-dialog', text: '打开' }),
    h('button', { id: 'tb-filter', text: '筛选' }),
    h('input', { id: 'search', 'aria-label': '搜索' }),
    h('div', { id: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'd', hidden: true }, [
      h('input', { id: 'dlg-note', 'aria-label': '备注' }),
    ]),
  ]));
  // 反例：键盘与 click 双接线、无 IME 守卫、Esc 不恢复焦点
  const listeners = new Set();
  let modal = null;
  const fire = (node) => {
    for (const fn of listeners) fn({ node });
    if (dom.port.attr(node, 'id') === 'open-dialog') {
      modal = dom.byId('dialog');
      dom.port.removeAttr(modal, 'hidden');
      dom.port.focus(dom.byId('dlg-note'));
    }
  };
  dom.port.on('keydown', (e) => {
    if (e.key === 'Enter' && dom.port.tag(e.target) === 'button') fire(e.target);
    if (e.key === 'Escape' && modal) {
      dom.port.setAttr(modal, 'hidden', '');
      modal = null;
    }
  });
  dom.port.on('click', (e) => fire(e.target));
  const naive = { on: (t, fn) => (t === 'activate' ? (listeners.add(fn), () => listeners.delete(fn)) : () => {}), sync() {}, activeModal: () => modal };
  const r = auditKeyboardBehavior(dom, naive, { ...AUDIT_CFG, root, disabledIds: [] });
  const failed = new Set(r.checks.filter((c) => !c.ok).map((c) => c.name));
  assert.equal(r.ok, false);
  for (const name of ['enter-single-activation', 'enter-hold-no-repeat', 'escape-closes-restores', 'ime-escape-keeps-modal']) {
    assert.ok(failed.has(name), `应失败 ${name}；失败项 ${[...failed].join(', ')}`);
  }
});

// ───────── 浏览器端口适配（假 document，不依赖真实浏览器） ─────────

test('createDomPort：捕获阶段注册、事件规范化、退订、属性映射', () => {
  const registry = [];
  const doc = {
    activeElement: null,
    addEventListener: (t, f, c) => registry.push({ t, f, c }),
    removeEventListener: (t, f, c) => {
      const i = registry.findIndex((r) => r.t === t && r.f === f && r.c === c);
      if (i >= 0) registry.splice(i, 1);
    },
    getElementById: (id) => (id === 'ok' ? el : null),
    defaultView: { performance: { now: () => 42 }, getComputedStyle: (n) => ({ display: n.__display ?? 'block' }) },
  };
  const attrs = new Map([['role', 'button']]);
  const el = {
    tagName: 'BUTTON', textContent: '确定', isConnected: true, parentElement: null, children: [],
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k),
    contains(o) { return o === this; },
    focus() { doc.activeElement = this; },
  };
  const port = createDomPort(doc);
  assertPort(port);
  assert.equal(port.tag(el), 'button');
  assert.equal(port.attr(el, 'role'), 'button');
  port.setAttr(el, 'tabindex', 0);
  assert.equal(attrs.get('tabindex'), '0');
  assert.equal(port.focus(el), true);
  assert.equal(port.activeElement(), el);
  assert.equal(port.now(), 42);
  assert.equal(port.isRendered(el), true);
  el.__display = 'none';
  assert.equal(port.isRendered(el), false);
  assert.equal(port.getById('ok'), el);

  const got = [];
  const off = port.on('keydown', (e) => {
    got.push(e);
    e.preventDefault();
  });
  assert.equal(registry.length, 1);
  assert.equal(registry[0].c, true);
  let prevented = false;
  const inner = { id: 'inner' };
  registry[0].f({
    type: 'keydown', key: 'Enter', target: el, composedPath: () => [inner, el], isComposing: true, keyCode: 229,
    preventDefault() { prevented = true; this.defaultPrevented = true; }, stopPropagation() {},
  });
  assert.equal(got[0].target, inner, 'Shadow DOM 下取 composedPath()[0]');
  assert.equal(got[0].isComposing, true);
  assert.equal(got[0].defaultPrevented, true);
  assert.equal(prevented, true);
  off();
  assert.equal(registry.length, 0);
  assert.throws(() => createDomPort({}), /需要 document/);
});
