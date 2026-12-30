// Shape model + canvas rendering + hit testing for annotations.
// All coordinates are in physical pixels of the monitor-local frozen bitmap.

export type DrawTool = 'rect' | 'ellipse' | 'arrow' | 'pen' | 'marker' | 'mosaic' | 'blur';
export type Tool = DrawTool | 'text' | 'number' | 'eraser';

export interface RectShape {
  kind: 'rect' | 'ellipse';
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  width: number;
}
export interface ArrowShape {
  kind: 'arrow';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  width: number;
}
export interface StrokeShape {
  kind: 'pen' | 'marker';
  points: number[]; // flat [x0, y0, x1, y1, ...]
  color: string;
  width: number;
}
export interface PixelShape {
  kind: 'mosaic' | 'blur';
  x: number;
  y: number;
  w: number;
  h: number;
  block: number;
}
export interface TextShape {
  kind: 'text';
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}
export interface NumberShape {
  kind: 'number';
  cx: number;
  cy: number;
  n: number;
  color: string;
  radius: number;
}
export type Shape = RectShape | ArrowShape | StrokeShape | PixelShape | TextShape | NumberShape;

export const FONT_FAMILY = '"Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif';
export const LINE_HEIGHT = 1.25;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function normBox(x: number, y: number, w: number, h: number): Box {
  if (w < 0) {
    x += w;
    w = -w;
  }
  if (h < 0) {
    y += h;
    h = -h;
  }
  return { x, y, w, h };
}

// Shared scratch canvas for pixelation.
let tmpCanvas: HTMLCanvasElement | null = null;
let measureCtx: CanvasRenderingContext2D | null = null;

function textBounds(s: TextShape): Box {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')!;
  measureCtx.font = `${s.fontSize}px ${FONT_FAMILY}`;
  const lines = s.text.split('\n');
  let w = 0;
  for (const ln of lines) w = Math.max(w, measureCtx.measureText(ln).width);
  return {
    x: s.x,
    y: s.y,
    w: Math.max(w, s.fontSize * 0.5),
    h: lines.length * s.fontSize * LINE_HEIGHT,
  };
}

