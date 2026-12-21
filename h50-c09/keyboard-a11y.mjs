/**
 * h50-c09 · 桌面面板无障碍键盘行为控制器 + 检查器
 *
 * 零依赖。所有 DOM 访问都经过注入的「端口」(port)，因此可以在 Node 中用
 * createFakeDom() 离线测试，在浏览器中用 createDomPort(document) 接入。
 *
 * 端口接口（全部必填，isRendered / getById 可选）：
 *   parent(n) children(n) attr(n,k) setAttr(n,k,v) removeAttr(n,k) tag(n) text(n)
 *   isConnected(n) contains(a,b) activeElement() focus(n) now() on(type, fn) -> off
 *   isRendered?(n) -> false 表示 display:none 等不渲染
 *   getById?(id)
 * on() 收到的事件需带：type key target shiftKey ctrlKey altKey metaKey repeat
 *   isComposing keyCode detail preventDefault() stopPropagation()
 */

const REQUIRED_PORT_METHODS = [
  'parent', 'children', 'attr', 'setAttr', 'removeAttr', 'tag', 'text',
  'isConnected', 'contains', 'activeElement', 'focus', 'now', 'on',
];

const DISABLEABLE_TAGS = new Set(['button', 'input', 'select', 'textarea', 'optgroup', 'option', 'fieldset']);
const BUTTON_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'image']);
const TEXT_INPUT_TYPES = new Set([
  'text', 'search', 'email', 'url', 'tel', 'password', 'number',
  'date', 'datetime-local', 'month', 'time', 'week',
]);
const ENTER_ROLES = new Set(['button', 'link', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'treeitem']);
const SPACE_ROLES = new Set(['button', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'checkbox', 'switch', 'radio']);
const EDITABLE_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
const DIALOG_ROLES = new Set(['dialog', 'alertdialog']);
const NAV_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);
const IME_GRACE_KEYS = new Set(['Enter', 'Escape', ' ']);
const REPORTED_KEYS = new Set(['Enter', 'Escape', ' ', 'Tab']);
const KEY_ALIASES = {
  Spacebar: ' ', Esc: 'Escape', Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp', Down: 'ArrowDown',
};

export const ROVING_GROUPS = Object.freeze({
  toolbar: Object.freeze({ orientation: 'horizontal', wrap: true }),
  listbox: Object.freeze({ orientation: 'vertical', wrap: false }),
});

export function assertPort(port) {
  if (!port || typeof port !== 'object') throw new TypeError('port 必须是对象');
  const missing = REQUIRED_PORT_METHODS.filter((m) => typeof port[m] !== 'function');
  if (missing.length) throw new TypeError(`port 缺少方法: ${missing.join(', ')}`);
  return port;
}

export function normalizeKey(key) {
  return KEY_ALIASES[key] ?? key;
}

// ───────────────────────── 语义判定 ─────────────────────────

export function roleOf(port, n) {
  const r = port.attr(n, 'role');
  if (!r) return null;
  return String(r).trim().toLowerCase().split(/\s+/)[0] || null;
}

export function parseTabIndex(port, n) {
  const v = port.attr(n, 'tabindex');
  if (v == null) return null;
  const s = String(v).trim();
  return /^[+-]?\d+$/.test(s) ? parseInt(s, 10) : null;
}

function inputType(port, n) {
  return String(port.attr(n, 'type') ?? 'text').toLowerCase();
}

export function isNativelyDisabled(port, n) {
  if (!n || !DISABLEABLE_TAGS.has(port.tag(n))) return false;
  if (port.attr(n, 'disabled') != null) return true;
  for (let p = port.parent(n); p; p = port.parent(p)) {
    if (port.tag(p) === 'fieldset' && port.attr(p, 'disabled') != null) return true;
  }
  return false;
}

export function isAriaDisabled(port, n) {
  for (let p = n; p; p = port.parent(p)) {
    if (String(port.attr(p, 'aria-disabled')).toLowerCase() === 'true') return true;
  }
  return false;
}

export function isDisabled(port, n) {
  return isNativelyDisabled(port, n) || isAriaDisabled(port, n);
}

function hidesSubtree(port, n) {
  if (port.attr(n, 'hidden') != null || port.attr(n, 'inert') != null) return true;
  return typeof port.isRendered === 'function' && port.isRendered(n) === false;
}

export function isInertOrHidden(port, n) {
  for (let p = n; p; p = port.parent(p)) if (hidesSubtree(port, p)) return true;
  return false;
}

function nativelyFocusable(port, n) {
  const tag = port.tag(n);
  if (tag === 'button' || tag === 'select' || tag === 'textarea' || tag === 'iframe' || tag === 'summary') return true;
  if (tag === 'input') return inputType(port, n) !== 'hidden';
  if (tag === 'a' || tag === 'area') return port.attr(n, 'href') != null;
  const ce = port.attr(n, 'contenteditable');
  return ce != null && ['', 'true', 'plaintext-only'].includes(String(ce).toLowerCase());
}

/** 只看标记（不看是否隐藏）是否可聚焦。 */
export function focusableByMarkup(port, n) {
  if (isNativelyDisabled(port, n)) return false;
  return parseTabIndex(port, n) !== null || nativelyFocusable(port, n);
}

export function isFocusable(port, n) {
  return !!n && port.isConnected(n) && !isInertOrHidden(port, n) && focusableByMarkup(port, n);
}

export function tabIndexOf(port, n) {
  const t = parseTabIndex(port, n);
  if (t !== null) return t;
  return nativelyFocusable(port, n) ? 0 : -1;
}

