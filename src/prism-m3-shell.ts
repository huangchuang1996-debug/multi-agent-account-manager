export const M3_NARROW_MAX = 1050;

export function m3IsNarrow(width: number): boolean {
  return width <= M3_NARROW_MAX;
}

export function m3MotionPaused(opts: {
  reduceMotion?: boolean;
  performanceMode?: boolean;
  still?: boolean;
  prefersReduced?: boolean;
}): boolean {
  return Boolean(opts.reduceMotion || opts.performanceMode || opts.still || opts.prefersReduced);
}

export function m3WallpaperMarkup(): string {
  return `<div class="m3-aurora"></div><svg viewBox="0 0 1500 1000" preserveAspectRatio="none" aria-hidden="true"><defs>
<linearGradient id="m3-ocean" x1="1" y1="0" x2=".6" y2=".94"><stop stop-color="#c0f6ff" stop-opacity="0"/><stop offset=".46" stop-color="#9be7ff" stop-opacity=".1"/><stop offset=".77" stop-color="#629eff" stop-opacity=".74"/><stop offset=".9" stop-color="#7ccfff" stop-opacity=".54"/><stop offset="1" stop-color="#ffffff" stop-opacity=".35"/></linearGradient>
<linearGradient id="m3-bloom" x1="1" y1=".1" x2=".7" y2=".7"><stop stop-color="#ffb6e3"/><stop offset=".37" stop-color="#c394ff" stop-opacity=".7"/><stop offset=".65" stop-color="#b9adff" stop-opacity=".33"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
</defs><path d="M-100 -100H1550V280C850 -170 730 990 -100 835Z" fill="url(#m3-ocean)" stroke="#ffffff70" stroke-width="3"/><path d="M-100 995 C540 660 1230 875 1580 170V1150H-100Z" fill="url(#m3-bloom)" stroke="#fffe" stroke-width="2"/><path d="M580 1250 C670 455 1420 810 1570 230V1180Z" fill="url(#m3-ocean)" stroke="#fffa" stroke-width="2"/></svg><div class="m3-wash"></div>`;
}

