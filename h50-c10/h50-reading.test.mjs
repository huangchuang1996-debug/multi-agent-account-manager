import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SCOPE_CLASS,
  THEMES,
  FIXTURE,
  buildReadingCss,
  buildPreviewHtml,
  escapeHtml,
  parseCssOutline,
  validateScopedCss,
} from './h50-reading.mjs';

const css = buildReadingCss();

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function declarationsOf(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : '';
}

test('生成的 CSS 全部限定在 .h50-reading 作用域内', () => {
  const result = validateScopedCss(css);
  assert.deepEqual(result.violations, []);
  assert.equal(result.ok, true);
  const { selectors } = parseCssOutline(css);
  assert.ok(selectors.length > 20);
  for (const sel of selectors) assert.match(sel, /^\.h50-reading(?![\w-])/);
});

test('校验器能拦截各类全局覆盖写法', () => {
  const bad = {
    'body 选择器': 'body { margin: 0; }',
    ':root 变量': ':root { --x: 1; }',
    'html 后代': '.h50-reading html a { color: red; }',
    '前缀相似类名': '.h50-readingx a { color: red; }',
    '兄弟组合器逃逸': '.h50-reading ~ p { color: red; }',
    '相邻兄弟逃逸': '.h50-reading + p { color: red; }',
    '选择器列表混入全局': '.h50-reading a, p { color: red; }',
    '@media 内未限定': '@media (max-width: 40em) { div { color: red; } }',
    '!important': '.h50-reading a { color: red !important; }',
    '@import': '@import url(x.css);',
    '@keyframes 全局名': '@keyframes spin { from { opacity: 0; } }',
    '@font-face': '@font-face { font-family: x; }',
    '嵌套规则': '.h50-reading { a { color: red; } }',
    '花括号不平衡': '.h50-reading a { color: red;',
  };
  for (const [name, sample] of Object.entries(bad)) {
    const r = validateScopedCss(sample);
    assert.equal(r.ok, false, `应拦截：${name}`);
    assert.ok(r.violations.length > 0, `应给出原因：${name}`);
  }
});

test('校验器放行作用域内的合法写法', () => {
  const good = `
    .h50-reading a:not([href^="x,y"]) { color: red; }
    .h50-reading > .h50-x ~ .h50-y { color: red; }
    .h50-reading tbody td { color: red; }
    @supports (overflow-wrap: anywhere) { .h50-reading .h50-x { overflow-wrap: anywhere; } }
    @container (max-width: 30em) { .h50-reading .h50-x { display: block; } }
  `;
  assert.deepEqual(validateScopedCss(good).violations, []);
});

test('明暗主题配色满足 WCAG 对比度（正文 4.5:1，边框与焦点 3:1）', () => {
  for (const [name, t] of Object.entries(THEMES)) {
    const textPairs = [
      ['text', 'bg'], ['text', 'surface'], ['text', 'missingBg'],
      ['muted', 'bg'], ['muted', 'surface'],
      ['accentText', 'accent'],
      ['ok', 'bg'], ['ok', 'surface'],
      ['warn', 'bg'], ['warn', 'surface'],
      ['missing', 'bg'], ['missing', 'missingBg'],
    ];
    for (const [fg, bg] of textPairs) {
      const ratio = contrast(t[fg], t[bg]);
      assert.ok(ratio >= 4.5, `${name}: ${fg}/${bg} = ${ratio.toFixed(2)}`);
    }
    for (const [fg, bg] of [['border', 'bg'], ['border', 'surface'], ['focus', 'bg'], ['focus', 'surface'], ['accent', 'bg']]) {
      const ratio = contrast(t[fg], t[bg]);
      assert.ok(ratio >= 3, `${name}: ${fg}/${bg} = ${ratio.toFixed(2)}`);
    }
  }
});