export function isTabbable(port, n) {
  return isFocusable(port, n) && tabIndexOf(port, n) >= 0;
}

export function isEditable(port, n) {
  if (!n) return false;
  for (let p = n; p; p = port.parent(p)) {
    const ce = port.attr(p, 'contenteditable');
    if (ce == null) continue;
    const v = String(ce).toLowerCase();
    if (v === '' || v === 'true' || v === 'plaintext-only') return true;
    if (v === 'false') break;
  }
  const tag = port.tag(n);
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag === 'input') return TEXT_INPUT_TYPES.has(inputType(port, n));
  return EDITABLE_ROLES.has(roleOf(port, n));
}

/** 返回 { enter, space, nativeButton } 或 null。原生 checkbox/radio 交给浏览器，不在此列。 */
export function activationKind(port, n) {
  if (!n) return null;
  const tag = port.tag(n);
  const role = roleOf(port, n);
  let enter = false;
  let space = false;
  let nativeButton = false;
  if (tag === 'button' || (tag === 'input' && BUTTON_INPUT_TYPES.has(inputType(port, n)))) {
    enter = space = nativeButton = true;
  } else if ((tag === 'a' || tag === 'area') && port.attr(n, 'href') != null && !role) {
    enter = true;
  }
  if (role) {
    if (ENTER_ROLES.has(role)) enter = true;
    if (SPACE_ROLES.has(role)) space = true;
  }
  return enter || space ? { enter, space, nativeButton } : null;
}

function closestActivatable(port, n, isBoundary) {
  for (let p = n; p; p = port.parent(p)) {
    if (activationKind(port, p)) return p;
    if (isBoundary(p)) break;
  }
  return null;
}

// ───────────────────────── 遍历与 Tab 顺序 ─────────────────────────

