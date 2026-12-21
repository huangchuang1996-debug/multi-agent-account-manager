// 原图回件显示组件：通过注入的本地 Blob 解析端口显示「原图」与「预览」，二者严格区分。
// 依赖全部注入：document、resolver（本地 Blob 解析器）、urlApi（createObjectURL / revokeObjectURL）。

export const ALLOWED_IMAGE_TYPES = Object.freeze({
  'image/png': Object.freeze(['png']),
  'image/jpeg': Object.freeze(['jpg', 'jpeg']),
  'image/gif': Object.freeze(['gif']),
  'image/webp': Object.freeze(['webp']),
});

const DANGEROUS_EXTENSIONS = new Set([
  'svg', 'svgz', 'html', 'htm', 'xhtml', 'xht', 'xml', 'js', 'mjs', 'cjs', 'exe', 'bat', 'cmd',
  'com', 'sh', 'ps1', 'scr', 'msi', 'dll', 'jar', 'apk', 'php', 'hta', 'vbs', 'pdf', 'swf',
]);

const REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// 控制字符与路径分隔符
const FILENAME_FORBIDDEN = /[\u0000-\u001f\u007f/\\]/;
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
const KINDS = Object.freeze(['original', 'preview']);

const LABELS = Object.freeze({
  original: {
    tab: '原图',
    badge: '原图：回件原始文件，内容与声明的格式和字节数一致。',
    alt: (name) => `原图：${name}`,
    missing: '原图缺失：回件未提供可用原图，不以预览代替。',
    ready: (bytes) => `已显示原图（${formatBytes(bytes)}）。`,
  },
  preview: {
    tab: '预览（非原图）',
    badge: '预览：缩略衍生图，不等于原图，不可当作原图使用。',
    alt: (name) => `预览（非原图）：${name}`,
    missing: '无预览可用。',
    ready: (bytes) => `已显示预览（${formatBytes(bytes)}），非原图。`,
  },
});

let instanceCounter = 0;

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知大小';
  if (bytes < 1024) return `${bytes} 字节`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function extensionOf(filename) {
  const dot = filename.lastIndexOf('.');
  return dot > 0 ? filename.slice(dot + 1).toLowerCase() : '';
}

function isValidRef(ref) {
  return typeof ref === 'string' && REF_PATTERN.test(ref);
}

/**
 * 校验回件元数据。不合法时返回 { ok:false, reason }，且不得触发任何解析。
 */
export function validateAttachment(input, { maxBytes = DEFAULT_MAX_BYTES } = {}) {
  const fail = (reason) => ({ ok: false, reason });
  if (input === null || typeof input !== 'object') return fail('回件数据不是对象');
  const { id, filename, mime, bytes, previewRef, originalRef } = input;

  if (typeof id !== 'string' || !ID_PATTERN.test(id)) return fail('回件 id 不合法');
  if (typeof filename !== 'string' || filename.length === 0 || filename.length > 255) {
    return fail('文件名不合法');
  }
  if (FILENAME_FORBIDDEN.test(filename)) return fail('文件名含路径或控制字符');

  const ext = extensionOf(filename);
  if (DANGEROUS_EXTENSIONS.has(ext)) return fail(`危险格式：.${ext}`);
  if (typeof mime !== 'string') return fail('缺少 MIME 类型');
  const normalizedMime = mime.trim().toLowerCase();
  const allowedExts = ALLOWED_IMAGE_TYPES[normalizedMime];
  if (!allowedExts) return fail(`不支持或危险的格式：${normalizedMime || '空'}`);
  if (!allowedExts.includes(ext)) return fail('文件扩展名与 MIME 类型不一致');

  if (!Number.isSafeInteger(bytes) || bytes <= 0) return fail('字节数不合法');
  if (bytes > maxBytes) return fail(`超过大小上限 ${formatBytes(maxBytes)}`);

  for (const [name, ref] of [['originalRef', originalRef], ['previewRef', previewRef]]) {
    if (ref == null) continue;
    if (!isValidRef(ref)) return fail(`${name} 不是本地引用（拒绝 URL 或路径）`);
  }

  return {
    ok: true,
    value: Object.freeze({
      id,
      filename,
      mime: normalizedMime,
      bytes,
      originalRef: originalRef ?? null,
      previewRef: previewRef ?? null,
    }),
  };
}

