import { autoResizeComposerTextarea } from "./composer-size";

const paths = {
  attach: '<path d="m20 11-8.8 8.8a5.5 5.5 0 0 1-7.8-7.8l9-9a3.8 3.8 0 0 1 5.4 5.4l-9 9a2 2 0 1 1-2.8-2.8l8-8"/>',
  mode: '<path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  send: '<path d="M12 20V4M5 11l7-7 7 7"/>',
  expand: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5"/>',
  collapse: '<path d="M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5"/>',
  mention: '<circle cx="12" cy="12" r="4"/><path d="M16 8v6a2 2 0 0 0 4 0v-2a8 8 0 1 0-4 7"/>',
  note: '<rect x="5" y="3" width="15" height="18" rx="2"/><path d="M3 8h4m-4 8h4m4-8h5m-5 4h4"/>',
  template: '<path d="M10 4a7 7 0 0 0 7 7 7 7 0 0 0-7 7 7 7 0 0 0-7-7 7 7 0 0 0 7-7ZM18 3v4m-2-2h4m-2 10v5m-2.5-2.5h5"/>',
};
export function composerIcon(name: keyof typeof paths) {
  return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}
export const composerExpand = `<button type="button" class="pr-write-expand" aria-label="展开输入框" title="展开输入框" aria-pressed="false">${composerIcon("expand")}</button>`;
export const composerKeys = '<span class="pr-write-keys">Shift + Enter 换行</span>';

export function modeLabel(mode: string, hops: number) {
  switch (mode) {
    case "commander": return `指挥官 · ${hops} 轮`;
    case "a2a_relay": return `接力 · ${hops} 跳`;
    case "review": return "交叉评审";
    default: return "并行协作";
  }
}

// Keep writing preferences across snapshot renders, never across unrelated topics.
let expanded = "";
let openMode = "";
let bindings: AbortController | undefined;
export function bindDesktopComposers() {
  bindings?.abort();
  bindings = new AbortController();
  const {signal} = bindings;
  const rows = document.querySelectorAll<HTMLElement>(".pr-write-row");
  if (!rows.length) { expanded = openMode = ""; return; }
  for (const row of rows) {
    const panel = row.closest(".group-composer");
    const editor = row.querySelector<HTMLTextAreaElement>("textarea");
    const toggle = row.querySelector<HTMLButtonElement>(".pr-write-expand");
    const history = panel?.parentElement?.querySelector<HTMLElement>(".group-messages");
    const id = history?.dataset.chatTopic ?? history?.dataset.chatScrollKey;
    if (!editor || !id || !toggle || !panel) continue;
    const mode = row.querySelector<HTMLDetailsElement>(".pr-mode");
    const targets = panel.querySelector<HTMLElement>(".wx-target-popover");
    const hideTargets = () => {
      if (!targets || targets.hidden) return;
      targets.hidden = true;
      const button = panel.querySelector<HTMLElement>("#wx-group-target-popover-btn");
      button?.setAttribute("aria-expanded", "false");
      button?.classList.remove("is-open");
      button?.dispatchEvent(new Event("pr-dismiss"));
    };
    if (mode) {
      mode.open = openMode === id && !targets;
      mode.addEventListener("toggle", () => {
        if (mode.open) hideTargets();
        openMode = mode.open ? id : "";
      }, {signal});
    }
    const resize = (on: boolean) => {
      row.classList.toggle("is-expanded", on);
      toggle.title = on ? "收起输入框" : "展开输入框";
      toggle.setAttribute("aria-label", toggle.title);
      toggle.setAttribute("aria-pressed", String(on));
      toggle.innerHTML = composerIcon(on ? "collapse" : "expand");
      autoResizeComposerTextarea(editor);
    };
    if (expanded === id) resize(true);
    else expanded = "";
    toggle.onclick = () => {
      expanded = expanded === id ? "" : id;
      resize(expanded === id);
      editor.focus({preventScroll:true});
    };
    // Preserve the cursor when a tool is clicked while the editor has focus.
    row.addEventListener("mousedown", e => {
      if (e.button === 0 && document.activeElement === editor && (e.target as Element).closest("button")) e.preventDefault();
    }, {signal});
    document.addEventListener("pointerdown", e => {
      const node = e.target as Node;
      if (mode && !mode.contains(node)) { mode.open = false; openMode = ""; }
      if (!targets?.contains(node) && !(node as Element).closest("#wx-group-target-popover-btn")) hideTargets();
    }, {signal});
    document.addEventListener("keydown", e => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
      if (document.activeElement === editor && panel.querySelector(".group-mention-menu:not([hidden])")) return;
      if (mode?.open) {
        mode.open = false;
        openMode = "";
        mode.querySelector("summary")?.focus();
      } else if (targets && !targets.hidden) {
        hideTargets();
        editor.focus();
      } else if (expanded === id && document.activeElement === editor && !panel.querySelector(".group-mention-menu:not([hidden])")) {
        expanded = "";
        resize(false);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    }, {signal,capture:true});
    editor.addEventListener("input", () => {
      if (!editor.value && expanded === id) { expanded = ""; resize(false); }
    }, {signal});
  }
}