export function shapeBounds(s: Shape): Box {
  switch (s.kind) {
    case 'rect':
    case 'ellipse':
    case 'mosaic':
    case 'blur':
      return normBox(s.x, s.y, s.w, s.h);
    case 'arrow':
      return normBox(s.x1, s.y1, s.x2 - s.x1, s.y2 - s.y1);
    case 'pen':
    case 'marker': {
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (let i = 0; i + 1 < s.points.length; i += 2) {
        x1 = Math.min(x1, s.points[i]);
        x2 = Math.max(x2, s.points[i]);
        y1 = Math.min(y1, s.points[i + 1]);
        y2 = Math.max(y2, s.points[i + 1]);
      }
      if (x1 === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
      const pad = s.width * (s.kind === 'marker' ? 1.8 : 0.6);
      return { x: x1 - pad, y: y1 - pad, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 };
    }
    case 'text':
      return textBounds(s);
    case 'number':
      return { x: s.cx - s.radius, y: s.cy - s.radius, w: s.radius * 2, h: s.radius * 2 };
  }
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Hit test used by the eraser: returns true when a point touches the shape. */
export function hitShape(s: Shape, px: number, py: number, tol: number): boolean {
  switch (s.kind) {
    case 'rect':
    case 'ellipse':
    case 'mosaic':
    case 'blur': {
      const b = normBox(s.x, s.y, s.w, s.h);
      return px >= b.x - tol && px <= b.x + b.w + tol && py >= b.y - tol && py <= b.y + b.h + tol;
    }
    case 'arrow':
      return distToSegment(px, py, s.x1, s.y1, s.x2, s.y2) <= Math.max(tol, s.width);
    case 'pen':
    case 'marker': {
      const p = s.points;
      const reach = Math.max(tol, s.width * (s.kind === 'marker' ? 1.6 : 0.7));
      if (p.length === 2) return Math.hypot(px - p[0], py - p[1]) <= reach;
      for (let i = 0; i + 3 < p.length; i += 2) {
        if (distToSegment(px, py, p[i], p[i + 1], p[i + 2], p[i + 3]) <= reach) return true;
      }
      return false;
    }
    case 'text': {
      const b = textBounds(s);
      return px >= b.x - tol && px <= b.x + b.w + tol && py >= b.y - tol && py <= b.y + b.h + tol;
    }
    case 'number':
      return Math.hypot(px - s.cx, py - s.cy) <= s.radius + tol;
  }
}

function strokePolyline(ctx: CanvasRenderingContext2D, p: number[]): void {
  ctx.beginPath();
  ctx.moveTo(p[0], p[1]);
  if (p.length === 2) {
    ctx.lineTo(p[0] + 0.01, p[1]);
    return;
  }
  for (let i = 2; i + 3 < p.length; i += 2) {
    const mx = (p[i] + p[i + 2]) / 2;
    const my = (p[i + 1] + p[i + 3]) / 2;
    ctx.quadraticCurveTo(p[i], p[i + 1], mx, my);
  }
  ctx.lineTo(p[p.length - 2], p[p.length - 1]);
  ctx.stroke();
}

/** Draw one annotation shape onto ctx (which is already positioned in bitmap coordinates). */
export function drawShape(ctx: CanvasRenderingContext2D, s: Shape, src: CanvasImageSource): void {
  switch (s.kind) {
    case 'rect': {
      const b = normBox(s.x, s.y, s.w, s.h);
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.lineJoin = 'miter';
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.restore();
      break;
    }
    case 'ellipse': {
      const b = normBox(s.x, s.y, s.w, s.h);
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.beginPath();
      ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, Math.max(0.5, b.w / 2), Math.max(0.5, b.h / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      break;
    }
    case 'arrow': {
      const dx = s.x2 - s.x1;
      const dy = s.y2 - s.y1;
      const len = Math.hypot(dx, dy);
      if (len < 0.5) break;
      const ang = Math.atan2(dy, dx);
      const head = Math.max(s.width * 4, 14);
      const shrink = Math.min(len, head * 0.72);
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.fillStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2 - Math.cos(ang) * shrink, s.y2 - Math.sin(ang) * shrink);
      ctx.stroke();
      const a1 = ang + Math.PI - 0.42;
      const a2 = ang + Math.PI + 0.42;
      ctx.beginPath();
      ctx.moveTo(s.x2, s.y2);
      ctx.lineTo(s.x2 + Math.cos(a1) * head, s.y2 + Math.sin(a1) * head);
      ctx.lineTo(s.x2 + Math.cos(a2) * head, s.y2 + Math.sin(a2) * head);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      break;
    }
    case 'pen': {
      if (s.points.length < 2) break;
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      strokePolyline(ctx, s.points);
      ctx.restore();
      break;
    }
    case 'marker': {
      if (s.points.length < 2) break;
      ctx.save();
      ctx.globalAlpha = 0.4;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width * 3.2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      strokePolyline(ctx, s.points);
      ctx.restore();
      break;
    }
    case 'mosaic': {
      const b = normBox(s.x, s.y, s.w, s.h);
      if (b.w < 1 || b.h < 1) break;
      const block = Math.max(3, Math.round(s.block));
      const tw = Math.max(1, Math.round(b.w / block));
      const th = Math.max(1, Math.round(b.h / block));
      if (!tmpCanvas) tmpCanvas = document.createElement('canvas');
      if (tmpCanvas.width !== tw || tmpCanvas.height !== th) {
        tmpCanvas.width = tw;
        tmpCanvas.height = th;
      }
      const tctx = tmpCanvas.getContext('2d')!;
      tctx.clearRect(0, 0, tw, th);
      tctx.imageSmoothingEnabled = true;
      tctx.drawImage(src, b.x, b.y, b.w, b.h, 0, 0, tw, th);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmpCanvas, 0, 0, tw, th, b.x, b.y, tw * block, th * block);
      ctx.restore();
      break;
    }
    case 'blur': {
      const b = normBox(s.x, s.y, s.w, s.h);
      if (b.w < 1 || b.h < 1) break;
      const radius = Math.max(4, Math.round(s.block * 1.1));
      const pad = radius * 3;
      ctx.save();
      ctx.beginPath();
      ctx.rect(b.x, b.y, b.w, b.h);
      ctx.clip();
      ctx.filter = `blur(${radius}px)`;
      ctx.drawImage(src, b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2, b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
      ctx.filter = 'none';
      ctx.restore();
      break;
    }
    case 'text': {
      ctx.save();
      ctx.fillStyle = s.color;
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.font = `${s.fontSize}px ${FONT_FAMILY}`;
      const lines = s.text.split('\n');
      const lh = s.fontSize * LINE_HEIGHT;
      for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], s.x, s.y + i * lh);
      ctx.restore();
      break;
    }
    case 'number': {
      ctx.save();
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(s.cx, s.cy, s.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.92)';
      ctx.lineWidth = Math.max(1, s.radius * 0.12);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${Math.round(s.radius * 1.12)}px ${FONT_FAMILY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(s.n), s.cx, s.cy + s.radius * 0.07);
      ctx.restore();
      break;
    }
  }
}
