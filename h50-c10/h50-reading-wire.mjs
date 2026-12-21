// H50-C10 接线：把局部可读性样式挂到调用方指定的容器上，只改动该容器及其后代。
// 只依赖最小 DOM 接口（classList / get|set|removeAttribute / insertBefore / removeChild /
// getElementsByTagName / ownerDocument.createElement），便于离线注入替身测试。

import {
  SCOPE_CLASS,
  THEME_ATTR,
  buildReadingCss,
  validateScopedCss,
} from './h50-reading.mjs';

export const STYLE_MARK = 'data-h50-reading-style';
export const SCROLL_MARK = 'data-h50-scroll';
export const THEME_VALUES = Object.freeze(['auto', 'light', 'dark']);

const GLOBAL_TAGS = new Set(['HTML', 'HEAD', 'BODY']);

function assertRoot(root) {
  if (!root || root.nodeType !== 1 || !root.ownerDocument) {
    throw new TypeError('mountReading 需要一个元素节点作为容器');
  }
  const doc = root.ownerDocument;
  const tag = String(root.tagName).toUpperCase();
  if (GLOBAL_TAGS.has(tag) || root === doc.documentElement || root === doc.body) {
    throw new Error(`禁止挂到全局节点 <${tag.toLowerCase()}>，请传入局部容器`);
  }
}

function assertTheme(theme) {
  if (!THEME_VALUES.includes(theme)) {
    throw new RangeError(`未知主题: ${theme}（可选 ${THEME_VALUES.join(' / ')}）`);
  }
}

function applyTheme(root, theme) {
  assertTheme(theme);
  if (theme === 'auto') root.removeAttribute(THEME_ATTR);
  else root.setAttribute(THEME_ATTR, theme);
}

function findOwnStyle(root) {
  for (const child of root.childNodes) {
    if (child.nodeType === 1 && child.getAttribute(STYLE_MARK) !== null) return child;
  }
  return null;
}

function scrollLabel(table) {
  const caption = table.getElementsByTagName('caption')[0];
  const text = caption ? caption.textContent.trim() : '';
  return text ? `${text}（可横向滚动）` : '表格（可横向滚动）';
}

export function wrapTablesForScroll(root) {
  const doc = root.ownerDocument;
  const wrappers = [];
  for (const table of Array.from(root.getElementsByTagName('table'))) {
    const parent = table.parentNode;
    if (!parent || (parent.nodeType === 1 && parent.getAttribute(SCROLL_MARK) !== null)) continue;
    const wrapper = doc.createElement('div');
    wrapper.setAttribute('class', 'h50-table-scroll');
    wrapper.setAttribute(SCROLL_MARK, '');
    wrapper.setAttribute('tabindex', '0');
    wrapper.setAttribute('role', 'region');
    wrapper.setAttribute('aria-label', scrollLabel(table));
    parent.insertBefore(wrapper, table);
    wrapper.appendChild(table);
    wrappers.push(wrapper);
  }
  return wrappers;
}

function unwrap(wrapper) {
  const parent = wrapper.parentNode;
  if (!parent) return;
  while (wrapper.firstChild) parent.insertBefore(wrapper.firstChild, wrapper);
  parent.removeChild(wrapper);
}

export function mountReading(root, options = {}) {
  assertRoot(root);
  const { theme = 'auto', css = buildReadingCss(), wrapTables = true } = options;
  const check = validateScopedCss(css);
  if (!check.ok) {
    throw new Error(`样式未通过作用域校验:\n${check.violations.join('\n')}`);
  }
  assertTheme(theme);

  const hadClass = root.classList.contains(SCOPE_CLASS);
  const prevTheme = root.getAttribute(THEME_ATTR);
  let style = findOwnStyle(root);
  const createdStyle = !style;
  const prevCss = style ? style.textContent : null;

  root.classList.add(SCOPE_CLASS);
  if (createdStyle) {
    style = root.ownerDocument.createElement('style');
    style.setAttribute(STYLE_MARK, '');
    root.insertBefore(style, root.firstChild);
  }
  style.textContent = css;
  applyTheme(root, theme);
  const wrappers = wrapTables ? wrapTablesForScroll(root) : [];

  let mounted = true;
  return {
    setTheme(next) {
      if (!mounted) throw new Error('已卸载，不能再切换主题');
      applyTheme(root, next);
    },
    unmount() {
      if (!mounted) return;
      mounted = false;
      for (const w of wrappers) unwrap(w);
      if (createdStyle) {
        if (style.parentNode) style.parentNode.removeChild(style);
      } else {
        style.textContent = prevCss;
      }
      if (!hadClass) root.classList.remove(SCOPE_CLASS);
      if (prevTheme === null) root.removeAttribute(THEME_ATTR);
      else root.setAttribute(THEME_ATTR, prevTheme);
    },
  };
}