/** 先序遍历 start 的后代（不含 start）；visit 返回 false 跳过子树。 */
function walk(port, start, visit) {
  const stack = [...port.children(start)].reverse();
  while (stack.length) {
    const n = stack.pop();
    if (visit(n) === false) continue;
    const kids = port.children(n);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
}

/**
 * 与浏览器一致的顺序：正 tabindex 升序在前，其余按文档顺序。
 * 注意 aria-hidden 不会移出 Tab 序列（浏览器亦然），由检查器报错。
 */
export function computeTabOrder(port, scope) {
  if (!scope || isInertOrHidden(port, scope)) return [];
  const positive = [];
  const zero = [];
  walk(port, scope, (n) => {
    if (hidesSubtree(port, n)) return false;
    if (!focusableByMarkup(port, n)) return undefined;
    const t = tabIndexOf(port, n);
    if (t > 0) positive.push(n);
    else if (t === 0) zero.push(n);
    return undefined;
  });
  positive.sort((a, b) => tabIndexOf(port, a) - tabIndexOf(port, b));
  return [...positive, ...zero];
}

// ───────────────────────── 漫游 tabindex 组（工具栏 / 列表） ─────────────────────────

function isGroupItem(port, groupRole, n) {
  if (groupRole === 'listbox') return roleOf(port, n) === 'option';
  return activationKind(port, n) !== null || nativelyFocusable(port, n) || parseTabIndex(port, n) !== null;
}

export function groupItems(port, group) {
  const role = roleOf(port, group);
  const items = [];
  walk(port, group, (n) => {
    if (hidesSubtree(port, n)) return false;
    if (ROVING_GROUPS[roleOf(port, n)]) return false;
    if (isGroupItem(port, role, n)) {
      if (!isNativelyDisabled(port, n)) items.push(n);
      return false;
    }
    return undefined;
  });
  return items;
}

function groupConfig(port, group) {
  const spec = ROVING_GROUPS[roleOf(port, group)];
  const orientation = String(port.attr(group, 'aria-orientation') ?? spec.orientation).toLowerCase();
  const wrapAttr = port.attr(group, 'data-kb-wrap');
  return { orientation, wrap: wrapAttr == null ? spec.wrap : String(wrapAttr) !== 'false' };
}

function closestGroup(port, n, stop) {
  for (let p = port.parent(n); p; p = port.parent(p)) {
    if (ROVING_GROUPS[roleOf(port, p)]) return p;
    if (p === stop) break;
  }
  return null;
}

export function listGroups(port, root) {
  const out = [];
  if (ROVING_GROUPS[roleOf(port, root)]) out.push(root);
  walk(port, root, (n) => {
    if (ROVING_GROUPS[roleOf(port, n)]) out.push(n);
  });
  return out;
}

/** 让组内恰有一个 tabindex=0 的项，其余 -1。返回当前停靠项。 */
export function syncRoving(port, group, preferred) {
  const items = groupItems(port, group);
  if (!items.length) return null;
  const current = (preferred && items.includes(preferred) ? preferred : null)
    ?? items.find((i) => parseTabIndex(port, i) === 0)
    ?? items.find((i) => port.attr(i, 'aria-selected') === 'true')
    ?? items.find((i) => !isAriaDisabled(port, i))
    ?? items[0];
  for (const it of items) {
    const want = it === current ? '0' : '-1';
    if (port.attr(it, 'tabindex') !== want) port.setAttr(it, 'tabindex', want);
  }
  return current;
}

// ───────────────────────── 控制器 ─────────────────────────

/**
 * @param {object} o
 * @param {object} o.port            注入的 DOM 端口
 * @param {*}      o.root            面板根节点
 * @param {(node, info) => void} [o.onActivate]  唯一激活出口（键盘与指针合并去重后）
 * @param {*|Function} [o.fallbackFocus]       关闭模态框时打开者失效的兜底焦点
 * @param {number} [o.dedupeMs=400]  键盘激活后同目标的合成 click（detail=0）吞掉窗口
 * @param {number} [o.imeGraceMs=80] compositionend 后 Enter/Esc/Space 的屏蔽窗口
 * @param {boolean} [o.manageTab=true] 面板内由控制器决定 Tab 顺序；边界放行给浏览器
 */
export function createKeyboardController(o = {}) {
  const {
    port, root, onActivate, fallbackFocus,
    dedupeMs = 400, imeGraceMs = 80, manageTab = true,
  } = o;
  assertPort(port);
  if (!root) throw new TypeError('root 必填');

  const listeners = new Map();
  const modals = [];
  let unsubs = [];
  let pendingSpace = null;
  let lastKey = null;
  let composing = false;
  let compositionEndAt = -Infinity;

  const emit = (type, payload) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn(payload);
  };
  const top = () => modals[modals.length - 1] ?? null;
  const contains = (a, b) => !!a && !!b && port.contains(a, b);
  const inScope = (n) => !!n && (contains(root, n) || modals.some((m) => contains(m.node, n)));
  const blockedByModal = (n) => {
    const t = top();
    return !!t && !contains(t.node, n);
  };
  const hasModifier = (e) => !!(e.ctrlKey || e.metaKey || e.altKey);
  const resolve = (v, ...args) => (typeof v === 'function' ? v(...args) : v);
  const isBoundary = (n) => n === root || modals.some((m) => m.node === n);

  function imeActive(e, key) {
    if (e.isComposing || e.keyCode === 229 || composing) return true;
    return IME_GRACE_KEYS.has(key) && port.now() - compositionEndAt <= imeGraceMs;
  }

  function focusContainer(node) {
    if (!isFocusable(port, node)) port.setAttr(node, 'tabindex', '-1');
    port.focus(node);
  }

  function applySelection(option) {
    const g = closestGroup(port, option, null);
    if (!g) return;
    if (port.attr(g, 'aria-multiselectable') === 'true') {
      port.setAttr(option, 'aria-selected', port.attr(option, 'aria-selected') === 'true' ? 'false' : 'true');
      return;
    }
    for (const it of groupItems(port, g)) port.setAttr(it, 'aria-selected', it === option ? 'true' : 'false');
  }

  function tryActivate(node, source, event) {
    if (blockedByModal(node)) {
      emit('blocked', { node, reason: 'inert', source });
      return false;
    }
    if (isDisabled(port, node)) {
      emit('blocked', { node, reason: 'disabled', source });
      return false;
    }
    if (source !== 'pointer') lastKey = { node, at: port.now() };
    if (roleOf(port, node) === 'option') applySelection(node);
    const info = { node, source, event };
    emit('activate', info);
    if (typeof onActivate === 'function') onActivate(node, info);
    return true;
  }

  // ── 键盘 ──
  function onKeyDown(e) {
    if (!inScope(e.target)) return;
    const key = normalizeKey(e.key);
    if (imeActive(e, key)) {
      if (REPORTED_KEYS.has(key)) emit('blocked', { node: e.target, reason: 'ime', key });
      return;
    }
    if (key === 'Escape') return onEscape(e);
    if (key === 'Tab') return onTab(e);
    if (hasModifier(e)) return;
    if (key === 'Enter') return onEnter(e);
    if (key === ' ') return onSpaceDown(e);
    if (NAV_KEYS.has(key)) return onNav(e, key);
  }

  function onEscape(e) {
    pendingSpace = null;
    const t = top();
    if (!t || hasModifier(e)) return;
    if (e.repeat) {
      e.preventDefault();
      emit('blocked', { node: t.node, reason: 'repeat', key: 'Escape' });
      return;
    }
    if (!t.closeOnEscape) return;
    e.preventDefault();
    e.stopPropagation();
    closeModal('escape');
  }

  function onTab(e) {
    if (hasModifier(e)) return;
    const t = top();
    if (!t && !manageTab) return;
    const order = computeTabOrder(port, t ? t.node : root);
    if (!order.length) {
      if (t) {
        e.preventDefault();
        focusContainer(t.node);
      }
      return;
    }
    const idx = order.indexOf(port.activeElement());
    let next;
    if (idx < 0) {
      if (!t) return;
      next = e.shiftKey ? order.length - 1 : 0;
    } else {
      next = idx + (e.shiftKey ? -1 : 1);
      if (next < 0 || next >= order.length) {
        if (!t) return;
        next = (next + order.length) % order.length;
      }
    }
    e.preventDefault();
    port.focus(order[next]);
  }

  function onEnter(e) {
    if (isEditable(port, e.target)) return;
    const kind = activationKind(port, e.target);
    if (!kind?.enter) return;
    e.preventDefault();
    if (e.repeat) {
      if (lastKey?.node === e.target) lastKey.at = port.now();
      emit('blocked', { node: e.target, reason: 'repeat', key: 'Enter' });
      return;
    }
    tryActivate(e.target, 'enter', e);
  }

  function onSpaceDown(e) {
    if (isEditable(port, e.target)) return;
    const kind = activationKind(port, e.target);
    if (!kind?.space) return;
    e.preventDefault();
    if (e.repeat) return;
    pendingSpace = { node: e.target };
  }

  function onKeyUp(e) {
    const key = normalizeKey(e.key);
    if (key !== ' ' || !pendingSpace) return;
    const p = pendingSpace;
    pendingSpace = null;
    e.preventDefault();
    if (imeActive(e, key)) {
      emit('blocked', { node: p.node, reason: 'ime', key });
      return;
    }
    if (e.target !== p.node) {
      emit('blocked', { node: p.node, reason: 'focus-moved', key });
      return;
    }
    tryActivate(p.node, 'space', e);
  }

  function onNav(e, key) {
    const target = e.target;
    if (isEditable(port, target)) return;
    const g = closestGroup(port, target, root);
    if (!g) return;
    const items = groupItems(port, g);
    const idx = items.indexOf(target);
    if (idx < 0) return;
    const { orientation, wrap } = groupConfig(port, g);
    const prevKey = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
    const nextKey = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
    let ni;
    if (key === 'Home') ni = 0;
    else if (key === 'End') ni = items.length - 1;
    else if (key === nextKey) ni = idx + 1 >= items.length ? (wrap ? 0 : idx) : idx + 1;
    else if (key === prevKey) ni = idx - 1 < 0 ? (wrap ? items.length - 1 : idx) : idx - 1;
    else return;
    e.preventDefault();
    if (ni !== idx) {
      syncRoving(port, g, items[ni]);
      port.focus(items[ni]);
    }
  }

  // ── 指针 / 焦点 / 输入法 ──
  function onClick(e) {
    if (!inScope(e.target)) return;
    const act = closestActivatable(port, e.target, isBoundary);
    if (!act) return;
    const swallow = (reason) => {
      e.preventDefault();
      e.stopPropagation();
      emit('blocked', { node: act, reason, source: 'pointer' });
    };
    if (blockedByModal(act)) return swallow('inert');
    if (isDisabled(port, act)) return swallow('disabled');
    const synthetic = (e.detail ?? 0) === 0;
    if (synthetic && lastKey && lastKey.node === act && port.now() - lastKey.at <= dedupeMs) {
      return swallow('duplicate');
    }
    e.stopPropagation();
    tryActivate(act, 'pointer', e);
  }

  function pickFocusInModal(t) {
    if (t.lastFocused && contains(t.node, t.lastFocused) && isFocusable(port, t.lastFocused)) return t.lastFocused;
    return computeTabOrder(port, t.node)[0] ?? null;
  }

  function onFocusIn(e) {
    const n = e.target;
    if (composing) {
      composing = false;
      compositionEndAt = port.now();
    }
    const t = top();
    if (t) {
      if (contains(t.node, n)) {
        t.lastFocused = n;
      } else {
        const back = pickFocusInModal(t);
        if (back) port.focus(back);
        else focusContainer(t.node);
        return;
      }
    }
    if (!inScope(n)) return;
    const g = closestGroup(port, n, root);
    if (g && groupItems(port, g).includes(n)) syncRoving(port, g, n);
  }

  function onCompositionStart() {
    composing = true;
    pendingSpace = null;
  }

  function onCompositionEnd() {
    composing = false;
    compositionEndAt = port.now();
  }

  // ── 模态框 ──
  function syncGroups(scope) {
    for (const g of listGroups(port, scope)) syncRoving(port, g);
  }

  function openModal(node, opts = {}) {
    if (!node) throw new TypeError('openModal 需要节点');
    if (modals.some((m) => m.node === node)) return api;
    const entry = {
      node,
      opener: opts.opener ?? port.activeElement(),
      onClose: opts.onClose,
      closeOnEscape: opts.closeOnEscape !== false,
      restoreFocus: opts.restoreFocus !== false,
      restoreTo: opts.restoreTo,
      lastFocused: null,
      unhid: false,
    };
    if (opts.toggleHidden !== false && port.attr(node, 'hidden') != null) {
      port.removeAttr(node, 'hidden');
      entry.unhid = true;
    }
    modals.push(entry);
    pendingSpace = null;
    syncGroups(node);
    const initial = resolve(opts.initialFocus);
    const target = (initial && contains(node, initial) && isFocusable(port, initial) ? initial : null)
      ?? computeTabOrder(port, node)[0]
      ?? null;
    if (target) port.focus(target);
    else focusContainer(node);
    emit('modal-open', { node, opener: entry.opener });
    return api;
  }

  function restoreFocusAfter(entry) {
    const t = top();
    const ok = (n) => !!n && port.isConnected(n) && isFocusable(port, n) && (!t || contains(t.node, n));
    const candidates = [
      resolve(entry.restoreTo, entry),
      entry.opener,
      resolve(fallbackFocus, entry),
      t?.lastFocused,
      computeTabOrder(port, t ? t.node : root)[0],
    ];
    for (const c of candidates) {
      if (ok(c)) {
        port.focus(c);
        return c;
      }
    }
    return null;
  }

  /** 关闭栈顶（或指定节点及其上方所有）模态框，返回恢复到的焦点节点。 */
  function closeModal(reason = 'api', node) {
    const idx = node ? modals.findIndex((m) => m.node === node) : modals.length - 1;
    if (idx < 0) return null;
    let restoredTo = null;
    while (modals.length > idx) {
      const entry = modals.pop();
      if (entry.unhid) port.setAttr(entry.node, 'hidden', '');
      pendingSpace = null;
      const isLast = modals.length === idx;
      if (typeof entry.onClose === 'function') entry.onClose(reason);
      if (isLast && entry.restoreFocus) restoredTo = restoreFocusAfter(entry);
      emit('modal-close', { node: entry.node, reason, restoredTo: isLast ? restoredTo : null });
    }
    return restoredTo;
  }

  const api = {
    start() {
      if (unsubs.length) return api;
      unsubs = [
        ['keydown', onKeyDown], ['keyup', onKeyUp], ['click', onClick], ['focusin', onFocusIn],
        ['compositionstart', onCompositionStart], ['compositionend', onCompositionEnd],
      ].map(([type, fn]) => port.on(type, fn));
      api.sync();
      return api;
    },
    stop() {
      for (const off of unsubs) off();
      unsubs = [];
      pendingSpace = null;
      lastKey = null;
      return api;
    },
    get started() {
      return unsubs.length > 0;
    },
    sync() {
      syncGroups(root);
      for (const m of modals) syncGroups(m.node);
      return api;
    },
    openModal,
    closeModal,
    activeModal: () => top()?.node ?? null,
    modalDepth: () => modals.length,
    tabOrder: () => computeTabOrder(port, top()?.node ?? root),
    on(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      return () => listeners.get(type)?.delete(fn);
    },
  };
  return api;
}

