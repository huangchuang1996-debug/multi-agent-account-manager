// H50-C10 桌面排版可读性：局部 CSS（仅作用于 .h50-reading）、作用域校验与虚构预览。
// 不触碰 :root / html / body，不使用 !important，不声明全局 @ 规则。

export const SCOPE_CLASS = 'h50-reading';
export const THEME_ATTR = 'data-h50-theme';

const S = `.${SCOPE_CLASS}`;

export const THEMES = Object.freeze({
  light: Object.freeze({
    bg: '#ffffff',
    surface: '#f4f6f8',
    text: '#1b1f24',
    muted: '#4a5560',
    border: '#6b7785',
    accent: '#0b5cad',
    accentText: '#ffffff',
    focus: '#0b5cad',
    ok: '#1e6b34',
    warn: '#8a5a00',
    missing: '#b3261e',
    missingBg: '#fdecea',
  }),
  dark: Object.freeze({
    bg: '#15181c',
    surface: '#1f242a',
    text: '#e8ecf0',
    muted: '#b4bec8',
    border: '#8b96a3',
    accent: '#7cb8ff',
    accentText: '#0b1320',
    focus: '#ffd166',
    ok: '#7fd492',
    warn: '#f2c14e',
    missing: '#ff8a80',
    missingBg: '#3a1c1a',
  }),
});

const kebab = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function themeVars(theme, indent) {
  return Object.entries(theme)
    .map(([k, v]) => `${indent}--h50-${kebab(k)}: ${v};`)
    .join('\n');
}

export function buildReadingCss() {
  return `/* H50-C10 reading styles — scoped to ${S} */
${S} {
${themeVars(THEMES.light, '  ')}
  color-scheme: light;
  background: var(--h50-bg);
  color: var(--h50-text);
  font-size: 1rem;
  line-height: 1.55;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: break-word;
}
${S}[${THEME_ATTR}="dark"] {
${themeVars(THEMES.dark, '  ')}
  color-scheme: dark;
}
@media (prefers-color-scheme: dark) {
  ${S}:not([${THEME_ATTR}="light"]) {
${themeVars(THEMES.dark, '    ')}
    color-scheme: dark;
  }
}
${S} *,
${S} *::before,
${S} *::after {
  box-sizing: border-box;
}

${S} .h50-status-board {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
  gap: 0.75rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
${S} .h50-status-item {
  min-width: 0;
  padding: 0.75rem 1rem;
  background: var(--h50-surface);
  color: var(--h50-text);
  border: 1px solid var(--h50-border);
  border-inline-start-width: 0.375rem;
  border-radius: 0.375rem;
}
${S} .h50-status-item[data-status="ok"] {
  border-inline-start-color: var(--h50-ok);
}
${S} .h50-status-item[data-status="warn"] {
  border-inline-start-style: double;
  border-inline-start-color: var(--h50-warn);
}
${S} .h50-status-item[data-status="missing"] {
  border-inline-start-style: dashed;
  border-inline-start-color: var(--h50-missing);
  background: var(--h50-missing-bg);
}
${S} .h50-status-label {
  display: block;
  font-weight: 600;
}
${S} .h50-status-value {
  display: block;
  font-size: 1.25em;
  font-variant-numeric: tabular-nums;
}
${S} .h50-status-note {
  display: block;
  color: var(--h50-muted);
}

${S} .h50-channel-name {
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: normal;
  hyphens: auto;
}

${S} .h50-missing-evidence {
  margin: 1rem 0;
  padding: 0.75rem 1rem;
  background: var(--h50-missing-bg);
  color: var(--h50-text);
  border: 2px dashed var(--h50-missing);
  border-radius: 0.375rem;
}
${S} .h50-missing-tag {
  color: var(--h50-missing);
  font-weight: 700;
}
${S} .h50-missing-evidence ul {
  margin: 0.5rem 0 0;
  padding-inline-start: 1.25rem;
}

${S} .h50-table-scroll {
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  border: 1px solid var(--h50-border);
  border-radius: 0.375rem;
}
${S} .h50-table-scroll > table {
  width: 100%;
  min-width: 36rem;
  border-collapse: collapse;
}
${S} .h50-table-scroll caption {
  padding: 0.5rem 0.75rem;
  text-align: start;
  font-weight: 600;
}
${S} .h50-table-scroll th,
${S} .h50-table-scroll td {
  padding: 0.5rem 0.75rem;
  text-align: start;
  vertical-align: top;
  border-bottom: 1px solid var(--h50-border);
}
${S} .h50-table-scroll th {
  background: var(--h50-surface);
  white-space: nowrap;
}
${S} .h50-table-scroll td .h50-channel-name {
  display: block;
  min-width: 10em;
  max-width: 28em;
}
${S} .h50-num {
  text-align: end;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

${S} .h50-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
${S} button,
${S} .h50-btn {
  min-height: 2.75rem;
  min-width: 2.75rem;
  padding: 0.5rem 1rem;
  font: inherit;
  line-height: 1.3;
  text-align: center;
  white-space: normal;
  overflow-wrap: anywhere;
  background: var(--h50-surface);
  color: var(--h50-text);
  border: 1px solid var(--h50-border);
  border-radius: 0.375rem;
  cursor: pointer;
}
${S} .h50-btn-primary {
  background: var(--h50-accent);
  color: var(--h50-accent-text);
  border-color: var(--h50-accent);
}
${S} button:disabled,
${S} .h50-btn[aria-disabled="true"] {
  background: var(--h50-surface);
  color: var(--h50-muted);
  border-style: dashed;
  cursor: not-allowed;
}

${S} :focus-visible {
  outline: 3px solid var(--h50-focus);
  outline-offset: 2px;
}

@media (max-width: 40em) {
  ${S} .h50-actions > button,
  ${S} .h50-actions > .h50-btn {
    flex: 1 1 100%;
  }
  ${S} .h50-status-item {
    padding: 0.625rem 0.75rem;
  }
}

@media (forced-colors: active) {
  ${S} :focus-visible {
    outline-color: Highlight;
  }
  ${S} .h50-status-item[data-status="missing"],
  ${S} .h50-missing-evidence {
    border-color: CanvasText;
  }
}
`;
}

