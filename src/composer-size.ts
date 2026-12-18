// Measure the textarea alone, after removing flex's zero basis. The attachment
// strip has its own height and never consumes space reserved for typed lines.
export function autoResizeComposerTextarea(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  const min = el.id === "pr-home-input" ? 50 : el.id === "pr-share-input" ? 92 : 36;
  const expanded = el.closest?.(".pr-write-row")?.classList?.contains("is-expanded") === true;
  const cap = expanded ? Math.max(min, Math.min(520, Math.floor(window.innerHeight * .48)))
    : Math.max(min, Math.min(320, Math.floor(window.innerHeight * .36)));
  const scroll = el.scrollTop;
  el.style.height = "0px";
  el.style.overflowY = "hidden";
  const height = el.scrollHeight + el.offsetHeight - el.clientHeight;
  el.style.height = (expanded ? cap : Math.min(cap, Math.max(min, height))) + "px";
  if (height > cap) {
    el.style.overflowY = "auto";
    el.scrollTop = el.selectionEnd === el.value.length ? el.scrollHeight : scroll;
  }
}

let observer: ResizeObserver | undefined;
export function observeComposerWidths(): void {
  observer?.disconnect();
  if (typeof ResizeObserver === "undefined") return;
  const widths = new WeakMap<Element,number>();
  observer = new ResizeObserver(entries => {
    for (const {target,contentRect} of entries) {
      if (widths.get(target) === contentRect.width) continue;
      widths.set(target,contentRect.width);
      // Defer layout writes until WebKit has finished delivering resize records.
      requestAnimationFrame(() => {
        if (target.isConnected) autoResizeComposerTextarea(target as HTMLTextAreaElement);
      });
    }
  });
  document.querySelectorAll<HTMLTextAreaElement>(".group-chat-input,#pr-home-input,#pr-share-input").forEach(el => observer!.observe(el));
}
