// Fullscreen frozen-screen overlay for one monitor: region selection, magnifier, annotations, toolbar.

import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import { api, type CaptureNow, type MonitorMeta } from '../ipc';
import { drawShape, hitShape, LINE_HEIGHT, type Shape, type TextShape, type Tool } from './shapes';
import { ICONS } from './icons';
import './overlay.css';

interface Sel {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Phase = 'idle' | 'dragging' | 'selected' | 'drawing' | 'moving' | 'resizing' | 'text';
type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'move' | null;

const COLORS = ['#ff3b30', '#ff9500', '#ffd60a', '#32d74b', '#0a84ff', '#bf5af2', '#ffffff', '#1d1d1f'];
const COLOR_NAMES = ['红', '橙', '黄', '绿', '蓝', '紫', '白', '黑'];
const STROKE_SIZES = [3, 5, 8]; // css px
const FONT_SIZES = [13, 17, 23]; // css px
const BLOCK_SIZES = [8, 14, 22]; // css px

const TOOLS: { tool: Tool; title: string }[] = [
  { tool: 'rect', title: '矩形' },
  { tool: 'ellipse', title: '椭圆' },
  { tool: 'arrow', title: '箭头' },
  { tool: 'pen', title: '画笔' },
  { tool: 'marker', title: '记号笔' },
  { tool: 'mosaic', title: '马赛克' },
  { tool: 'blur', title: '模糊' },
  { tool: 'text', title: '文字（点击输入，Ctrl+Enter 完成）' },
  { tool: 'number', title: '序号' },
  { tool: 'eraser', title: '橡皮擦（点击/划过删除标注）' },
];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export async function initOverlay(m: number): Promise<void> {
  document.body.classList.add('overlay-mode');

  // ---------- DOM ----------
  const app = document.getElementById('app')!;
  app.innerHTML = `
    <div id="stage">
      <canvas id="c-base"></canvas>
      <canvas id="c-annot"></canvas>
      <canvas id="c-ui"></canvas>
      <textarea id="text-input" spellcheck="false" autocomplete="off"></textarea>
      <div id="toolbar" class="hidden"></div>
    </div>`;
  const stage = document.getElementById('stage') as HTMLDivElement;
  const baseCv = document.getElementById('c-base') as HTMLCanvasElement;
  const annotCv = document.getElementById('c-annot') as HTMLCanvasElement;
  const uiCv = document.getElementById('c-ui') as HTMLCanvasElement;
  const textEl = document.getElementById('text-input') as HTMLTextAreaElement;
  const toolbar = document.getElementById('toolbar') as HTMLDivElement;
  const baseCtx = baseCv.getContext('2d', { willReadFrequently: true })!;
  const annotCtx = annotCv.getContext('2d')!;
  const uiCtx = uiCv.getContext('2d')!;

  // ---------- capture data: filled by prepare() for every capture (this window stays warm and hidden
  // between captures, so nothing may assume a bitmap exists before the first prepare) ----------
  let meta: MonitorMeta = { x: 0, y: 0, w: 1, h: 1, scale: 1 };
  // Drawing helpers (mosaic / blur / magnifier / export) read the frozen picture straight from the base canvas.
  const bmp: CanvasImageSource = baseCv;
  let W = 1;
  let H = 1;
  let dpr = 1;
  let currentGen = 0;

  // ---------- state ----------
  let phase: Phase = 'idle';
  let sel: Sel | null = null;
  let selBefore: Sel | null = null;
  const shapes: Shape[] = [];
  const undoStack: { shapes: Shape[]; counter: number }[] = [];
  const redoStack: { shapes: Shape[]; counter: number }[] = [];
  let counter = 0;
  let tool: Tool = 'rect';
  let color = COLORS[0];
  let widthLevel = 1;
  let fontLevel = 1;
  let blockLevel = 1;
  let hoverRect: Sel | null = null;
  let pendingClickSel: Sel | null = null;
  let hoverPending = false;
  let hoverSeq = 0;
  let cursor = { x: 0, y: 0 };
  let cursorInside = false;
  // True once a real pointermove arrived in the current capture session (filters out the synthetic
  // pointerleave Chromium dispatches when a hidden window is shown for the first time).
  let movedSincePrepare = false;
  let dragStart = { x: 0, y: 0 };
  let dragMoved = false;
  let activeHandle: Handle = null;
  let drawing: Shape | null = null;
  let moveBase = { x: 0, y: 0, sel: { x: 0, y: 0, w: 0, h: 0 } as Sel };
  let erasing = false;
  let eraseSnapTaken = false;
  let textEdit: { x: number; y: number; fontSize: number; color: string } | null = null;
  let lastDown = { t: 0, x: 0, y: 0, shape: null as Shape | null };
  let busy = false;
  let annotDirty = true;
  let rafPending = false;
  let toastEl: HTMLDivElement | null = null;
  let toastTimer = 0;

  // ---------- helpers ----------
  const inside = (s: Sel, x: number, y: number): boolean => x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h;

  function localPoint(e: PointerEvent): { x: number; y: number } {
    const r = stage.getBoundingClientRect();
    return {
      x: clamp((e.clientX - r.left) * dpr, 0, W - 1),
      y: clamp((e.clientY - r.top) * dpr, 0, H - 1),
    };
  }

  function pixelAt(x: number, y: number): { r: number; g: number; b: number } {
    const xi = clamp(Math.round(x), 0, W - 1);
    const yi = clamp(Math.round(y), 0, H - 1);
    // Lazy 1x1 read from the software base canvas: much cheaper than copying the whole frame.
    const d = baseCtx.getImageData(xi, yi, 1, 1).data;
    return { r: d[0], g: d[1], b: d[2] };
  }

  function showToast(msg: string): void {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'toast';
      stage.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl?.classList.add('hidden'), 1800);
  }