// ───────────────────────── 静态检查器 ─────────────────────────

function findById(port, from, id) {
  if (typeof port.getById === 'function') return port.getById(id);
  let topNode = from;
  while (port.parent(topNode)) topNode = port.parent(topNode);
  if (port.attr(topNode, 'id') === id) return topNode;
  let hit = null;
  walk(port, topNode, (n) => {
    if (hit) return false;
    if (port.attr(n, 'id') === id) hit = n;
    return undefined;
  });
  return hit;
}

/** 仅 aria-labelledby / aria-label / title；容器类角色（工具栏、列表、对话框）不从内容取名。 */
function explicitName(port, n) {
  const { name } = accessibleName(port, n, { fromContent: false });
  return name;
}

export function accessibleName(port, n, { fromContent = true } = {}) {
  const ids = String(port.attr(n, 'aria-labelledby') ?? '').trim();
  if (ids) {
    const s = ids.split(/\s+/).map((id) => findById(port, n, id)).filter(Boolean)
      .map((x) => port.text(x).trim()).join(' ').trim();
    if (s) return { name: s, weak: false };
  }
  const label = String(port.attr(n, 'aria-label') ?? '').trim();
  if (label) return { name: label, weak: false };
  const tag = port.tag(n);
  if (tag === 'input') {
    if (BUTTON_INPUT_TYPES.has(inputType(port, n))) {
      const v = String(port.attr(n, 'value') ?? '').trim();
      if (v) return { name: v, weak: false };
    }
  } else if (fromContent) {
    const t = String(port.text(n) ?? '').trim();
    if (t) return { name: t, weak: false };
  }
  const title = String(port.attr(n, 'title') ?? '').trim();
  if (title) return { name: title, weak: false };
  const ph = String(port.attr(n, 'placeholder') ?? '').trim();
  if (ph) return { name: ph, weak: true };
  return { name: '', weak: false };
}

