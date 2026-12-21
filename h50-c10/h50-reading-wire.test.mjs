import test from 'node:test';
import assert from 'node:assert/strict';

import { SCOPE_CLASS, THEME_ATTR, buildReadingCss } from './h50-reading.mjs';
import { STYLE_MARK, SCROLL_MARK, mountReading, wrapTablesForScroll } from './h50-reading-wire.mjs';

// 最小 DOM 替身：只实现接线模块用到的接口。
class FakeText {
  constructor(doc, text) {
    this.nodeType = 3;
    this.ownerDocument = doc;
    this.parentNode = null;
    this.data = text;
  }
  get textContent() {
    return this.data;
  }
  serialize() {
    return this.data;
  }
}

class FakeElement {
  constructor(doc, tag) {
    this.nodeType = 1;
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
    this.parentNode = null;
    this.childNodes = [];
    this.attrs = new Map();
    const el = this;
    this.classList = {
      contains: (c) => el.#classes().includes(c),
      add: (c) => {
        if (!el.#classes().includes(c)) el.setAttribute('class', [...el.#classes(), c].join(' '));
      },
      remove: (c) => {
        const rest = el.#classes().filter((x) => x !== c);
        if (rest.length) el.setAttribute('class', rest.join(' '));
        else el.removeAttribute('class');
      },
    };
  }
  #classes() {
    return (this.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }
  removeAttribute(name) {
    this.attrs.delete(name);
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  insertBefore(node, ref) {
    if (node.parentNode) node.parentNode.removeChild(node);
    const idx = ref ? this.childNodes.indexOf(ref) : -1;
    if (ref && idx < 0) throw new Error('ref 不是子节点');
    if (idx < 0) this.childNodes.push(node);
    else this.childNodes.splice(idx, 0, node);
    node.parentNode = this;
    return node;
  }
  appendChild(node) {
    return this.insertBefore(node, null);
  }
  removeChild(node) {
    const idx = this.childNodes.indexOf(node);
    if (idx < 0) throw new Error('不是子节点');
    this.childNodes.splice(idx, 1);
    node.parentNode = null;
    return node;
  }
  getElementsByTagName(tag) {
    const out = [];
    const want = tag.toUpperCase();
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue;
        if (c.tagName === want) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  get textContent() {
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(value) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    if (value) this.appendChild(new FakeText(this.ownerDocument, value));
  }
  serialize() {
    const attrs = [...this.attrs].map(([k, v]) => ` ${k}="${v}"`).join('');
    const tag = this.tagName.toLowerCase();
    return `<${tag}${attrs}>${this.childNodes.map((c) => c.serialize()).join('')}</${tag}>`;
  }
}

class FakeDocument {
  constructor() {
    this.documentElement = this.createElement('html');
    this.head = this.createElement('head');
    this.body = this.createElement('body');
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag) {
    return new FakeElement(this, tag);
  }
  createTextNode(text) {
    return new FakeText(this, text);
  }
}

function h(doc, tag, attrs = {}, ...children) {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of children) el.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
  return el;
}

// 虚构页面：一个局部面板（含两张表）+ 面板外的一张表，用来确认不越界。
function buildFixture() {
  const doc = new FakeDocument();
  const table = (caption) =>
    h(doc, 'table', {},
      ...(caption ? [h(doc, 'caption', {}, caption)] : []),
      h(doc, 'tr', {}, h(doc, 'td', {}, h(doc, 'span', { class: 'h50-channel-name' }, '示例渠道A-超长名称用于测试换行（虚构）'))));
  const panel = h(doc, 'section', { id: 'panel', class: 'card' },
    h(doc, 'ul', { class: 'h50-status-board' }, h(doc, 'li', { class: 'h50-status-item', 'data-status': 'missing' }, '缺报 2（虚构）')),
    table('渠道明细（虚构）'),
    h(doc, 'div', { class: 'inner' }, table(null)),
    h(doc, 'button', { type: 'button' }, '确认（虚构）'));
  const outsideTable = table('面板外的表（虚构）');
  doc.body.appendChild(panel);
  doc.body.appendChild(outsideTable);
  return { doc, panel, outsideTable };
}

test('挂载：只在容器上加作用域类、注入样式并包裹容器内表格', () => {
  const { doc, panel, outsideTable } = buildFixture();
  const headBefore = doc.head.serialize();
  const handle = mountReading(panel);

  assert.equal(panel.classList.contains(SCOPE_CLASS), true);
  assert.equal(panel.classList.contains('card'), true);
  const style = panel.firstChild;
  assert.equal(style.tagName, 'STYLE');
  assert.equal(style.getAttribute(STYLE_MARK), '');
  assert.equal(style.textContent, buildReadingCss());

  const wrappers = panel.getElementsByTagName('div').filter((d) => d.getAttribute(SCROLL_MARK) !== null);
  assert.equal(wrappers.length, 2);
  for (const w of wrappers) {
    assert.equal(w.getAttribute('class'), 'h50-table-scroll');
    assert.equal(w.getAttribute('tabindex'), '0');
    assert.equal(w.getAttribute('role'), 'region');
    assert.equal(w.childNodes[0].tagName, 'TABLE');
  }
  assert.deepEqual(wrappers.map((w) => w.getAttribute('aria-label')), ['渠道明细（虚构）（可横向滚动）', '表格（可横向滚动）']);

  assert.equal(outsideTable.parentNode, doc.body);
  assert.equal(doc.head.serialize(), headBefore);
  assert.equal(doc.body.getAttribute('class'), null);
  assert.equal(doc.documentElement.getAttribute('class'), null);
  assert.equal(doc.body.getElementsByTagName('style').length, 1);
  handle.unmount();
});

test('卸载：容器恢复为挂载前的结构', () => {
  const { doc, panel } = buildFixture();
  const before = doc.documentElement.serialize();
  const handle = mountReading(panel, { theme: 'dark' });
  assert.notEqual(doc.documentElement.serialize(), before);
  handle.unmount();
  assert.equal(doc.documentElement.serialize(), before);
  handle.unmount();
  assert.equal(doc.documentElement.serialize(), before);
  assert.throws(() => handle.setTheme('light'), /已卸载/);
});

test('重复挂载不会重复注入样式或二次包裹表格', () => {
  const { panel } = buildFixture();
  const first = mountReading(panel);
  const second = mountReading(panel);
  assert.equal(panel.childNodes.filter((c) => c.tagName === 'STYLE').length, 1);
  assert.equal(panel.getElementsByTagName('div').filter((d) => d.getAttribute(SCROLL_MARK) !== null).length, 2);
  assert.equal(wrapTablesForScroll(panel).length, 0);
  second.unmount();
  assert.equal(panel.classList.contains(SCOPE_CLASS), true);
  first.unmount();
  assert.equal(panel.classList.contains(SCOPE_CLASS), false);
});

test('主题切换只写容器自身的 data-h50-theme', () => {
  const { doc, panel } = buildFixture();
  const handle = mountReading(panel);
  assert.equal(panel.getAttribute(THEME_ATTR), null);
  handle.setTheme('dark');
  assert.equal(panel.getAttribute(THEME_ATTR), 'dark');
  handle.setTheme('light');
  assert.equal(panel.getAttribute(THEME_ATTR), 'light');
  handle.setTheme('auto');
  assert.equal(panel.getAttribute(THEME_ATTR), null);
  assert.throws(() => handle.setTheme('sepia'), RangeError);
  assert.equal(doc.body.getAttribute(THEME_ATTR), null);
  handle.unmount();
});

test('已有作用域类与主题属性在卸载后保留原值', () => {
  const { panel } = buildFixture();
  panel.setAttribute('class', `card ${SCOPE_CLASS}`);
  panel.setAttribute(THEME_ATTR, 'light');
  const handle = mountReading(panel, { theme: 'dark' });
  handle.unmount();
  assert.equal(panel.getAttribute('class'), `card ${SCOPE_CLASS}`);
  assert.equal(panel.getAttribute(THEME_ATTR), 'light');
});

test('拒绝挂到全局节点或非元素', () => {
  const { doc } = buildFixture();
  assert.throws(() => mountReading(doc.body), /禁止挂到全局节点/);
  assert.throws(() => mountReading(doc.documentElement), /禁止挂到全局节点/);
  assert.throws(() => mountReading(doc.head), /禁止挂到全局节点/);
  assert.throws(() => mountReading(null), TypeError);
  assert.throws(() => mountReading(doc.createTextNode('x')), TypeError);
});

test('拒绝未通过作用域校验的自定义样式与非法主题，且不留下改动', () => {
  const { doc, panel } = buildFixture();
  const before = doc.documentElement.serialize();
  assert.throws(() => mountReading(panel, { css: 'body { font-size: 20px; }' }), /作用域校验/);
  assert.throws(() => mountReading(panel, { css: '.h50-reading a { color: red !important; }' }), /作用域校验/);
  assert.throws(() => mountReading(panel, { theme: 'neon' }), RangeError);
  assert.equal(doc.documentElement.serialize(), before);
});

test('wrapTables: false 时不改动表格结构', () => {
  const { panel } = buildFixture();
  const handle = mountReading(panel, { wrapTables: false });
  assert.equal(panel.getElementsByTagName('div').filter((d) => d.getAttribute(SCROLL_MARK) !== null).length, 0);
  handle.unmount();
});
