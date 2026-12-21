// Embedded in ensureBadge. Store only the relative position in this site's profile.
(function installBadgeDrag(pill, btn, pop) {
  const key = 'diehao.badge.position.v1';
  const clamp = (n, max) => Math.max(0, Math.min(n, max));
  let x = 1, y = 0.66, drag = null, moved = false;
  try {
    const pos = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(pos) && pos.length === 2 && pos.every(Number.isFinite)) {
      x = clamp(pos[0], 1);
      y = clamp(pos[1], 1);
    }
  } catch (_) {}
  btn.title = '拖动调整位置，点击查看设备';
  btn.style.cssText += ';touch-action:none;user-select:none;-webkit-user-select:none;cursor:grab;display:block;white-space:nowrap;';
  pop.style.cssText += ';position:fixed;box-sizing:border-box;margin:0;max-width:calc(100vw - 12px);overflow:auto;';
  pill.style.right = 'auto';
  function layout(point) {
    const w = document.documentElement.clientWidth, h = document.documentElement.clientHeight;
    const dx = Math.max(0, w - btn.offsetWidth - 12);
    const dy = Math.max(0, h - btn.offsetHeight - 12);
    if (point) {
      if (dx) x = clamp((point.clientX - drag.x - 6) / dx, 1);
      if (dy) y = clamp((point.clientY - drag.y - 6) / dy, 1);
    }
    const left = 6 + dx * x, top = 6 + dy * y;
    pill.style.left = left + 'px';
    pill.style.top = top + 'px';
    const open = pop.style.display !== 'none';
    btn.setAttribute('aria-expanded', String(open));
    if (!open) return;
    const below = h - top - btn.offsetHeight - 12;
    const above = top - 12;
    pop.style.maxHeight = Math.max(0, below, above) + 'px';
    pop.style.left = clamp(left, w - pop.offsetWidth - 6) + 'px';
    pop.style.top = (below >= above ? top + btn.offsetHeight + 6 : top - pop.offsetHeight - 6) + 'px';
  }
  btn.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary || drag) return;
    const r = btn.getBoundingClientRect();
    btn.setPointerCapture(e.pointerId);
    drag = {id: e.pointerId, x: e.clientX - r.left, y: e.clientY - r.top, startX: e.clientX, startY: e.clientY};
    moved = false;
  };
  btn.onpointermove = e => {
    if (!drag || drag.id !== e.pointerId) return;
    if (!moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 4) return;
    moved = true;
    btn.style.cursor = 'grabbing';
    pop.style.display = 'none';
    layout(e);
  };
  btn.onpointerup = btn.onpointercancel = btn.onlostpointercapture = e => {
    if (!drag || drag.id !== e.pointerId) return;
    drag = null;
    btn.style.cursor = 'grab';
    if (moved) {
      try { localStorage.setItem(key, JSON.stringify([x,y])); } catch (_) {}
    }
  };
  btn.onclick = e => {
    if (moved && e.detail) { e.preventDefault(); moved = false; return; }
    pop.style.display = pop.style.display === 'none' ? 'block' : 'none';
    layout();
  };
  const resize = () => layout();
  window.addEventListener('resize', resize);
  pill.disposeBadge = () => window.removeEventListener('resize', resize);
  layout();
})(pill, btn, pop);