/**
 * 静态检查。建议在 controller.start()/sync() 之后调用（漫游组需先同步）。
 * @returns {{ ok: boolean, issues: Array<{code, severity, id, node, message}>, tabOrder: string[] }}
 */
export function inspectKeyboard(port, root, { expectedOrder } = {}) {
  const issues = [];
  const idOf = (n) => (n ? port.attr(n, 'id') ?? `<${port.tag(n)}>` : null);
  const add = (code, severity, node, message) => issues.push({ code, severity, id: idOf(node), node, message });

  const all = [root];
  walk(port, root, (n) => {
    all.push(n);
  });

  const seen = new Map();
  for (const n of all) {
    const id = port.attr(n, 'id');
    if (id == null || id === '') continue;
    if (seen.has(id)) add('duplicate-id', 'error', n, `id「${id}」重复，aria-labelledby 等引用会失效`);
    else seen.set(id, n);
  }

  const inGroupAsItem = new Set();
  for (const g of listGroups(port, root)) {
    const role = roleOf(port, g);
    const items = groupItems(port, g);
    for (const it of items) inGroupAsItem.add(it);
    if (!explicitName(port, g)) add('group-missing-name', 'warn', g, `${role} 缺少 aria-label/aria-labelledby`);
    if (role === 'listbox') {
      if (!items.length) add('listbox-empty', 'warn', g, 'listbox 内没有 role=option 项');
      walk(port, g, (n) => {
        if (roleOf(port, n) === 'option') return false;
        if (focusableByMarkup(port, n) || activationKind(port, n)) {
          add('listbox-option-role', 'warn', n, 'listbox 内的可交互项应为 role=option');
        }
        return undefined;
      });
    }
    const usesActiveDescendant = role === 'listbox' && port.attr(g, 'aria-activedescendant') != null;
    if (items.length && !usesActiveDescendant) {
      const stops = items.filter((i) => focusableByMarkup(port, i) && tabIndexOf(port, i) >= 0);
      if (stops.length !== 1) {
        add('roving-tabstops', 'error', g, `${role} 应恰有 1 个 Tab 停靠点，实际 ${stops.length}；请先调用 controller.sync()`);
      }
    }
  }

  for (const n of all) {
    const ti = parseTabIndex(port, n);
    const kind = activationKind(port, n);
    const role = roleOf(port, n);
    const markupFocusable = focusableByMarkup(port, n);

    if (ti !== null && ti > 0) add('positive-tabindex', 'warn', n, `tabindex=${ti} 会打乱自然 Tab 顺序`);

    if (kind && !markupFocusable && !isNativelyDisabled(port, n) && !inGroupAsItem.has(n)) {
      const activeDescendantOption = role === 'option' && (() => {
        const g = closestGroup(port, n, null);
        return g && port.attr(g, 'aria-activedescendant') != null;
      })();
      if (!activeDescendantOption) add('non-focusable-activatable', 'error', n, `role=${role ?? port.tag(n)} 可激活但无法用键盘聚焦（缺 tabindex）`);
    }

    if ((kind || (markupFocusable && n !== root)) && !DIALOG_ROLES.has(role)) {
      const { name, weak } = accessibleName(port, n);
      if (!name && (kind || markupFocusable)) add('missing-accessible-name', 'error', n, '可聚焦/可激活元素缺少可访问名称');
      else if (weak) add('weak-accessible-name', 'warn', n, '仅靠 placeholder 命名，聚焦后输入即消失');
    }

    if (kind || nativelyFocusable(port, n)) {
      for (let p = port.parent(n); p; p = port.parent(p)) {
        if (activationKind(port, p)) {
          add('nested-interactive', 'error', n, `交互元素嵌套在 ${idOf(p)} 内，键盘与读屏行为不可预期`);
          break;
        }
        if (p === root) break;
      }
    }

    if (isFocusable(port, n)) {
      for (let p = n; p; p = port.parent(p)) {
        if (String(port.attr(p, 'aria-hidden')).toLowerCase() === 'true') {
          add('aria-hidden-focusable', 'error', n, 'aria-hidden 子树内存在可聚焦元素（浏览器仍会 Tab 到它）');
          break;
        }
      }
    }

    if (DIALOG_ROLES.has(role)) {
      if (port.attr(n, 'aria-modal') !== 'true') add('modal-missing-aria-modal', 'warn', n, `${role} 缺少 aria-modal="true"`);
      if (!explicitName(port, n)) {
        add('modal-missing-name', 'error', n, `${role} 需要 aria-labelledby 或 aria-label`);
      }
      let hasFocusable = markupFocusable;
      walk(port, n, (c) => {
        if (hasFocusable) return false;
        if (focusableByMarkup(port, c) || inGroupAsItem.has(c)) hasFocusable = true;
        return undefined;
      });
      if (!hasFocusable) add('modal-no-focusable', 'error', n, '模态框内没有可聚焦元素，焦点无处落脚');
    }
  }

  const tabOrder = computeTabOrder(port, root).map(idOf);
  if (Array.isArray(expectedOrder)) {
    const same = expectedOrder.length === tabOrder.length && expectedOrder.every((v, i) => v === tabOrder[i]);
    if (!same) add('expected-order-mismatch', 'error', root, `期望 ${expectedOrder.join(' → ')}，实际 ${tabOrder.join(' → ')}`);
  }

  return { ok: !issues.some((i) => i.severity === 'error'), issues, tabOrder };
}

