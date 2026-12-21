import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createOriginalAttachmentView,
  validateAttachment,
  sniffImageType,
} from './original-attachment-view.mjs';

// ---------- 最小假 DOM ----------
class FakeElement {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this.ownText = '';
    this.listeners = new Map();
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i < 0) throw new Error('not a child');
    this.children.splice(i, 1);
    child.parentNode = null;
    return child;
  }
  get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(''); }
  set textContent(value) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this.ownText = String(value);
  }
  set innerHTML(_v) { throw new Error('组件不应使用 innerHTML'); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  dispatchEvent(event) {
    event.target ??= this;
    for (let node = this; node; node = node.parentNode) {
      event.currentTarget = node;
      for (const fn of [...(node.listeners.get(event.type) ?? [])]) fn.call(node, event);
    }
    return !event.defaultPrevented;
  }
  focus() { this.ownerDocument.activeElement = this; }
  contains(node) {
    for (let n = node; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  listenerCount() {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n + this.children.reduce((sum, c) => sum + c.listenerCount(), 0);
  }
  querySelectorAll(selector) {
    const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (!m) throw new Error(`假 DOM 不支持选择器 ${selector}`);
    const [, name, value] = m;
    const out = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (c.hasAttribute(name) && (value === undefined || c.getAttribute(name) === value)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

function createFakeDocument() {
  const doc = { activeElement: null };
  doc.createElement = (tag) => new FakeElement(doc, tag);
  doc.body = doc.createElement('body');
  doc.activeElement = doc.body;
  return doc;
}

const keydown = (key) => ({ type: 'keydown', key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });

// ---------- 假端口 ----------
function createFakeResolver() {
  const calls = [];
  return {
    calls,
    resolve(ref, ctx) {
      let settle;
      let fail;
      const promise = new Promise((res, rej) => { settle = res; fail = rej; });
      calls.push({ ref, kind: ctx.kind, signal: ctx.signal, settle, fail });
      return promise;
    },
    call(ref) {
      const c = calls.find((x) => x.ref === ref);
      assert.ok(c, `解析器未收到 ${ref}`);
      return c;
    },
  };
}

function createFakeUrlApi({ scheme = 'blob:fake/' } = {}) {
  let n = 0;
  const created = [];
  const revoked = new Set();
  return {
    created,
    revoked,
    createObjectURL(blob) {
      const url = `${scheme}${++n}`;
      created.push({ url, blob });
      return url;
    },
    revokeObjectURL(url) { revoked.add(url); },
    live() { return created.map((c) => c.url).filter((u) => !revoked.has(u)); },
  };
}

// ---------- 虚构样例 ----------
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIG = [0xff, 0xd8, 0xff, 0xe0];

function imageBlob(sig, size, type) {
  const bytes = new Uint8Array(size);
  bytes.set(sig);
  return new Blob([bytes], { type });
}
const pngBlob = (size) => imageBlob(PNG_SIG, size, 'image/png');
const jpegBlob = (size) => imageBlob(JPEG_SIG, size, 'image/jpeg');

const sample = (over = {}) => ({
  id: 'att-demo-001',
  filename: '示例回件.png',
  mime: 'image/png',
  bytes: 2048,
  previewRef: 'ref-preview-001',
  originalRef: 'ref-original-001',
  ...over,
});

function setup(extra = {}) {
  const document = createFakeDocument();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const resolver = createFakeResolver();
  const urlApi = createFakeUrlApi(extra.urlOptions);
  const view = createOriginalAttachmentView({ document, resolver, urlApi, container, ...extra.options });
  const find = (attr, value, kind) => view.element.querySelectorAll(`[${attr}="${value}"]`)
    .find((n) => n.getAttribute('data-kind') === kind);
  const panel = (kind) => find('role', 'tabpanel', kind);
  const tab = (kind) => find('role', 'tab', kind);
  const img = (kind) => find('data-role', 'image', kind);
  return { document, container, resolver, urlApi, view, panel, tab, img };
}

// ---------- 测试 ----------
test('原图与预览分别解析、分别显示，标签明确区分', async () => {
  const t = setup();
  const pending = t.view.show(sample());
  assert.equal(t.panel('original').getAttribute('data-state'), 'loading');
  assert.equal(t.panel('original').getAttribute('aria-busy'), 'true');

  t.resolver.call('ref-original-001').settle(pngBlob(2048));
  t.resolver.call('ref-preview-001').settle(jpegBlob(64));
  const state = await pending;

  assert.equal(state.original.state, 'ready');
  assert.equal(state.preview.state, 'ready');
  assert.equal(t.resolver.call('ref-original-001').kind, 'original');
  assert.equal(t.resolver.call('ref-preview-001').kind, 'preview');

  const oSrc = t.img('original').getAttribute('src');
  const pSrc = t.img('preview').getAttribute('src');
  assert.match(oSrc, /^blob:/);
  assert.match(pSrc, /^blob:/);
  assert.notEqual(oSrc, pSrc);
  assert.equal(t.urlApi.created.find((c) => c.url === oSrc).blob.size, 2048);

  assert.equal(t.img('original').getAttribute('alt'), '原图：示例回件.png');
  assert.equal(t.img('preview').getAttribute('alt'), '预览（非原图）：示例回件.png');
  assert.equal(t.tab('original').textContent, '原图');
  assert.equal(t.tab('preview').textContent, '预览（非原图）');
  assert.match(t.panel('preview').textContent, /不等于原图/);
  assert.match(t.panel('original').textContent, /已显示原图/);
  assert.equal(t.view.element.getAttribute('data-attachment-id'), 'att-demo-001');
  assert.match(t.view.element.textContent, /image\/png · 声明 2\.0 KB/);
});

test('缺失原图时明确标为缺失，绝不把预览当原图', async () => {
  const t = setup();
  const pending = t.view.show(sample({ originalRef: null }));
  assert.equal(t.resolver.calls.length, 1, '缺失原图不应调用解析器');
  t.resolver.call('ref-preview-001').settle(jpegBlob(64));
  const state = await pending;

  assert.equal(state.original.state, 'missing');
  assert.equal(state.preview.state, 'ready');
  assert.equal(t.img('original').hasAttribute('src'), false);
  assert.equal(t.img('original').hasAttribute('hidden'), true);
  assert.match(t.panel('original').textContent, /原图缺失.*不以预览代替/);
  assert.equal(state.active, 'original', '默认停留在原图页，如实展示缺失');
});

test('解析器返回 null 或 NOT_FOUND 视为缺失；其他错误不泄露细节', async () => {
  const t = setup();
  const pending = t.view.show(sample());
  t.resolver.call('ref-original-001').fail(Object.assign(new Error('/私有/路径/x'), { code: 'NOT_FOUND' }));
  t.resolver.call('ref-preview-001').settle(null);
  const state = await pending;
  assert.equal(state.original.state, 'missing');
  assert.equal(state.preview.state, 'missing');

  const p2 = t.view.show(sample({ id: 'att-demo-002' }));
  t.resolver.calls.at(-2).fail(new Error('/私有/路径/secret'));
  t.resolver.calls.at(-1).settle(jpegBlob(32));
  const s2 = await p2;
  assert.equal(s2.original.state, 'error');
  assert.doesNotMatch(t.view.element.textContent, /私有|secret/);
});

test('危险格式与不一致元数据在解析前即被拒绝', async () => {
  const cases = [
    sample({ mime: 'image/svg+xml', filename: 'x.svg' }),
    sample({ mime: 'text/html', filename: 'x.html' }),
    sample({ filename: 'x.svg' }),
    sample({ filename: 'x.jpg' }),
    sample({ filename: '../x.png' }),
    sample({ filename: 'a\u0000.png' }),
    sample({ mime: 'application/octet-stream', filename: 'x.exe' }),
    sample({ bytes: -1 }),
    sample({ bytes: 0 }),
    sample({ bytes: 1.5 }),
    sample({ id: '' }),
    null,
    'att',
  ];
  for (const input of cases) {
    const t = setup();
    const state = await t.view.show(input);
    assert.equal(state.original.state, 'rejected', JSON.stringify(input));
    assert.equal(state.preview.state, 'rejected');
    assert.equal(t.resolver.calls.length, 0, '被拒回件不应触发解析');
    assert.equal(t.urlApi.created.length, 0);
  }
});

test('引用若是外部 URL、data:、blob: 或路径则拒绝', async () => {
  for (const ref of ['https://cdn.example.invalid/a.png', '//example.invalid/a.png', 'data:image/png;base64,AA', 'blob:x', '../a', 'a/b']) {
    for (const field of ['originalRef', 'previewRef']) {
      const t = setup();
      const state = await t.view.show(sample({ [field]: ref }));
      assert.equal(state.original.state, 'rejected', `${field}=${ref}`);
      assert.equal(t.resolver.calls.length, 0);
    }
  }
});

test('内容嗅探：伪装成 PNG 的 SVG/HTML、类型不符、原图字节数不符均拒绝', async () => {
  const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'], { type: 'image/png' });
  const t = setup();
  let p = t.view.show(sample({ bytes: svg.size }));
  t.resolver.call('ref-original-001').settle(svg);
  t.resolver.call('ref-preview-001').settle(new Blob(['<html></html>'], { type: 'text/html' }));
  let s = await p;
  assert.equal(s.original.state, 'rejected');
  assert.equal(s.preview.state, 'rejected');
  assert.match(s.preview.reason, /text\/html/);
  assert.equal(t.urlApi.created.length, 0);

  p = t.view.show(sample({ id: 'att-demo-003' }));
  t.resolver.calls.at(-2).settle(pngBlob(1000));
  t.resolver.calls.at(-1).settle(imageBlob(PNG_SIG, 50, 'image/jpeg'));
  s = await p;
  assert.match(s.original.reason, /字节数/);
  assert.match(s.preview.reason, /文件头不一致/);

  p = t.view.show(sample({ id: 'att-demo-004' }));
  t.resolver.calls.at(-2).settle(jpegBlob(2048));
  t.resolver.calls.at(-1).settle(pngBlob(10));
  s = await p;
  assert.match(s.original.reason, /格式不一致/);
  assert.equal(s.preview.state, 'ready', '预览允许与原图格式不同的安全栅格格式');
});

test('URL 接口若返回非 blob: 地址则拒绝显示并尝试回收', async () => {
  const t = setup({ urlOptions: { scheme: 'https://evil.example.invalid/' } });
  const p = t.view.show(sample());
  t.resolver.call('ref-original-001').settle(pngBlob(2048));
  t.resolver.call('ref-preview-001').settle(jpegBlob(64));
  const s = await p;
  assert.equal(s.original.state, 'rejected');
  assert.equal(t.img('original').hasAttribute('src'), false);
  assert.equal(t.img('preview').hasAttribute('src'), false);
  assert.equal(t.urlApi.live().length, 0);
});

test('切换回件：旧请求被中止，迟到结果被丢弃且不创建 URL', async () => {
  const t = setup();
  const pA = t.view.show(sample({ id: 'att-a', originalRef: 'ref-a-orig', previewRef: 'ref-a-prev' }));
  const aOrig = t.resolver.call('ref-a-orig');
  const pB = t.view.show(sample({ id: 'att-b', originalRef: 'ref-b-orig', previewRef: 'ref-b-prev' }));

  assert.equal(aOrig.signal.aborted, true);
  assert.equal(t.resolver.call('ref-b-orig').signal.aborted, false);

  t.resolver.call('ref-b-orig').settle(pngBlob(2048));
  t.resolver.call('ref-b-prev').settle(jpegBlob(64));
  const sB = await pB;
  assert.equal(sB.attachmentId, 'att-b');
  assert.equal(sB.superseded, false);
  const bUrl = t.img('original').getAttribute('src');

  aOrig.settle(pngBlob(2048));
  t.resolver.call('ref-a-prev').settle(jpegBlob(64));
  const sA = await pA;
  assert.equal(sA.superseded, true);
  assert.equal(t.urlApi.created.length, 2, '迟到结果不得创建 URL');
  assert.equal(t.img('original').getAttribute('src'), bUrl);
  assert.equal(t.view.getState().attachmentId, 'att-b');
});

test('切换已显示的回件会回收旧 URL', async () => {
  const t = setup();
  let p = t.view.show(sample());
  t.resolver.calls[0].settle(pngBlob(2048));
  t.resolver.calls[1].settle(jpegBlob(64));
  await p;
  const first = [...t.urlApi.live()];
  assert.equal(first.length, 2);

  p = t.view.show(sample({ id: 'att-demo-009', originalRef: null }));
  for (const u of first) assert.ok(t.urlApi.revoked.has(u));
  assert.equal(t.img('original').hasAttribute('src'), false);
  t.resolver.calls.at(-1).settle(jpegBlob(64));
  await p;
  assert.equal(t.urlApi.live().length, 1);

  await t.view.show(null);
  assert.equal(t.urlApi.live().length, 0, '拒绝新回件时也要释放旧资源');
});

test('销毁：中止进行中请求、回收 URL、移除监听与节点、迟到结果无效、幂等', async () => {
  const t = setup();
  const p = t.view.show(sample());
  t.resolver.call('ref-preview-001').settle(jpegBlob(64));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(t.view.getState().preview.state, 'ready');
  const previewUrl = t.img('preview').getAttribute('src');
  const origCall = t.resolver.call('ref-original-001');

  assert.ok(t.view.element.listenerCount() > 0);
  t.view.destroy();
  assert.equal(origCall.signal.aborted, true);
  assert.ok(t.urlApi.revoked.has(previewUrl));
  assert.equal(t.urlApi.live().length, 0);
  assert.equal(t.view.element.listenerCount(), 0);
  assert.equal(t.view.element.parentNode, null);
  assert.equal(t.container.children.length, 0);

  origCall.settle(pngBlob(2048));
  await p;
  assert.equal(t.urlApi.created.length, 1, '销毁后迟到结果不得创建 URL');
  assert.equal(t.img('original').hasAttribute('src'), false);

  assert.doesNotThrow(() => t.view.destroy());
  await assert.rejects(() => t.view.show(sample()), /已销毁/);
  assert.equal(t.view.getState().destroyed, true);
});

test('销毁时焦点在组件内则移回 returnFocusTo', () => {
  const document = createFakeDocument();
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  const view = createOriginalAttachmentView({
    document, resolver: createFakeResolver(), urlApi: createFakeUrlApi(), container: document.body, returnFocusTo: anchor,
  });
  view.element.querySelectorAll('[role]').find((n) => n.getAttribute('role') === 'tab').focus();
  view.destroy();
  assert.equal(document.activeElement, anchor);
});

test('键盘：roving tabindex、方向键/Home/End 切换并移动焦点，点击可切换', () => {
  const t = setup();
  const o = t.tab('original');
  const pv = t.tab('preview');
  assert.equal(o.tagName, 'BUTTON');
  assert.equal(o.getAttribute('tabindex'), '0');
  assert.equal(pv.getAttribute('tabindex'), '-1');
  assert.equal(o.getAttribute('aria-controls'), t.panel('original').getAttribute('id'));
  assert.equal(t.panel('original').getAttribute('tabindex'), '0', '面板可聚焦');
  assert.equal(t.panel('preview').hasAttribute('hidden'), true);

  o.focus();
  const ev = keydown('ArrowRight');
  o.dispatchEvent(ev);
  assert.equal(ev.defaultPrevented, true);
  assert.equal(t.document.activeElement, pv);
  assert.equal(pv.getAttribute('aria-selected'), 'true');
  assert.equal(pv.getAttribute('tabindex'), '0');
  assert.equal(o.getAttribute('tabindex'), '-1');
  assert.equal(t.panel('preview').hasAttribute('hidden'), false);
  assert.equal(t.panel('original').hasAttribute('hidden'), true);

  pv.dispatchEvent(keydown('Home'));
  assert.equal(t.document.activeElement, o);
  o.dispatchEvent(keydown('End'));
  assert.equal(t.document.activeElement, pv);
  pv.dispatchEvent(keydown('ArrowLeft'));
  assert.equal(t.view.getState().active, 'original');

  const other = keydown('a');
  o.dispatchEvent(other);
  assert.equal(other.defaultPrevented, false);

  pv.dispatchEvent({ type: 'click' });
  assert.equal(t.view.getState().active, 'preview');
  assert.equal(t.document.activeElement, pv);
});

test('图像解码失败时回收 URL 并标记错误', async () => {
  const t = setup();
  const p = t.view.show(sample());
  t.resolver.calls[0].settle(pngBlob(2048));
  t.resolver.calls[1].settle(jpegBlob(64));
  await p;
  const url = t.img('original').getAttribute('src');
  t.img('original').dispatchEvent({ type: 'error' });
  assert.ok(t.urlApi.revoked.has(url));
  assert.equal(t.view.getState().original.state, 'error');
  assert.equal(t.img('original').hasAttribute('src'), false);
});

test('文件名按纯文本渲染，不经 innerHTML', async () => {
  const t = setup();
  const name = '<img src=x onerror=alert(1)>.png';
  const p = t.view.show(sample({ filename: name }));
  t.resolver.calls[0].settle(pngBlob(2048));
  t.resolver.calls[1].settle(jpegBlob(64));
  await p;
  assert.ok(t.view.element.textContent.includes(name));
  assert.equal(t.img('original').getAttribute('alt'), `原图：${name}`);
});

test('onChange 回调与构造参数校验', () => {
  const states = [];
  const document = createFakeDocument();
  const view = createOriginalAttachmentView({
    document, resolver: createFakeResolver(), urlApi: createFakeUrlApi(), initial: 'preview', onChange: (s) => states.push(s),
  });
  assert.equal(view.getState().active, 'preview');
  view.select('original');
  assert.equal(states.at(-1).active, 'original');
  assert.throws(() => view.select('thumb'), TypeError);

  assert.throws(() => createOriginalAttachmentView({ resolver: createFakeResolver() }), TypeError);
  assert.throws(() => createOriginalAttachmentView({ document }), TypeError);
  assert.throws(() => createOriginalAttachmentView({ document, resolver: createFakeResolver(), urlApi: {} }), TypeError);
});

test('纯函数：validateAttachment 与 sniffImageType', () => {
  const ok = validateAttachment(sample({ mime: ' IMAGE/PNG ', previewRef: undefined }));
  assert.equal(ok.ok, true);
  assert.equal(ok.value.mime, 'image/png');
  assert.equal(ok.value.previewRef, null);
  assert.equal(validateAttachment(sample({ bytes: 100 }), { maxBytes: 10 }).ok, false);

  assert.equal(sniffImageType(new Uint8Array(PNG_SIG)), 'image/png');
  assert.equal(sniffImageType(new Uint8Array(JPEG_SIG)), 'image/jpeg');
  assert.equal(sniffImageType(new TextEncoder().encode('GIF89a')), 'image/gif');
  assert.equal(sniffImageType(new TextEncoder().encode('RIFF\0\0\0\0WEBP')), 'image/webp');
  assert.equal(sniffImageType(new TextEncoder().encode('<svg>')), null);
});