const SIDE_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6Q3 4 5 4ZM9 4v16"/></svg>`;
const PAUSE_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>`;
export function labelHomeBusinessLines(lines: string[]): string[] {
  if (!lines.length) return lines;
  const labeledHead = lines[0].split(/\s*｜\s*/).map((raw) => {
    const part = raw.trim();
    if (!part) return "";
    if (part.startsWith("正式回执实绩")) return `正式回执口径 · ${part}`;
    if (part.startsWith("人数单列")) return `人数摘要 · ${part}`;
    if (/应到 \d+ 渠道/.test(part) && /缺报/.test(part)) return `次数日报覆盖口径 · ${part}`;
    return part;
  }).filter(Boolean).join(" ｜ ");
  return [labeledHead, ...lines.slice(1).map((line) => line.startsWith("明细 · ") ? line : `明细 · ${line}`)];
}

function bindAvatarFallback(doc: Document): void {
  doc.querySelectorAll<HTMLImageElement>("img.pr-avatar[data-pr-avatar-fallback]").forEach((img) => {
    if (img.dataset.m3AvatarBound) return;
    img.dataset.m3AvatarBound = "1";
    const fallback = () => {
      const span = doc.createElement("span");
      span.className = img.className;
      span.setAttribute("aria-hidden", "true");
      span.textContent = img.dataset.prAvatarFallback || "主";
      img.replaceWith(span);
    };
    img.addEventListener("error", fallback, { once: true });
    if (img.complete && img.naturalWidth === 0) fallback();
  });
}

function syncMotion(doc: Document): void {
  const root = doc.documentElement;
  const paused = m3MotionPaused({
    reduceMotion: root.dataset.reduceMotion === "true",
    performanceMode: root.dataset.perfMode === "true",
    still: root.classList.contains("m3-still"),
    prefersReduced: Boolean(doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches),
  });
  root.classList.toggle("m3-motion-paused", paused);
}

export function mountM3Shell(doc: Document = document): void {
  const shell = doc.querySelector<HTMLElement>(".desktop-shell.wx-desktop");
  if (!shell) return;

  if (!shell.querySelector(":scope > .m3-wallpaper")) {
    const wrap = doc.createElement("div");
    wrap.className = "m3-wallpaper";
    wrap.setAttribute("aria-hidden", "true");
    wrap.innerHTML = m3WallpaperMarkup();
    shell.prepend(wrap);
  }

  if (!shell.querySelector(":scope > .m3-shade")) {
    const shade = doc.createElement("button");
    shade.type = "button";
    shade.className = "m3-shade";
    shade.setAttribute("aria-label", "关闭导航");
    shade.addEventListener("click", () => {
      closeM3Overlays(doc);
    });
    shell.append(shade);
  }

  const topLeft = shell.querySelector(".glass-topbar-left");
  if (topLeft && !topLeft.querySelector("[data-m3-nav]")) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "m3-nav-toggle";
    btn.dataset.m3Nav = "1";
    btn.title = "打开导航";
    btn.setAttribute("aria-label", "打开导航");
    btn.setAttribute("aria-expanded", "false");
    btn.innerHTML = SIDE_ICON;
    btn.addEventListener("click", () => {
      const open = shell.classList.toggle("m3-nav-open");
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) shell.querySelector(".m3-shell.m3-open")?.classList.remove("m3-open");
      else btn.focus();
    });
    topLeft.prepend(btn);
  }

  const topRight = shell.querySelector(".glass-topbar-right");
  if (topRight && !topRight.querySelector("[data-m3-still]")) {
    const pause = doc.createElement("button");
    pause.type = "button";
    pause.className = "m3-still-toggle";
    pause.dataset.m3Still = "1";
    pause.title = "暂停动效";
    pause.setAttribute("aria-label", "暂停动效");
    pause.setAttribute("aria-pressed", doc.documentElement.classList.contains("m3-still") ? "true" : "false");
    pause.innerHTML = PAUSE_ICON;
    pause.addEventListener("click", () => {
      const still = doc.documentElement.classList.toggle("m3-still");
      pause.setAttribute("aria-pressed", still ? "true" : "false");
      syncMotion(doc);
    });
    topRight.prepend(pause);
  }

  if (!shell.dataset.m3Keys) {
    shell.dataset.m3Keys = "1";
    doc.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") return;
      closeM3Overlays(doc);
    });
    doc.addEventListener("click", (ev) => {
      const biz = doc.querySelector<HTMLElement>(".m3-shell.m3-open");
      if (!biz) return;
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      if (target.closest(".m3-aside") || target.closest("[data-m3-menu]")) return;
      biz.classList.remove("m3-open");
      biz.querySelector<HTMLElement>("[data-m3-menu]")?.focus();
    });
  }

  const opsFocus = Boolean(shell.querySelector(".pr-page .m3-shell"));
  shell.classList.toggle("m3-ops-focus", opsFocus);
  const backHost = shell.querySelector(".glass-topbar-left");
  if (opsFocus && backHost && !backHost.querySelector("[data-m3-back-prism]")) {
    const back = doc.createElement("button");
    back.type = "button";
    back.className = "m3-back-prism";
    back.dataset.m3BackPrism = "1";
    back.dataset.desktopTab = "prism-home";
    back.textContent = "回折光";
    back.addEventListener("click", () => {
      doc.querySelector<HTMLElement>('.pr-sidebar [data-desktop-tab="prism-home"]')?.click();
    });
    backHost.append(back);
  }
  if (!opsFocus) backHost?.querySelector(".m3-back-prism")?.remove();
  const topbar = shell.querySelector(".glass-topbar");
  const opsBar = shell.querySelector(".m3-ops-bar");
  if (opsFocus && topbar && opsBar && opsBar.parentElement !== topbar) topbar.append(opsBar);

  bindAvatarFallback(doc);
  syncMotion(doc);
}

export function closeM3Overlays(doc: Document = document): void {
  const current = doc.querySelector<HTMLElement>(".desktop-shell.wx-desktop");
  if (!current) return;
  const navOpen = current.classList.contains("m3-nav-open");
  const biz = current.querySelector<HTMLElement>(".m3-shell.m3-open");
  current.classList.remove("m3-nav-open");
  current.querySelector("[data-m3-nav]")?.setAttribute("aria-expanded", "false");
  biz?.classList.remove("m3-open");
  if (navOpen) current.querySelector<HTMLElement>("[data-m3-nav]")?.focus();
  else if (biz) (biz.querySelector<HTMLElement>(".m3-mobile-only[data-m3-menu]") ?? biz.querySelector<HTMLElement>("[data-m3-menu]"))?.focus();
}

export function releaseM3ShellColumnBubble(doc: Document = document): void {
  doc.querySelectorAll<HTMLElement>(".m3-shell[data-m3-column], .m3-shell[data-m3-space]").forEach((shell) => {
    if (shell.tagName !== "BUTTON") shell.onclick = null;
  });
}