/** 按文件头识别栅格图片类型；无法识别（含 SVG/HTML 文本）返回 null。 */
export function sniffImageType(head) {
  const b = head;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
    && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38
    && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'image/gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
    && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

async function inspectBlob(blob, kind, attachment, maxBytes) {
  if (!blob || typeof blob.slice !== 'function' || !Number.isSafeInteger(blob.size)) {
    return { ok: false, reason: '解析器返回的不是 Blob' };
  }
  if (blob.size <= 0) return { ok: false, reason: '内容为空' };
  if (blob.size > maxBytes) return { ok: false, reason: `超过大小上限 ${formatBytes(maxBytes)}` };

  const declaredType = typeof blob.type === 'string' ? blob.type.trim().toLowerCase() : '';
  if (declaredType && !ALLOWED_IMAGE_TYPES[declaredType]) {
    return { ok: false, reason: `危险或不支持的内容类型：${declaredType}` };
  }

  let head;
  try {
    head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  } catch {
    return { ok: false, reason: '无法读取内容头' };
  }
  const sniffed = sniffImageType(head);
  if (!sniffed) return { ok: false, reason: '内容不是受支持的栅格图片' };
  if (declaredType && declaredType !== sniffed) {
    return { ok: false, reason: '内容类型与实际文件头不一致' };
  }

  if (kind === 'original') {
    if (sniffed !== attachment.mime) return { ok: false, reason: '原图内容与回件声明的格式不一致' };
    if (blob.size !== attachment.bytes) return { ok: false, reason: '原图字节数与回件声明不一致' };
  }
  return { ok: true, type: sniffed };
}

function isAbortError(err) {
  return err != null && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
}

/**
 * @param {object} options
 * @param {Document} options.document 注入的 document
 * @param {{ resolve(ref: string, ctx: { kind: string, signal: AbortSignal }): Promise<Blob|null> }} options.resolver
 * @param {{ createObjectURL(blob: Blob): string, revokeObjectURL(url: string): void }} [options.urlApi]
 * @param {Element} [options.container] 挂载点
 * @param {'original'|'preview'} [options.initial]
 * @param {number} [options.maxBytes]
 * @param {Element} [options.returnFocusTo] 销毁时若焦点在组件内，焦点移回此元素
 * @param {(state: object) => void} [options.onChange]
 */
export function createOriginalAttachmentView(options = {}) {
  const {
    document: doc,
    resolver,
    urlApi = globalThis.URL,
    container = null,
    initial = 'original',
    maxBytes = DEFAULT_MAX_BYTES,
    returnFocusTo = null,
    onChange = null,
  } = options;

  if (!doc || typeof doc.createElement !== 'function') throw new TypeError('需要注入 document');
  if (!resolver || typeof resolver.resolve !== 'function') throw new TypeError('需要注入本地 Blob 解析器');
  if (!urlApi || typeof urlApi.createObjectURL !== 'function' || typeof urlApi.revokeObjectURL !== 'function') {
    throw new TypeError('需要 createObjectURL / revokeObjectURL');
  }
  if (!KINDS.includes(initial)) throw new TypeError('initial 只能是 original 或 preview');

  const prefix = `oav-${++instanceCounter}`;
  const listeners = [];
  const listen = (target, type, handler) => {
    target.addEventListener(type, handler);
    listeners.push([target, type, handler]);
  };
  const el = (tag, attrs = {}, text) => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const root = el('section', {
    'data-component': 'original-attachment-view',
    role: 'region',
    'aria-label': '回件图像',
  });
  const meta = el('p', { 'data-role': 'meta' }, '未加载回件');
  const tablist = el('div', { role: 'tablist', 'aria-label': '回件图像类型' });
  root.appendChild(meta);
  root.appendChild(tablist);

  const parts = {};
  for (const kind of KINDS) {
    const tabId = `${prefix}-tab-${kind}`;
    const panelId = `${prefix}-panel-${kind}`;
    const tab = el('button', {
      type: 'button',
      role: 'tab',
      id: tabId,
      'aria-controls': panelId,
      'aria-selected': 'false',
      tabindex: '-1',
      'data-kind': kind,
    }, LABELS[kind].tab);
    const panel = el('div', {
      role: 'tabpanel',
      id: panelId,
      'aria-labelledby': tabId,
      tabindex: '0',
      'data-kind': kind,
      'data-state': 'idle',
      hidden: '',
    });
    const badge = el('p', { 'data-role': 'badge' }, LABELS[kind].badge);
    const status = el('p', { 'data-role': 'status', role: 'status', 'aria-live': 'polite' }, '未加载。');
    const img = el('img', { 'data-role': 'image', 'data-kind': kind, alt: '', hidden: '' });
    panel.appendChild(badge);
    panel.appendChild(status);
    panel.appendChild(img);
    tablist.appendChild(tab);
    root.appendChild(panel);
    parts[kind] = { tab, panel, status, img, state: 'idle', reason: null, url: null, size: null };
  }

  let destroyed = false;
  let generation = 0;
  let controller = null;
  let current = null;
  let active = initial;

  const snapshot = () => ({
    destroyed,
    attachmentId: current ? current.id : null,
    active,
    original: { state: parts.original.state, reason: parts.original.reason },
    preview: { state: parts.preview.state, reason: parts.preview.reason },
  });
  const notify = () => {
    if (typeof onChange === 'function' && !destroyed) onChange(snapshot());
  };

  function releaseUrl(kind) {
    const part = parts[kind];
    part.img.removeAttribute('src');
    part.img.setAttribute('hidden', '');
    part.img.setAttribute('alt', '');
    if (part.url) {
      const url = part.url;
      part.url = null;
      try { urlApi.revokeObjectURL(url); } catch { /* 回收失败不影响组件状态 */ }
    }
  }

  function setPanel(kind, state, reason = null, size = null) {
    const part = parts[kind];
    part.state = state;
    part.reason = reason;
    part.size = size;
    part.panel.setAttribute('data-state', state);
    part.panel.setAttribute('aria-busy', state === 'loading' ? 'true' : 'false');
    let text;
    switch (state) {
      case 'idle': text = '未加载。'; break;
      case 'loading': text = '正在从本地解析…'; break;
      case 'ready': text = LABELS[kind].ready(size); break;
      case 'missing': text = LABELS[kind].missing; break;
      case 'rejected': text = `已拒绝显示：${reason}。`; break;
      default: text = `加载失败：${reason}。`;
    }
    part.status.textContent = text;
    notify();
  }

  function select(kind, { focus = false } = {}) {
    if (destroyed) return;
    if (!KINDS.includes(kind)) throw new TypeError('kind 只能是 original 或 preview');
    active = kind;
    for (const k of KINDS) {
      const on = k === kind;
      parts[k].tab.setAttribute('aria-selected', on ? 'true' : 'false');
      parts[k].tab.setAttribute('tabindex', on ? '0' : '-1');
      if (on) parts[k].panel.removeAttribute('hidden');
      else parts[k].panel.setAttribute('hidden', '');
    }
    if (focus) parts[kind].tab.focus();
    notify();
  }

  for (const kind of KINDS) {
    listen(parts[kind].tab, 'click', () => select(kind, { focus: true }));
    listen(parts[kind].img, 'error', () => {
      if (destroyed || !parts[kind].url) return;
      releaseUrl(kind);
      setPanel(kind, 'error', '图像解码失败');
    });
  }
  listen(tablist, 'keydown', (event) => {
    let next = null;
    switch (event.key) {
      case 'ArrowRight': case 'ArrowLeft': case 'ArrowUp': case 'ArrowDown':
        next = active === 'original' ? 'preview' : 'original';
        break;
      case 'Home': next = 'original'; break;
      case 'End': next = 'preview'; break;
      default: return;
    }
    if (typeof event.preventDefault === 'function') event.preventDefault();
    select(next, { focus: true });
  });

  select(initial);
  if (container) container.appendChild(root);

  async function loadKind(kind, attachment, gen, signal) {
    const stale = () => destroyed || gen !== generation;
    const ref = kind === 'original' ? attachment.originalRef : attachment.previewRef;
    if (ref === null) {
      setPanel(kind, 'missing');
      return;
    }
    setPanel(kind, 'loading');

    let blob;
    try {
      blob = await resolver.resolve(ref, { kind, signal });
    } catch (err) {
      if (stale()) return;
      if (isAbortError(err)) {
        setPanel(kind, 'error', '加载已取消');
      } else if (err && err.code === 'NOT_FOUND') {
        setPanel(kind, 'missing');
      } else {
        setPanel(kind, 'error', '本地解析失败');
      }
      return;
    }
    if (stale()) return;
    if (blob == null) {
      setPanel(kind, 'missing');
      return;
    }

    const check = await inspectBlob(blob, kind, attachment, maxBytes);
    if (stale()) return;
    if (!check.ok) {
      setPanel(kind, 'rejected', check.reason);
      return;
    }

    let url;
    try {
      url = urlApi.createObjectURL(blob);
    } catch {
      setPanel(kind, 'error', '无法创建本地对象 URL');
      return;
    }
    if (typeof url !== 'string' || !url.startsWith('blob:')) {
      if (typeof url === 'string') {
        try { urlApi.revokeObjectURL(url); } catch { /* 非本地 URL，回收尝试失败可忽略 */ }
      }
      setPanel(kind, 'rejected', '只允许本地 blob: URL');
      return;
    }
    if (stale()) {
      urlApi.revokeObjectURL(url);
      return;
    }

    const part = parts[kind];
    part.url = url;
    part.img.setAttribute('alt', LABELS[kind].alt(attachment.filename));
    part.img.setAttribute('src', url);
    part.img.removeAttribute('hidden');
    setPanel(kind, 'ready', null, blob.size);
  }

  async function show(input) {
    if (destroyed) throw new Error('组件已销毁');
    const gen = ++generation;
    if (controller) controller.abort();
    controller = null;
    for (const kind of KINDS) releaseUrl(kind);

    const result = validateAttachment(input, { maxBytes });
    if (!result.ok) {
      current = null;
      root.setAttribute('aria-label', '回件图像：已拒绝');
      root.removeAttribute('data-attachment-id');
      meta.textContent = `回件已拒绝：${result.reason}。`;
      for (const kind of KINDS) setPanel(kind, 'rejected', result.reason);
      return { ...snapshot(), superseded: false };
    }

    const attachment = result.value;
    current = attachment;
    root.setAttribute('aria-label', `回件图像：${attachment.filename}`);
    root.setAttribute('data-attachment-id', attachment.id);
    meta.textContent = `${attachment.filename} · ${attachment.mime} · 声明 ${formatBytes(attachment.bytes)}`;

    const ctrl = new AbortController();
    controller = ctrl;
    await Promise.all(KINDS.map((kind) => loadKind(kind, attachment, gen, ctrl.signal)));
    if (controller === ctrl) controller = null;
    return { ...snapshot(), superseded: gen !== generation };
  }

  function destroy() {
    if (destroyed) return;
    const focusInside = typeof root.contains === 'function' && doc.activeElement != null
      && root.contains(doc.activeElement);
    destroyed = true;
    generation += 1;
    if (controller) controller.abort();
    controller = null;
    for (const kind of KINDS) releaseUrl(kind);
    for (const [target, type, handler] of listeners.splice(0)) {
      target.removeEventListener(type, handler);
    }
    if (root.parentNode) root.parentNode.removeChild(root);
    current = null;
    if (focusInside && returnFocusTo && typeof returnFocusTo.focus === 'function') {
      returnFocusTo.focus();
    }
  }

  return {
    element: root,
    show,
    select: (kind) => select(kind, { focus: false }),
    getState: snapshot,
    destroy,
  };
}