// ───────────────────────── 行为审计（基于假 DOM） ─────────────────────────

/**
 * 在 createFakeDom() 上按脚本驱动键盘，核对运行时行为。cfg 各项可选：
 *   root, openerId, modalId, modalInputId, probeId, disabledIds[], imeInputId, settleMs
 * 宿主需已把 opener 的激活接到 controller.openModal(modal)。
 */
export function auditKeyboardBehavior(dom, controller, cfg = {}) {
  const { port } = dom;
  const checks = [];
  const record = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const counts = new Map();
  let total = 0;
  const off = controller.on('activate', ({ node }) => {
    counts.set(node, (counts.get(node) ?? 0) + 1);
    total += 1;
  });
  const count = (n) => counts.get(n) ?? 0;
  const idOf = (n) => (n ? port.attr(n, 'id') ?? `<${port.tag(n)}>` : null);
  const settle = () => dom.advance(cfg.settleMs ?? 1000);
  const byId = (id) => (id ? dom.byId(id) : null);

  try {
    if (cfg.root) {
      controller.sync();
      const expected = computeTabOrder(port, cfg.root);
      if (expected.length) {
        port.focus(expected[0]);
        const forward = [port.activeElement()];
        for (let i = 1; i < expected.length; i++) {
          dom.press('Tab');
          forward.push(port.activeElement());
        }
        const backward = [port.activeElement()];
        for (let i = 1; i < expected.length; i++) {
          dom.press('Tab', { shiftKey: true });
          backward.push(port.activeElement());
        }
        const rev = [...expected].reverse();
        record('tab-order-forward', forward.every((n, i) => n === expected[i]),
          { expected: expected.map(idOf), actual: forward.map(idOf) });
        record('tab-order-backward', backward.every((n, i) => n === rev[i]),
          { expected: rev.map(idOf), actual: backward.map(idOf) });
      }
    }

    const opener = byId(cfg.openerId);
    const modal = byId(cfg.modalId);
    if (opener && modal) {
      settle();
      port.focus(opener);
      dom.press('Enter');
      const opened = controller.activeModal() === modal;
      record('modal-opens-focus-inside', opened && port.contains(modal, port.activeElement()),
        { active: idOf(port.activeElement()) });
      if (opened) {
        const n = computeTabOrder(port, modal).length;
        let stayed = true;
        for (let i = 0; i < n * 2 + 1; i++) {
          dom.press('Tab');
          if (!port.contains(modal, port.activeElement())) stayed = false;
        }
        for (let i = 0; i < n * 2 + 1; i++) {
          dom.press('Tab', { shiftKey: true });
          if (!port.contains(modal, port.activeElement())) stayed = false;
        }
        record('modal-focus-trap', stayed);
        settle();
        dom.press('Escape');
        record('escape-closes-restores', controller.activeModal() !== modal && port.activeElement() === opener,
          { active: idOf(port.activeElement()) });
      }
    }

    const probe = byId(cfg.probeId);
    if (probe) {
      settle();
      port.focus(probe);
      let before = count(probe);
      dom.press('Enter');
      record('enter-single-activation', count(probe) - before === 1, { delta: count(probe) - before });
      settle();
      before = count(probe);
      dom.press(' ');
      record('space-single-activation', count(probe) - before === 1, { delta: count(probe) - before });
      settle();
      before = count(probe);
      dom.keyDown('Enter');
      for (let i = 0; i < 3; i++) dom.keyDown('Enter', { repeat: true });
      dom.keyUp('Enter');
      record('enter-hold-no-repeat', count(probe) - before === 1, { delta: count(probe) - before });
    }

    for (const id of cfg.disabledIds ?? []) {
      const n = byId(id);
      if (!n) continue;
      settle();
      const before = total;
      if (port.focus(n)) {
        dom.press('Enter');
        settle();
        dom.press(' ');
      }
      dom.click(n);
      record(`disabled-not-activated:${id}`, total === before, { delta: total - before });
    }

    const ime = byId(cfg.imeInputId);
    if (ime) {
      settle();
      port.focus(ime);
      const before = total;
      const modalBefore = controller.activeModal();
      dom.compose('zhong', { commit: 'Enter' });
      record('ime-enter-ignored', total === before && controller.activeModal() === modalBefore, { delta: total - before });
    }

    const modalInput = byId(cfg.modalInputId);
    if (opener && modal && modalInput) {
      settle();
      port.focus(opener);
      dom.press('Enter');
      if (controller.activeModal() === modal) {
        port.focus(modalInput);
        dom.compose('wen', { commit: 'Escape' });
        record('ime-escape-keeps-modal', controller.activeModal() === modal);
        settle();
        dom.press('Escape');
        record('escape-after-ime-closes', controller.activeModal() !== modal && port.activeElement() === opener);
      } else {
        record('ime-escape-keeps-modal', false, { reason: 'modal 未打开' });
      }
    }
  } finally {
    off();
  }
  return { ok: checks.every((c) => c.ok), checks };
}