  function snapshot(): void {
    undoStack.push({ shapes: [...shapes], counter });
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
  }

  function restore(snap: { shapes: Shape[]; counter: number }): void {
    shapes.length = 0;
    shapes.push(...snap.shapes);
    counter = snap.counter;
    annotDirty = true;
    redraw();
  }

  function undo(): void {
    if (textEdit) commitText();
    const prev = undoStack.pop();
    if (!prev) return;
    redoStack.push({ shapes: [...shapes], counter });
    restore(prev);
  }

  function redo(): void {
    const next = redoStack.pop();
    if (!next) return;
    undoStack.push({ shapes: [...shapes], counter });
    restore(next);
  }

  function redraw(): void {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      renderNow();
    });
  }

  function renderNow(): void {
    if (annotDirty) {
      annotDirty = false;
      annotCtx.clearRect(0, 0, W, H);
      for (const s of shapes) drawShape(annotCtx, s, bmp);
      if (drawing) drawShape(annotCtx, drawing, bmp);
    }
    drawUI();
  }

  // ---------- UI layer ----------
  function drawUI(): void {
    uiCtx.clearRect(0, 0, W, H);
    if (phase === 'idle' || !sel) {
      if (hoverRect) {
        uiCtx.save();
        uiCtx.fillStyle = 'rgba(46,168,255,0.10)';
        uiCtx.fillRect(hoverRect.x, hoverRect.y, hoverRect.w, hoverRect.h);
        uiCtx.strokeStyle = 'rgba(70,175,255,0.95)';
        uiCtx.lineWidth = Math.max(1.5, 1.5 * dpr);
        uiCtx.strokeRect(hoverRect.x, hoverRect.y, hoverRect.w, hoverRect.h);
        uiCtx.restore();
      }
      if (phase === 'idle') drawMagnifier();
      return;
    }
    drawDim(sel);
    drawSelectionChrome(sel);
    drawSizeLabel(sel);
    if (phase === 'dragging') drawMagnifier();
  }

  function drawDim(s: Sel): void {
    uiCtx.save();
    uiCtx.beginPath();
    uiCtx.rect(0, 0, W, H);
    uiCtx.rect(s.x, s.y, s.w, s.h);
    uiCtx.fillStyle = 'rgba(0,0,0,0.46)';
    uiCtx.fill('evenodd');
    uiCtx.restore();
  }

  function handlePoints(s: Sel): { h: Handle; x: number; y: number }[] {
    const x2 = s.x + s.w;
    const y2 = s.y + s.h;
    const mx = s.x + s.w / 2;
    const my = s.y + s.h / 2;
    return [
      { h: 'nw', x: s.x, y: s.y },
      { h: 'n', x: mx, y: s.y },
      { h: 'ne', x: x2, y: s.y },
      { h: 'e', x: x2, y: my },
      { h: 'se', x: x2, y: y2 },
      { h: 's', x: mx, y: y2 },
      { h: 'sw', x: s.x, y: y2 },
      { h: 'w', x: s.x, y: my },
    ];
  }

  function drawSelectionChrome(s: Sel): void {
    uiCtx.save();
    uiCtx.strokeStyle = '#2ea8ff';
    uiCtx.lineWidth = Math.max(1, Math.round(1.5 * dpr));
    uiCtx.strokeRect(s.x, s.y, s.w, s.h);
    if (phase === 'selected' || phase === 'text' || phase === 'resizing') {
      const hs = Math.round(7 * dpr);
      for (const hp of handlePoints(s)) {
        uiCtx.fillStyle = '#ffffff';
        uiCtx.strokeStyle = '#1d8fe0';
        uiCtx.lineWidth = Math.max(1, dpr);
        uiCtx.fillRect(hp.x - hs / 2, hp.y - hs / 2, hs, hs);
        uiCtx.strokeRect(hp.x - hs / 2 + 0.5, hp.y - hs / 2 + 0.5, hs - 1, hs - 1);
      }
    }
    uiCtx.restore();
  }

  function drawSizeLabel(s: Sel): void {
    if (s.w < 2 && s.h < 2) return;
    const label = `${Math.round(s.w)} × ${Math.round(s.h)}`;
    const fs = Math.round(13 * dpr);
    uiCtx.save();
    uiCtx.font = `600 ${fs}px ui-monospace, "Cascadia Mono", Consolas, monospace`;
    const tw = uiCtx.measureText(label).width;
    const padX = Math.round(8 * dpr);
    const bh = Math.round(fs * 1.6);
    const bw = Math.round(tw + padX * 2);
    let lx = s.x;
    let ly = s.y - bh - Math.round(6 * dpr);
    if (ly < 4) ly = s.y + Math.round(6 * dpr);
    lx = clamp(lx, 4, Math.max(4, W - bw - 4));
    ly = clamp(ly, 4, Math.max(4, H - bh - 4));
    uiCtx.fillStyle = 'rgba(22,24,28,0.88)';
    roundRect(uiCtx, lx, ly, bw, bh, Math.round(5 * dpr));
    uiCtx.fill();
    uiCtx.fillStyle = '#f4f5f7';
    uiCtx.textBaseline = 'middle';
    uiCtx.textAlign = 'left';
    uiCtx.fillText(label, lx + padX, ly + bh / 2 + Math.round(dpr));
    uiCtx.restore();
  }

  function drawMagnifier(): void {
    if (!cursorInside) return;
    const half = 8;
    const cells = half * 2 + 1;
    const cell = Math.round(9 * dpr);
    const size = cells * cell;
    const infoH = Math.round(44 * dpr);
    const off = Math.round(18 * dpr);
    const cx = Math.round(cursor.x);
    const cy = Math.round(cursor.y);
    let mx = cx + off;
    let my = cy + off;
    if (mx + size > W - 4) mx = cx - off - size;
    if (my + size + infoH > H - 4) my = cy - off - size - infoH;
    mx = clamp(mx, 4, Math.max(4, W - size - 4));
    my = clamp(my, 4, Math.max(4, H - size - infoH - 4));

    const px = pixelAt(cx, cy);
    const hex = '#' + [px.r, px.g, px.b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();

    uiCtx.save();
    // panel
    const pad = Math.round(2 * dpr);
    uiCtx.fillStyle = 'rgba(20,21,24,0.94)';
    roundRect(uiCtx, mx - pad, my - pad, size + pad * 2, size + infoH + pad * 2, Math.round(6 * dpr));
    uiCtx.fill();
    // zoomed pixels
    uiCtx.imageSmoothingEnabled = false;
    uiCtx.drawImage(bmp, cx - half, cy - half, cells, cells, mx, my, size, size);
    uiCtx.imageSmoothingEnabled = true;
    // grid hairlines
    uiCtx.strokeStyle = 'rgba(255,255,255,0.08)';
    uiCtx.lineWidth = 1;
    uiCtx.beginPath();
    for (let i = 1; i < cells; i++) {
      const gx = Math.round(mx + i * cell) + 0.5;
      const gy = Math.round(my + i * cell) + 0.5;
      uiCtx.moveTo(gx, my);
      uiCtx.lineTo(gx, my + size);
      uiCtx.moveTo(mx, gy);
      uiCtx.lineTo(mx + size, gy);
    }
    uiCtx.stroke();
    // highlight centre pixel
    const hx = mx + half * cell;
    const hy = my + half * cell;
    uiCtx.strokeStyle = '#ff453a';
    uiCtx.lineWidth = Math.max(1.5, 1.5 * dpr);
    uiCtx.strokeRect(hx + 0.5, hy + 0.5, cell - 1, cell - 1);

    // info strip
    const infoY = my + size;
    const sw = Math.round(18 * dpr);
    const sp = Math.round(8 * dpr);
    uiCtx.fillStyle = `rgb(${px.r},${px.g},${px.b})`;
    roundRect(uiCtx, mx + sp, infoY + sp, sw, sw, Math.round(3 * dpr));
    uiCtx.fill();
    uiCtx.strokeStyle = 'rgba(255,255,255,0.45)';
    uiCtx.lineWidth = Math.max(1, dpr);
    uiCtx.stroke();
    uiCtx.textAlign = 'left';
    uiCtx.textBaseline = 'middle';
    uiCtx.fillStyle = '#f2f3f5';
    uiCtx.font = `600 ${Math.round(12 * dpr)}px ui-monospace, "Cascadia Mono", Consolas, monospace`;
    uiCtx.fillText(hex, mx + sp + sw + Math.round(7 * dpr), infoY + sp + Math.round(6 * dpr));
    uiCtx.fillStyle = 'rgba(255,255,255,0.62)';
    uiCtx.font = `${Math.round(10.5 * dpr)}px ui-monospace, "Cascadia Mono", Consolas, monospace`;
    uiCtx.fillText(`${meta.x + cx}, ${meta.y + cy}`, mx + sp + sw + Math.round(7 * dpr), infoY + sp + Math.round(19 * dpr));
    uiCtx.restore();
  }

  // ---------- toolbar ----------
  function buildToolbar(): void {
    const toolBtns = TOOLS.map(
      (t) => `<button data-tool="${t.tool}" title="${t.title}">${ICONS[t.tool]}</button>`,
    ).join('');
    const swatches = COLORS.map(
      (c, i) =>
        `<button class="swatch" data-color="${c}" title="${COLOR_NAMES[i]}" style="background:${c}"></button>`,
    ).join('');
    const widths = STROKE_SIZES.map((_, i) => `<button data-width="${i}" title="线条粗细">${['细', '中', '粗'][i]}</button>`).join('');
    const fonts = FONT_SIZES.map((_, i) => `<button data-font="${i}" title="字号">${['小', '中', '大'][i]}</button>`).join('');
    const blocks = BLOCK_SIZES.map((_, i) => `<button data-block="${i}" title="颗粒大小">${['小', '中', '大'][i]}</button>`).join('');
    toolbar.innerHTML = `
      <div class="tb-row tb-main">
        ${toolBtns}
        <span class="tb-sep"></span>
        <button data-act="undo" title="撤销 (Ctrl+Z)">${ICONS.undo}</button>
        <button data-act="redo" title="重做 (Ctrl+Y)">${ICONS.redo}</button>
        <span class="tb-sep"></span>
        <button data-act="pin" title="贴图到屏幕 (F3)">${ICONS.pin}</button>
        <button data-act="save" title="保存为图片 (Ctrl+S)">${ICONS.save}</button>
        <button data-act="close" title="取消 (Esc)">${ICONS.close}</button>
        <button data-act="copy" class="primary" title="复制到剪贴板 (Enter)">${ICONS.copy}</button>
      </div>
      <div class="tb-row tb-opts" id="opt-colors">${swatches}</div>
      <div class="tb-row tb-opts" id="opt-width">${widths}</div>
      <div class="tb-row tb-opts" id="opt-font">${fonts}</div>
      <div class="tb-row tb-opts" id="opt-block">${blocks}</div>`;

    toolbar.addEventListener('mousedown', (e) => e.preventDefault());
    toolbar.addEventListener('pointerdown', (e) => e.stopPropagation());
    toolbar.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button');
      if (!btn) return;
      const ds = btn.dataset;
      if (ds.tool) setTool(ds.tool as Tool);
      else if (ds.color) {
        color = ds.color;
        syncToolbarState();
      } else if (ds.width !== undefined) {
        widthLevel = Number(ds.width);
        syncToolbarState();
      } else if (ds.font !== undefined) {
        fontLevel = Number(ds.font);
        syncToolbarState();
      } else if (ds.block !== undefined) {
        blockLevel = Number(ds.block);
        syncToolbarState();
      } else if (ds.act) {
        switch (ds.act) {
          case 'undo':
            undo();
            break;
          case 'redo':
            redo();
            break;
          case 'pin':
            void doPin();
            break;
          case 'save':
            void doSave();
            break;
          case 'close':
            void api.cancelCapture();
            break;
          case 'copy':
            void doCopy();
            break;
        }
      }
    });
    syncToolbarState();
  }

  function syncToolbarState(): void {
    toolbar.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
    toolbar.querySelectorAll<HTMLButtonElement>('.swatch').forEach((b) => b.classList.toggle('active', b.dataset.color === color));
    toolbar.querySelectorAll<HTMLButtonElement>('[data-width]').forEach((b) => b.classList.toggle('active', Number(b.dataset.width) === widthLevel));
    toolbar.querySelectorAll<HTMLButtonElement>('[data-font]').forEach((b) => b.classList.toggle('active', Number(b.dataset.font) === fontLevel));
    toolbar.querySelectorAll<HTMLButtonElement>('[data-block]').forEach((b) => b.classList.toggle('active', Number(b.dataset.block) === blockLevel));

    const show = (id: string, on: boolean) => document.getElementById(id)?.classList.toggle('hidden', !on);
    const colorTools: Tool[] = ['rect', 'ellipse', 'arrow', 'pen', 'marker', 'text', 'number'];
    const widthTools: Tool[] = ['rect', 'ellipse', 'arrow', 'pen', 'marker'];
    show('opt-colors', colorTools.includes(tool));
    show('opt-width', widthTools.includes(tool));
    show('opt-font', tool === 'text');
    show('opt-block', tool === 'mosaic' || tool === 'blur');
    const anyOpts = colorTools.includes(tool) || tool === 'mosaic' || tool === 'blur';
    toolbar.classList.toggle('no-opts', !anyOpts);
  }

  function setTool(t: Tool): void {
    if (textEdit) commitText();
    tool = t;
    syncToolbarState();
    redraw();
  }

  function syncToolbar(): void {
    if (!sel || phase === 'idle' || phase === 'dragging') {
      toolbar.classList.add('hidden');
      return;
    }
    toolbar.classList.remove('hidden');
    const r = stage.getBoundingClientRect();
    const winCssW = r.width;
    const winCssH = r.height;
    const tbW = toolbar.offsetWidth;
    const tbH = toolbar.offsetHeight;
    const sX = sel.x / dpr;
    const sY = sel.y / dpr;
    const sW = sel.w / dpr;
    const sH = sel.h / dpr;
    const gap = 10;
    let x = clamp(sX + sW - tbW, 8, Math.max(8, winCssW - tbW - 8));
    let y = sY + sH + gap;
    if (y + tbH > winCssH - 8) y = sY - gap - tbH;
    if (y < 8) y = clamp(sY + sH - tbH - gap, 8, Math.max(8, winCssH - tbH - 8));
    toolbar.style.left = `${Math.round(x)}px`;
    toolbar.style.top = `${Math.round(y)}px`;
  }

  // ---------- selection helpers ----------
  function setSel(s: Sel | null): void {
    sel = s;
    syncToolbar();
    redraw();
  }

  function hitHandle(p: { x: number; y: number }): Handle {
    if (!sel) return null;
    const tol = 8 * dpr;
    for (const hp of handlePoints(sel)) {
      if (Math.abs(p.x - hp.x) <= tol && Math.abs(p.y - hp.y) <= tol) return hp.h;
    }
    const border = Math.min(5 * dpr, sel.w / 4, sel.h / 4);
    const inOuter = p.x >= sel.x - 2 && p.x <= sel.x + sel.w + 2 && p.y >= sel.y - 2 && p.y <= sel.y + sel.h + 2;
    const inInner = p.x > sel.x + border && p.x < sel.x + sel.w - border && p.y > sel.y + border && p.y < sel.y + sel.h - border;
    if (inOuter && !inInner) return 'move';
    return null;
  }

  function cursorForHandle(h: Handle): string {
    switch (h) {
      case 'nw':
      case 'se':
        return 'nwse-resize';
      case 'ne':
      case 'sw':
        return 'nesw-resize';
      case 'n':
      case 's':
        return 'ns-resize';
      case 'e':
      case 'w':
        return 'ew-resize';
      default:
        return 'move';
    }
  }

  function updateCursor(): void {
    let c = 'crosshair';
    if (!sel) {
      c = 'crosshair';
    } else if (phase === 'moving') {
      c = 'move';
    } else if (phase === 'resizing') {
      c = cursorForHandle(activeHandle);
    } else if (phase === 'selected') {
      const h = hitHandle(cursor);
      if (h) c = cursorForHandle(h);
      else c = 'crosshair';
    } else if (phase === 'text') {
      c = 'crosshair';
    }
    stage.style.cursor = c;
  }

  // ---------- hover window detection ----------
  function requestHover(): void {
    if (phase !== 'idle' || hoverPending || !cursorInside) return;
    hoverPending = true;
    const seq = ++hoverSeq;
    const gx = meta.x + Math.round(cursor.x);
    const gy = meta.y + Math.round(cursor.y);
    api
      .detectWindowAt(gx, gy)
      .then((r) => {
        hoverPending = false;
        if (seq !== hoverSeq || phase !== 'idle') return;
        let hr: Sel | null = null;
        if (r) {
          const x1 = clamp(r.x - meta.x, 0, W);
          const y1 = clamp(r.y - meta.y, 0, H);
          const x2 = clamp(r.x - meta.x + r.w, 0, W);
          const y2 = clamp(r.y - meta.y + r.h, 0, H);
          if (x2 - x1 >= 2 && y2 - y1 >= 2) hr = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
        }
        const same = (!hr && !hoverRect) || (hr && hoverRect && hr.x === hoverRect.x && hr.y === hoverRect.y && hr.w === hoverRect.w && hr.h === hoverRect.h);
        if (!same) {
          hoverRect = hr;
          redraw();
        }
      })
      .catch(() => {
        hoverPending = false;
      });
  }

  // ---------- text editing ----------
  function startText(p: { x: number; y: number }): void {
    if (textEdit) commitText();
    const fontSize = Math.round(FONT_SIZES[fontLevel] * dpr);
    textEdit = { x: p.x, y: p.y, fontSize, color };
    phase = 'text';
    textEl.value = '';
    textEl.style.display = 'block';
    textEl.style.left = `${p.x / dpr}px`;
    textEl.style.top = `${p.y / dpr}px`;
    textEl.style.fontSize = `${fontSize / dpr}px`;
    textEl.style.lineHeight = String(LINE_HEIGHT);
    textEl.style.color = color;
    textEl.style.caretColor = color;
    textEl.style.width = `${Math.round(14 * FONT_SIZES[fontLevel])}px`;
    textEl.style.height = `${Math.round(fontSize * LINE_HEIGHT)}px`;
    textEl.focus();
    redraw();
  }

  function autosizeText(): void {
    textEl.style.height = 'auto';
    textEl.style.height = `${textEl.scrollHeight}px`;
  }

  function commitText(): void {
    if (!textEdit) return;
    const value = textEl.value;
    const t = textEdit;
    textEdit = null;
    textEl.style.display = 'none';
    textEl.value = '';
    if (value.trim().length > 0) {
      snapshot();
      const shape: TextShape = { kind: 'text', x: t.x, y: t.y, text: value, color: t.color, fontSize: t.fontSize };
      shapes.push(shape);
      annotDirty = true;
    }
    if (phase === 'text') phase = 'selected';
    redraw();
  }

  textEl.addEventListener('input', autosizeText);
  textEl.addEventListener('blur', () => commitText());
  textEl.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      commitText();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      commitText();
    }
  });
  textEl.addEventListener('pointerdown', (e) => e.stopPropagation());

  // ---------- annotation drawing ----------
  function strokeWidth(): number {
    return Math.max(1, Math.round(STROKE_SIZES[widthLevel] * dpr));
  }

  function newShapeAt(p: { x: number; y: number }, t: Tool): Shape | null {
    switch (t) {
      case 'rect':
      case 'ellipse':
        return { kind: t, x: p.x, y: p.y, w: 0, h: 0, color, width: strokeWidth() };
      case 'arrow':
        return { kind: 'arrow', x1: p.x, y1: p.y, x2: p.x, y2: p.y, color, width: strokeWidth() };
      case 'pen':
      case 'marker':
        return { kind: t, points: [p.x, p.y], color, width: strokeWidth() };
      case 'mosaic':
      case 'blur':
        return { kind: t, x: p.x, y: p.y, w: 0, h: 0, block: Math.max(3, Math.round(BLOCK_SIZES[blockLevel] * dpr)) };
      default:
        return null;
    }
  }

  function updateDrawing(p: { x: number; y: number }): void {
    if (!drawing) return;
    switch (drawing.kind) {
      case 'rect':
      case 'ellipse':
      case 'mosaic':
      case 'blur':
        drawing.w = p.x - dragStart.x;
        drawing.h = p.y - dragStart.y;
        break;
      case 'arrow':
        drawing.x2 = p.x;
        drawing.y2 = p.y;
        break;
      case 'pen':
      case 'marker': {
        const pts = drawing.points;
        const lx = pts[pts.length - 2];
        const ly = pts[pts.length - 1];
        if (Math.hypot(p.x - lx, p.y - ly) >= 1.5 * dpr) pts.push(p.x, p.y);
        break;
      }
    }
    annotDirty = true;
  }

  function finalizeDrawing(): Shape | null {
    if (!drawing) return null;
    const d = drawing;
    drawing = null;
    annotDirty = true;
    switch (d.kind) {
      case 'rect':
      case 'ellipse':
      case 'mosaic':
      case 'blur': {
        const min = (d.kind === 'mosaic' || d.kind === 'blur' ? 6 : 4) * dpr;
        if (Math.abs(d.w) < min || Math.abs(d.h) < min) return null;
        if (d.w < 0) {
          d.x += d.w;
          d.w = -d.w;
        }
        if (d.h < 0) {
          d.y += d.h;
          d.h = -d.h;
        }
        return d;
      }
      case 'arrow': {
        if (Math.hypot(d.x2 - d.x1, d.y2 - d.y1) < 8 * dpr) return null;
        return d;
      }
      case 'pen':
      case 'marker':
        return d;
      default:
        return null;
    }
  }

  function eraseAt(p: { x: number; y: number }): void {
    for (let i = shapes.length - 1; i >= 0; i--) {
      if (hitShape(shapes[i], p.x, p.y, 6 * dpr)) {
        if (!eraseSnapTaken) {
          snapshot();
          eraseSnapTaken = true;
        }
        shapes.splice(i, 1);
        annotDirty = true;
        redraw();
        return;
      }
    }
  }

  // ---------- pointer handling ----------
  function startNewSelection(p: { x: number; y: number }): void {
    phase = 'dragging';
    dragStart = p;
    dragMoved = false;
    shapes.length = 0;
    undoStack.length = 0;
    redoStack.length = 0;
    counter = 0;
    annotDirty = true;
    hoverSeq++;
    hoverRect = null;
    sel = null;
    drawing = null;
    syncToolbar();
    updateCursor();
  }

  uiCv.addEventListener('pointerdown', (e) => {
    if (e.button === 2) {
      // Right click = step back (undo / clear selection / cancel). Handled on pointerdown because
      // WebView2 does not dispatch `contextmenu` for the activation click on an inactive window.
      e.preventDefault();
      handleRightClick();
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    void getCurrentWindow().setFocus().catch(() => {});
    uiCv.setPointerCapture(e.pointerId);
    const p = localPoint(e);
    cursor = p;
    cursorInside = true;
    const now = performance.now();

    if (textEdit) commitText();

    // Manual double-click detection (non-text tools): finish & copy.
    if (
      sel &&
      (phase === 'selected' || phase === 'drawing') &&
      tool !== 'text' &&
      now - lastDown.t < 380 &&
      Math.hypot(p.x - lastDown.x, p.y - lastDown.y) < 6 * dpr &&
      inside(sel, p.x, p.y)
    ) {
      if (lastDown.shape) {
        const idx = shapes.lastIndexOf(lastDown.shape);
        if (idx >= 0) shapes.splice(idx, 1);
      }
      lastDown = { t: 0, x: 0, y: 0, shape: null };
      drawing = null;
      void doCopy();
      return;
    }
    lastDown = { t: now, x: p.x, y: p.y, shape: null };

    if (phase === 'selected' && sel) {
      const h = hitHandle(p);
      if (h === 'move') {
        phase = 'moving';
        selBefore = { ...sel };
        moveBase = { x: p.x, y: p.y, sel: { ...sel } };
        updateCursor();
        return;
      }
      if (h) {
        phase = 'resizing';
        activeHandle = h;
        selBefore = { ...sel };
        updateCursor();
        return;
      }
      if (inside(sel, p.x, p.y)) {
        if (tool === 'number') {
          snapshot();
          counter += 1;
          shapes.push({ kind: 'number', cx: p.x, cy: p.y, n: counter, color, radius: Math.max(10, Math.round(14 * dpr)) });
          annotDirty = true;
          redraw();
          return;
        }
        if (tool === 'text') {
          startText(p);
          return;
        }
        if (tool === 'eraser') {
          erasing = true;
          eraseSnapTaken = false;
          eraseAt(p);
          return;
        }
        phase = 'drawing';
        dragStart = p;
        drawing = newShapeAt(p, tool);
        annotDirty = true;
        redraw();
        return;
      }
      // clicked outside the selection → start over
      startNewSelection(p);
      redraw();
      return;
    }

    if (phase === 'idle') {
      // Remember the window detected under the cursor: a plain click selects it.
      pendingClickSel = hoverRect ? { ...hoverRect } : null;
      hoverSeq++;
      startNewSelection(p);
      redraw();
    }
  });

  uiCv.addEventListener('pointermove', (e) => {
    const p = localPoint(e);
    cursor = p;
    cursorInside = true;
    movedSincePrepare = true;
    switch (phase) {
      case 'idle':
        updateCursor();
        requestHover();
        redraw();
        break;
      case 'dragging': {
        if (Math.hypot(p.x - dragStart.x, p.y - dragStart.y) > 4 * dpr) {
          dragMoved = true;
          pendingClickSel = null;
        }
        const x1 = Math.min(dragStart.x, p.x);
        const y1 = Math.min(dragStart.y, p.y);
        sel = { x: x1, y: y1, w: Math.abs(p.x - dragStart.x), h: Math.abs(p.y - dragStart.y) };
        redraw();
        break;
      }
      case 'drawing':
        updateDrawing(p);
        redraw();
        break;
      case 'moving': {
        const s = moveBase.sel;
        const nx = clamp(s.x + (p.x - moveBase.x), 0, W - s.w);
        const ny = clamp(s.y + (p.y - moveBase.y), 0, H - s.h);
        setSel({ x: nx, y: ny, w: s.w, h: s.h });
        break;
      }
      case 'resizing':
        if (selBefore) setSel(applyResize(activeHandle, p, selBefore));
        break;
      case 'selected':
        updateCursor();
        break;
      case 'text':
        break;
    }
  });

  function applyResize(h: Handle, p: { x: number; y: number }, orig: Sel): Sel {
    let x1 = orig.x;
    let y1 = orig.y;
    let x2 = orig.x + orig.w;
    let y2 = orig.y + orig.h;
    if (h && h.includes('w')) x1 = p.x;
    if (h && h.includes('e')) x2 = p.x;
    if (h && h.includes('n')) y1 = p.y;
    if (h && h.includes('s')) y2 = p.y;
    x1 = clamp(x1, 0, W);
    x2 = clamp(x2, 0, W);
    y1 = clamp(y1, 0, H);
    y2 = clamp(y2, 0, H);
    const nx = Math.min(x1, x2);
    const ny = Math.min(y1, y2);
    const min = 2;
    return { x: nx, y: ny, w: Math.max(min, Math.abs(x2 - x1)), h: Math.max(min, Math.abs(y2 - y1)) };
  }

  function endPointer(e: PointerEvent): void {
    if (e.button !== 0) return;
    try {
      uiCv.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const p = localPoint(e);
    cursor = p;
    switch (phase) {
      case 'dragging': {
        if (!dragMoved && pendingClickSel) {
          // plain click on a detected window → select that window
          sel = { ...pendingClickSel };
        }
        pendingClickSel = null;
        if (sel && sel.w >= 2 && sel.h >= 2) {
          phase = 'selected';
          selBefore = { ...sel };
          sel = { x: Math.round(sel.x), y: Math.round(sel.y), w: Math.round(sel.w), h: Math.round(sel.h) };
          if (sel.w < 2 || sel.h < 2) {
            sel = null;
            phase = 'idle';
          }
        } else {
          sel = null;
          phase = 'idle';
        }
        hoverSeq++;
        syncToolbar();
        updateCursor();
        redraw();
        break;
      }
      case 'drawing': {
        updateDrawing(p);
        const shape = finalizeDrawing();
        if (shape) {
          snapshot();
          shapes.push(shape);
          lastDown.shape = shape;
        }
        phase = 'selected';
        syncToolbar();
        updateCursor();
        redraw();
        break;
      }
      case 'moving':
      case 'resizing':
        phase = 'selected';
        selBefore = sel ? { ...sel } : null;
        syncToolbar();
        updateCursor();
        redraw();
        break;
      case 'selected':
      case 'idle':
        if (erasing) erasing = false;
        break;
      default:
        break;
    }
  }
  uiCv.addEventListener('pointerup', endPointer);
  uiCv.addEventListener('pointercancel', (e) => {
    if (phase === 'drawing') {
      drawing = null;
      annotDirty = true;
    }
    endPointer(e);
  });
  uiCv.addEventListener('pointerleave', () => {
    // Before the first real move, a leave is the synthetic event from the reveal: keep the
    // magnifier at the capture-time cursor position instead of dropping it.
    if (phase === 'idle' && movedSincePrepare) {
      cursorInside = false;
      hoverSeq++;
      hoverRect = null;
      redraw();
    }
  });
  // Extra move handling while erasing (pointermove handler above only handles explicit phases)
  uiCv.addEventListener('pointermove', (e) => {
    if (erasing && phase === 'selected') eraseAt(localPoint(e));
  });

  stage.addEventListener('contextmenu', (e) => {
    e.preventDefault();
  });

  function handleRightClick(): void {
    if (phase === 'text') {
      commitText();
      return;
    }
    if (phase === 'drawing') {
      drawing = null;
      annotDirty = true;
      phase = 'selected';
      redraw();
      return;
    }
    if (shapes.length > 0) {
      undo();
      return;
    }
    if (sel) {
      sel = null;
      phase = 'idle';
      counter = 0;
      undoStack.length = 0;
      redoStack.length = 0;
      syncToolbar();
      updateCursor();
      redraw();
      requestHover();
      return;
    }
    void api.cancelCapture();
  }

  // ---------- keyboard ----------
  window.addEventListener('keydown', (e) => {
    if (e.target === textEl) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (phase === 'drawing') {
        drawing = null;
        annotDirty = true;
        phase = 'selected';
        redraw();
      } else {
        void api.cancelCapture();
      }
      return;
    }
    if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      void doCopy();
      return;
    }
    if (ctrl && (e.key === 'c' || e.key === 'C')) {
      e.preventDefault();
      void doCopy();
      return;
    }
    if (ctrl && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      void doSave();
      return;
    }
    if (ctrl && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (ctrl && (e.key === 'y' || e.key === 'Y')) {
      e.preventDefault();
      redo();
      return;
    }
    if (ctrl && (e.key === 'a' || e.key === 'A')) {
      e.preventDefault();
      if (!sel) {
        shapes.length = 0;
        undoStack.length = 0;
        redoStack.length = 0;
      }
      phase = 'selected';
      selBefore = { x: 0, y: 0, w: W, h: H };
      setSel({ x: 0, y: 0, w: W, h: H });
      updateCursor();
      return;
    }
    if (e.key.startsWith('Arrow') && sel && (phase === 'selected' || phase === 'moving' || phase === 'resizing')) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      let dx = 0;
      let dy = 0;
      if (e.key === 'ArrowLeft') dx = -step;
      if (e.key === 'ArrowRight') dx = step;
      if (e.key === 'ArrowUp') dy = -step;
      if (e.key === 'ArrowDown') dy = step;
      const nx = clamp(sel.x + dx, 0, W - sel.w);
      const ny = clamp(sel.y + dy, 0, H - sel.h);
      selBefore = { x: nx, y: ny, w: sel.w, h: sel.h };
      setSel({ ...selBefore });
    }
  });

  // ---------- output ----------
  async function compose(): Promise<ArrayBuffer> {
    if (!sel) throw new Error('no selection');
    const s = sel;
    const out = document.createElement('canvas');
    out.width = s.w;
    out.height = s.h;
    const ctx = out.getContext('2d')!;
    ctx.drawImage(bmp, s.x, s.y, s.w, s.h, 0, 0, s.w, s.h);
    ctx.save();
    // Translate monitor coordinates into output coordinates first, then clip to the selection
    // (in translated space the selection still starts at (s.x, s.y) and maps to (0, 0)..(s.w, s.h)).
    ctx.translate(-s.x, -s.y);
    ctx.beginPath();
    ctx.rect(s.x, s.y, s.w, s.h);
    ctx.clip();
    for (const sh of shapes) drawShape(ctx, sh, bmp);
    ctx.restore();
    const blob: Blob = await new Promise((resolve, reject) => {
      out.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png');
    });
    return await blob.arrayBuffer();
  }

  async function doCopy(): Promise<void> {
    if (!sel || busy) return;
    if (textEdit) commitText();
    busy = true;
    try {
      const buf = await compose();
      await api.copyImage(buf);
    } catch (err) {
      busy = false;
      console.error('[snaplite] copy failed', err);
      showToast(`复制失败：${String(err)}`);
    }
  }

  async function doSave(): Promise<void> {
    if (!sel || busy) return;
    if (textEdit) commitText();
    busy = true;
    try {
      const buf = await compose();
      await api.saveImageAs(buf);
    } catch (err) {
      console.error('[snaplite] save failed', err);
      showToast(`保存失败：${String(err)}`);
    } finally {
      busy = false;
    }
  }

  async function doPin(): Promise<void> {
    if (!sel || busy) return;
    if (textEdit) commitText();
    busy = true;
    try {
      const buf = await compose();
      await api.pinImage(buf);
    } catch (err) {
      busy = false;
      console.error('[snaplite] pin failed', err);
      showToast(`贴图失败：${String(err)}`);
    }
  }

  void listen('request-pin', () => {
    void doPin();
  });

  // ---------- capture lifecycle ----------
  // Rust keeps this window hidden and warm. For every capture it bumps a generation, stores the
  // frozen PNGs and emits `capture-now`; we fetch and paint, then call `overlay_ready`, and Rust
  // shows all overlays at once — so an empty dark window is never visible on screen.
  async function prepare(info: CaptureNow): Promise<void> {
    const gen = info.gen;
    if (gen <= currentGen) return;
    currentGen = gen;

    // Reset whatever the previous capture session left behind.
    if (textEdit) {
      textEdit = null;
      textEl.style.display = 'none';
      textEl.value = '';
    }
    phase = 'idle';
    sel = null;
    selBefore = null;
    shapes.length = 0;
    undoStack.length = 0;
    redoStack.length = 0;
    counter = 0;
    hoverSeq++;
    hoverPending = false;
    hoverRect = null;
    pendingClickSel = null;
    drawing = null;
    activeHandle = null;
    erasing = false;
    busy = false;
    cursorInside = false;
    movedSincePrepare = false;
    window.clearTimeout(toastTimer);
    if (toastEl) toastEl.classList.add('hidden');

    try {
      const [m2, png] = await Promise.all([api.getMonitor(m), api.getCapture(m)]);
      if (gen !== currentGen) return;
      const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }));
      if (gen !== currentGen) {
        bitmap.close();
        return;
      }
      meta = m2;
      W = meta.w;
      H = meta.h;
      for (const cv of [baseCv, annotCv, uiCv]) {
        cv.width = W;
        cv.height = H;
      }
      baseCtx.drawImage(bitmap, 0, 0);
      bitmap.close();
      // The magnifier sits at the cursor position from the moment the overlay appears.
      const lx = info.cx - meta.x;
      const ly = info.cy - meta.y;
      if (lx >= 0 && ly >= 0 && lx < meta.w && ly < meta.h) {
        cursor = { x: lx, y: ly };
        cursorInside = true;
      }
      const rw = stage.getBoundingClientRect().width;
      dpr = rw > 0 ? W / rw : window.devicePixelRatio || 1;
      annotDirty = true;
      syncToolbar();
      updateCursor();
      redraw();
      await api.overlayReady(m, gen);
      // requestAnimationFrame may have been deferred while the window was hidden; make sure the
      // first visible frame after the reveal includes the initial magnifier.
      window.setTimeout(() => {
        if (gen === currentGen) redraw();
      }, 80);
    } catch (err) {
      console.error('[snaplite] overlay prepare failed', err);
    }
  }

  // ---------- init ----------
  buildToolbar();
  updateCursor();
  void listen<CaptureNow>('capture-now', (ev) => {
    void prepare(ev.payload);
  });
  // Keep dpr in sync if the window is resized (e.g. DPI change).
  window.addEventListener('resize', () => {
    const r = stage.getBoundingClientRect();
    if (r.width > 0 && W > 1) {
      const nd = W / r.width;
      if (Math.abs(nd - dpr) > 0.001) {
        dpr = nd;
        annotDirty = true;
        syncToolbar();
        redraw();
      }
    }
  });
  // Covers the race where `capture-now` was emitted before this page finished loading.
  try {
    const pending = await api.overlayPending(m);
    if (pending) void prepare(pending);
  } catch (err) {
    console.error('[snaplite] overlay pending check failed', err);
  }
}
