// Pinned (always-on-top) image window: drag to move, wheel to zoom, Ctrl+wheel for opacity,
// right-click for a small menu, double-click / Ctrl+C to copy, Esc to close.

import { getCurrentWindow } from '@tauri-apps/api/window';
import { api } from '../ipc';
import './pin.css';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export async function initPin(id: string): Promise<void> {
  document.documentElement.classList.add('pin-html');
  document.body.classList.add('pin-mode');
  const win = getCurrentWindow();

  const [meta, data] = await Promise.all([api.getPinMeta(id), api.getPinData(id)]);
  const url = URL.createObjectURL(new Blob([data], { type: 'image/png' }));

  const img = new Image();
  img.className = 'pin-img';
  img.draggable = false;
  img.src = url;

  const menu = document.createElement('div');
  menu.className = 'pin-menu hidden';
  menu.innerHTML = `
    <button data-a="copy">复制图片</button>
    <button data-a="save">保存为…</button>
    <hr />
    <button data-a="close">关闭贴图</button>`;

  const badge = document.createElement('div');
  badge.className = 'pin-badge hidden';

  document.body.append(img, menu, badge);
  await img.decode();
  // The window was created hidden: show it only now that the image is decoded and laid out.
  await api.pinReady(id).catch(() => {});

  let zoom = meta.zoom;
  let opacity = 1;
  let badgeTimer = 0;

  const showBadge = (text: string, sticky = false): void => {
    badge.textContent = text;
    badge.classList.remove('hidden');
    window.clearTimeout(badgeTimer);
    if (!sticky) badgeTimer = window.setTimeout(() => badge.classList.add('hidden'), 900);
  };

  const hideMenu = (): void => menu.classList.add('hidden');
  const showMenu = (x: number, y: number): void => {
    menu.classList.remove('hidden');
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    menu.style.left = `${Math.round(clamp(x, 2, Math.max(2, vw - mw - 2)))}px`;
    menu.style.top = `${Math.round(clamp(y, 2, Math.max(2, vh - mh - 2)))}px`;
  };

  // Left button drags the window; double click copies.
  img.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (!menu.classList.contains('hidden')) {
      hideMenu();
      return;
    }
    e.preventDefault();
    if (e.detail >= 2) return;
    void win.startDragging().catch(() => {});
  });

  img.addEventListener('dblclick', (e) => {
    e.preventDefault();
    void api
      .copyPin(id)
      .then(() => showBadge('已复制到剪贴板'))
      .catch((err) => showBadge(`复制失败：${String(err)}`));
  });

  // WebView2 only delivers `contextmenu` on the *second* right-click on an inactive window, so the
  // menu is opened from pointerdown (button 2), which always fires.
  window.addEventListener('pointerdown', (e) => {
    if (e.button !== 2) return;
    e.preventDefault();
    showMenu(e.clientX, e.clientY);
  });
  window.addEventListener('contextmenu', (e) => e.preventDefault());

  window.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const t = e.target as HTMLElement;
    if (!t.closest('.pin-menu') && !menu.classList.contains('hidden')) hideMenu();
  });

  menu.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('button');
    if (!btn) return;
    const a = btn.dataset.a;
    hideMenu();
    if (a === 'copy') {
      void api
        .copyPin(id)
        .then(() => showBadge('已复制到剪贴板'))
        .catch((err) => showBadge(`复制失败：${String(err)}`));
    } else if (a === 'save') {
      void api.savePinAs(id).catch((err) => showBadge(`保存失败：${String(err)}`));
    } else if (a === 'close') {
      void win.close();
    }
  });

  window.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.altKey) {
        opacity = clamp(opacity - e.deltaY * 0.0012, 0.15, 1);
        img.style.opacity = String(opacity);
        showBadge(`不透明度 ${Math.round(opacity * 100)}%`);
        return;
      }
      const dir = e.deltaY < 0 ? 1 : -1;
      const nz = clamp(zoom * (dir > 0 ? 1.12 : 1 / 1.12), 0.1, 8);
      const w = Math.max(24, Math.round(meta.w * nz));
      const h = Math.max(24, Math.round(meta.h * nz));
      void api
        .setPinSize(id, w, h)
        .then((z) => {
          zoom = z;
          showBadge(`${Math.round(zoom * 100)}%`);
        })
        .catch(() => {});
    },
    { passive: false },
  );

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!menu.classList.contains('hidden')) hideMenu();
      else void win.close();
    } else if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'C')) {
      e.preventDefault();
      void api.copyPin(id).then(() => showBadge('已复制到剪贴板'));
    }
  });
}