// ───────────────────────── 端口实现 ─────────────────────────

function normalizeDomEvent(e) {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : null;
  return {
    type: e.type,
    key: e.key,
    code: e.code,
    target: (path && path[0]) || e.target,
    shiftKey: !!e.shiftKey,
    ctrlKey: !!e.ctrlKey,
    altKey: !!e.altKey,
    metaKey: !!e.metaKey,
    repeat: !!e.repeat,
    isComposing: !!e.isComposing,
    keyCode: e.keyCode ?? 0,
    detail: e.detail ?? 0,
    timeStamp: e.timeStamp,
    get defaultPrevented() {
      return !!e.defaultPrevented;
    },
    preventDefault() {
      e.preventDefault();
    },
    stopPropagation() {
      e.stopPropagation();
    },
    native: e,
  };
}

/** 浏览器端口：在 document 捕获阶段监听，确保先于宿主元素自身的 click 监听。 */
export function createDomPort(doc, { window: win = doc?.defaultView } = {}) {
  if (!doc || typeof doc.addEventListener !== 'function') throw new TypeError('需要 document');
  return {
    parent: (n) => n?.parentElement ?? null,
    children: (n) => Array.from(n?.children ?? []),
    attr: (n, k) => (typeof n?.getAttribute === 'function' ? n.getAttribute(k) : null),
    setAttr: (n, k, v) => n.setAttribute(k, String(v)),
    removeAttr: (n, k) => n.removeAttribute(k),
    tag: (n) => String(n?.tagName ?? '').toLowerCase(),
    text: (n) => n?.textContent ?? '',
    isConnected: (n) => !!n?.isConnected,
    contains: (a, b) => !!(a && b && typeof a.contains === 'function' && a.contains(b)),
    activeElement: () => doc.activeElement ?? null,
    focus(n) {
      if (!n || typeof n.focus !== 'function') return false;
      n.focus();
      return doc.activeElement === n;
    },
    now: () => (win?.performance?.now ? win.performance.now() : Date.now()),
    isRendered: (n) => {
      if (!win || typeof win.getComputedStyle !== 'function') return true;
      return win.getComputedStyle(n).display !== 'none';
    },
    getById: (id) => (typeof doc.getElementById === 'function' ? doc.getElementById(id) : null),
    on(type, fn) {
      const wrapped = (e) => fn(normalizeDomEvent(e));
      doc.addEventListener(type, wrapped, true);
      return () => doc.removeEventListener(type, wrapped, true);
    },
  };
}

const KEY_CODES = {
  Enter: 13, Escape: 27, ' ': 32, Tab: 9, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35,
};

/**
 * 离线假 DOM + 端口，模拟浏览器默认行为：
 *  - Enter keydown 在原生按钮/链接上未被 preventDefault 时派发 click(detail=0)
 *  - Space keyup 在原生按钮上（且 keydown 也在它上面）未被阻止时派发 click
 *  - Tab 未被阻止时按浏览器顺序移动焦点，越界则焦点离开页面（active=null）
 *  - 原生 disabled 控件不接收 click；IME 处理中的按键（isComposing/229）无默认动作
 * leakyClicks=true 模拟「即使 preventDefault 仍派发合成 click」的不一致实现。
 * safariCompositionKeys=true 模拟 compositionend 之后又补发一个 isComposing=false 的提交键。
 */