test('主题变量只声明在作用域节点上，暗色支持显式属性与系统偏好', () => {
  assert.doesNotMatch(css, /:root|(^|[\s,])html\s*\{|(^|[\s,])body\s*\{/);
  assert.match(declarationsOf('.h50-reading'), /--h50-bg: #ffffff;/);
  assert.match(declarationsOf('.h50-reading[data-h50-theme="dark"]'), /--h50-bg: #15181c;/);
  assert.match(css, /@media \(prefers-color-scheme: dark\)\s*\{\s*\.h50-reading:not\(\[data-h50-theme="light"\]\)/);
  assert.match(css, /@media \(forced-colors: active\)/);
});

test('放大友好：字号与尺寸不使用 px，px 仅用于细线与焦点环', () => {
  const decls = [...css.matchAll(/\{([^{}]*)\}/g)]
    .flatMap((m) => m[1].split(';'))
    .map((d) => d.trim())
    .filter(Boolean);
  const sizing = decls.filter((d) => /^(font-size|(min-|max-)?(width|height)|padding|margin|gap)\s*:/.test(d));
  assert.ok(sizing.length > 10);
  for (const decl of sizing) assert.doesNotMatch(decl, /\dpx/, decl);
  const pxDecls = decls.filter((d) => /\dpx/.test(d));
  assert.ok(pxDecls.length > 0);
  for (const decl of pxDecls) assert.match(decl, /^(border(-bottom)?|outline|outline-offset)\s*:/, decl);
});

test('关键可读性规则存在：长文本换行、局部横滚、焦点可见、按钮触达尺寸、窄窗断点', () => {
  assert.match(declarationsOf('.h50-reading .h50-channel-name'), /overflow-wrap: anywhere;/);
  assert.match(declarationsOf('.h50-reading .h50-channel-name'), /min-width: 0;/);
  const scroll = declarationsOf('.h50-reading .h50-table-scroll');
  assert.match(scroll, /overflow-x: auto;/);
  assert.match(scroll, /max-width: 100%;/);
  assert.match(declarationsOf('.h50-reading .h50-table-scroll > table'), /min-width: 36rem;/);
  assert.match(declarationsOf('.h50-reading :focus-visible'), /outline: 3px solid var\(--h50-focus\);/);
  assert.match(css, /\.h50-reading \.h50-btn \{[^}]*min-height: 2\.75rem;/);
  assert.match(css, /\.h50-reading \.h50-btn \{[^}]*white-space: normal;/);
  assert.match(declarationsOf('.h50-reading .h50-status-board'), /minmax\(min\(100%, 15rem\), 1fr\)/);
  assert.match(css, /@media \(max-width: 40em\)/);
  assert.doesNotMatch(css, /text-overflow: ellipsis/);
});

test('缺报状态不只靠颜色区分（虚线边框 + 文字标签）', () => {
  assert.match(declarationsOf('.h50-reading .h50-status-item[data-status="missing"]'), /border-inline-start-style: dashed;/);
  assert.match(declarationsOf('.h50-reading .h50-status-item[data-status="warn"]'), /border-inline-start-style: double;/);
  assert.match(declarationsOf('.h50-reading .h50-missing-evidence'), /border: 2px dashed/);
  assert.match(buildPreviewHtml(), /<span class="h50-missing-tag">缺报证据<\/span>/);
});

test('虚构预览 HTML 覆盖 CSS 中的全部局部类名，且离线、无脚本', () => {
  const html = buildPreviewHtml();
  const classesInCss = new Set(css.match(/\.h50-[\w-]+/g).map((c) => c.slice(1)));
  const classesInHtml = new Set(
    [...html.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)),
  );
  for (const cls of classesInCss) assert.ok(classesInHtml.has(cls), `预览缺少 .${cls}`);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<link/i);
  for (const theme of ['light', 'dark']) assert.match(html, new RegExp(`class="${SCOPE_CLASS}" data-h50-theme="${theme}"`));
  assert.match(html, /max-width: 20rem/);
  assert.match(html, /tabindex="0" role="region" aria-label="渠道明细（可横向滚动）"/);
  for (const row of FIXTURE.rows) assert.ok(html.includes(escapeHtml(row.channel)));
});

test('预览对虚构数据做 HTML 转义', () => {
  assert.equal(escapeHtml(`<b a="1">'&'</b>`), '&lt;b a=&quot;1&quot;&gt;&#39;&amp;&#39;&lt;/b&gt;');
  const html = buildPreviewHtml({
    ...FIXTURE,
    rows: [{ channel: '<img src=x onerror=alert(1)>虚构', orders: 1, amount: '1', state: '已报' }],
  });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;虚构/);
});