const ALLOWED_AT_RULES = ['@media', '@supports', '@container'];
const SCOPE_HEAD = /^\.h50-reading(?![\w-])[^\s>+~]*/;
const GLOBAL_TOKEN = /(^|[\s>+~(,])(html|body|:root|:host)(?![\w-])/i;

function splitSelectors(prelude) {
  const parts = [];
  let depth = 0;
  let buf = '';
  for (const ch of prelude) {
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(buf.trim());
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

// 面向本模块自身产出的简单 CSS：不处理含花括号的字符串值，也不支持 CSS 嵌套。
export function parseCssOutline(css) {
  const src = String(css).replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [];
  const atRules = [];
  const problems = [];
  const stack = [];
  let buf = '';
  for (const ch of src) {
    if (ch === '{') {
      const prelude = buf.trim();
      buf = '';
      if (stack.at(-1) === 'rule') problems.push(`不支持嵌套规则: ${prelude}`);
      if (prelude.startsWith('@')) {
        atRules.push(prelude);
        stack.push('at');
      } else {
        selectors.push(...splitSelectors(prelude));
        stack.push('rule');
      }
    } else if (ch === '}') {
      if (!stack.length) throw new Error('CSS 花括号不平衡');
      stack.pop();
      buf = '';
    } else if (ch === ';' && stack.at(-1) !== 'rule') {
      const statement = buf.trim();
      if (statement) atRules.push(statement);
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (stack.length) throw new Error('CSS 花括号不平衡');
  return { selectors, atRules, problems };
}

export function validateScopedCss(css) {
  const violations = [];
  let outline;
  try {
    outline = parseCssOutline(css);
  } catch (err) {
    return { ok: false, violations: [err.message] };
  }
  violations.push(...outline.problems);
  for (const sel of outline.selectors) {
    const head = sel.match(SCOPE_HEAD);
    if (!head) {
      violations.push(`选择器未以 .${SCOPE_CLASS} 开头: ${sel}`);
      continue;
    }
    const rest = sel.slice(head[0].length).trimStart();
    if (rest.startsWith('+') || rest.startsWith('~')) {
      violations.push(`选择器通过兄弟组合器逃出作用域: ${sel}`);
    }
    if (GLOBAL_TOKEN.test(sel)) violations.push(`选择器引用全局元素: ${sel}`);
  }
  for (const at of outline.atRules) {
    if (!ALLOWED_AT_RULES.some((p) => at.toLowerCase().startsWith(p))) {
      violations.push(`不允许的 @ 规则: ${at}`);
    }
  }
  if (/!\s*important/i.test(String(css))) violations.push('禁止使用 !important');
  return { ok: violations.length === 0, violations };
}

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 全部为虚构样例，不对应任何真实渠道或业务数据。
export const FIXTURE = Object.freeze({
  title: '虚构周报看板（示例）',
  status: Object.freeze([
    { label: '已报渠道', value: '12', status: 'ok', note: '示例数据' },
    { label: '待复核', value: '3', status: 'warn', note: '示例：数据口径待确认' },
    { label: '缺报', value: '2', status: 'missing', note: '示例：缺少证据截图' },
  ]),
  rows: Object.freeze([
    { channel: '示例渠道A-华东区域线上旗舰店超长名称用于测试自动换行与放大后的可读性', orders: 1280, amount: '¥ 56,320.00', state: '已报' },
    { channel: 'Example-Channel-With-An-Extremely-Long-Unbroken-Identifier_000000000000000000', orders: 42, amount: '¥ 1,024.50', state: '待复核' },
    { channel: '示例渠道C', orders: 0, amount: '—', state: '缺报' },
  ]),
  missing: Object.freeze([
    '示例渠道C：未提交 2026-W51 订单截图（虚构）',
    '示例渠道D-西南区域社区团购测试用超长渠道名称：缺少对账单原件（虚构）',
  ]),
});

function renderSection(data, theme, heading) {
  const status = data.status
    .map(
      (s) => `      <li class="h50-status-item" data-status="${escapeHtml(s.status)}">
        <span class="h50-status-label">${escapeHtml(s.label)}</span>
        <span class="h50-status-value">${escapeHtml(s.value)}</span>
        <span class="h50-status-note">${escapeHtml(s.note)}</span>
      </li>`,
    )
    .join('\n');
  const rows = data.rows
    .map(
      (r) => `          <tr>
            <td><span class="h50-channel-name">${escapeHtml(r.channel)}</span></td>
            <td class="h50-num">${escapeHtml(r.orders)}</td>
            <td class="h50-num">${escapeHtml(r.amount)}</td>
            <td>${escapeHtml(r.state)}</td>
          </tr>`,
    )
    .join('\n');
  const missing = data.missing
    .map((m) => `        <li><span class="h50-channel-name">${escapeHtml(m)}</span></li>`)
    .join('\n');
  return `  <section class="${SCOPE_CLASS}" ${THEME_ATTR}="${theme}" aria-label="${escapeHtml(heading)}">
    <h2>${escapeHtml(heading)}</h2>
    <ul class="h50-status-board">
${status}
    </ul>
    <div class="h50-missing-evidence" role="note">
      <span class="h50-missing-tag">缺报证据</span>
      <ul>
${missing}
      </ul>
    </div>
    <div class="h50-table-scroll" data-h50-scroll="" tabindex="0" role="region" aria-label="渠道明细（可横向滚动）">
      <table>
        <caption>渠道明细</caption>
        <thead>
          <tr><th scope="col">渠道</th><th scope="col">订单数</th><th scope="col">金额</th><th scope="col">状态</th></tr>
        </thead>
        <tbody>
${rows}
        </tbody>
      </table>
    </div>
    <div class="h50-actions">
      <button type="button" class="h50-btn h50-btn-primary">确认提交（示例）</button>
      <button type="button" class="h50-btn">导出一份用于核对的较长按钮文案（示例）</button>
      <button type="button" class="h50-btn" disabled>不可用（示例）</button>
      <a class="h50-btn" href="#" aria-disabled="true">链接样式按钮（示例）</a>
    </div>
  </section>`;
}

// 离线预览页：亮 / 暗 / 窄栏三种容器并排，仅供人工目测，外层宽度限制只存在于预览页本身。
export function buildPreviewHtml(data = FIXTURE) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(data.title)}</title>
<style>
${buildReadingCss()}
</style>
</head>
<body>
${renderSection(data, 'light', `${data.title} · 亮色`)}
${renderSection(data, 'dark', `${data.title} · 暗色`)}
  <div style="max-width: 20rem">
${renderSection(data, 'light', `${data.title} · 窄栏`)}
  </div>
</body>
</html>
`;
}