export function createFakeDom({ leakyClicks = false, safariCompositionKeys = false } = {}) {
  let clock = 0;
  let active = null;
  let spaceDownTarget = null;
  const handlers = new Map();

  function h(tag, attrs = {}, children = []) {
    const node = { tag: String(tag).toLowerCase(), attrs: new Map(), children: [], parent: null, textContent: '' };
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') node.textContent = String(v);
      else if (v === false || v == null) continue;
      else node.attrs.set(k, v === true ? '' : String(v));
    }
    for (const c of children) append(node, c);
    return node;
  }
  const contains = (a, b) => {
    for (let n = b; n; n = n.parent) if (n === a) return true;
    return false;
  };
  function append(parent, child) {
    if (typeof child === 'string') {
      parent.textContent += child;
      return child;
    }
    if (child.parent) remove(child);
    child.parent = parent;
    parent.children.push(child);
    return child;
  }
  function remove(n) {
    const p = n.parent;
    if (!p) return n;
    p.children.splice(p.children.indexOf(n), 1);
    n.parent = null;
    if (active && contains(n, active)) active = null;
    return n;
  }

  const doc = h('body');
  const text = (n) => [n.textContent, ...n.children.map(text)].filter(Boolean).join(' ').trim();
  const findId = (id) => {
    const stack = [doc];
    while (stack.length) {
      const n = stack.pop();
      if (n.attrs.get('id') === id) return n;
      stack.push(...n.children);
    }
    return null;
  };

  function dispatch(type, init) {
    const ev = {
      type, key: undefined, code: undefined, target: null,
      shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
      repeat: false, isComposing: false, keyCode: 0, detail: 0,
      ...init,
      timeStamp: clock,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
    };
    for (const fn of [...(handlers.get(type) ?? [])]) fn(ev);
    return ev;
  }

  const port = {
    parent: (n) => n?.parent ?? null,
    children: (n) => [...(n?.children ?? [])],
    attr: (n, k) => (n?.attrs.has(k) ? n.attrs.get(k) : null),
    setAttr: (n, k, v) => {
      n.attrs.set(k, String(v));
    },
    removeAttr: (n, k) => {
      n.attrs.delete(k);
    },
    tag: (n) => n?.tag ?? '',
    text,
    isConnected: (n) => contains(doc, n),
    contains,
    activeElement: () => active,
    focus(n) {
      if (!n || !isFocusable(port, n)) return false;
      if (active === n) return true;
      active = n;
      dispatch('focusin', { target: n });
      return true;
    },
    now: () => clock,
    isRendered: (n) => !/display\s*:\s*none/i.test(n?.attrs.get('style') ?? ''),
    getById: findId,
    on(type, fn) {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type).add(fn);
      return () => handlers.get(type).delete(fn);
    },
  };

  const isNativeButton = (n) => !!n && n !== doc && !!activationKind(port, n)?.nativeButton && !isNativelyDisabled(port, n);
  const isNativeLink = (n) => !!n && (n.tag === 'a' || n.tag === 'area') && n.attrs.has('href');

  function nativeTab(shift) {
    const order = computeTabOrder(port, doc);
    if (!order.length) return;
    const idx = order.indexOf(active);
    const next = idx < 0 ? (shift ? order.length - 1 : 0) : idx + (shift ? -1 : 1);
    if (next < 0 || next >= order.length) active = null;
    else port.focus(order[next]);
  }

  function click(node, { detail = 1 } = {}) {
    if (!node || isNativelyDisabled(port, node)) return null;
    if (detail > 0) {
      let f = node;
      while (f && !isFocusable(port, f)) f = f.parent;
      if (f) port.focus(f);
    }
    return dispatch('click', { target: node, detail });
  }

  function keyDown(key, opts = {}) {
    const target = active ?? doc;
    const ev = dispatch('keydown', { target, key, keyCode: KEY_CODES[key] ?? 0, ...opts });
    if (ev.isComposing || ev.keyCode === 229) return ev;
    const prevented = ev.defaultPrevented;
    if (key === ' ') spaceDownTarget = target;
    if (key === 'Tab' && !prevented && !ev.ctrlKey && !ev.altKey && !ev.metaKey) nativeTab(!!ev.shiftKey);
    if (key === 'Enter' && (!prevented || leakyClicks) && (isNativeButton(target) || isNativeLink(target))) {
      click(target, { detail: 0 });
    }
    return ev;
  }

  function keyUp(key, opts = {}) {
    const target = active ?? doc;
    const ev = dispatch('keyup', { target, key, keyCode: KEY_CODES[key] ?? 0, ...opts });
    if (key === ' ') {
      const downOn = spaceDownTarget;
      spaceDownTarget = null;
      if ((!ev.defaultPrevented || leakyClicks) && downOn === target && isNativeButton(target)) click(target, { detail: 0 });
    }
    return ev;
  }

  function press(key, opts = {}) {
    const down = keyDown(key, opts);
    keyUp(key, { ...opts, repeat: false });
    return down;
  }

  function compose(str, { commit = 'Enter' } = {}) {
    const target = active ?? doc;
    dispatch('compositionstart', { target, data: '' });
    for (const ch of str) {
      dispatch('keydown', { target, key: ch, keyCode: 229, isComposing: true });
      dispatch('keyup', { target, key: ch, keyCode: 229, isComposing: true });
    }
    dispatch('keydown', { target, key: commit, keyCode: 229, isComposing: true });
    dispatch('compositionend', { target, data: commit === 'Escape' ? '' : str });
    if (safariCompositionKeys) dispatch('keydown', { target, key: commit, keyCode: KEY_CODES[commit] ?? 0, isComposing: false });
    dispatch('keyup', { target, key: commit, keyCode: KEY_CODES[commit] ?? 0, isComposing: false });
  }

  return {
    doc,
    port,
    h,
    append,
    mount: (n) => append(doc, n),
    remove,
    byId: findId,
    dispatch,
    keyDown,
    keyUp,
    press,
    click,
    compose,
    advance: (ms) => {
      clock += ms;
    },
    get active() {
      return active;
    },
  };
}
