// Inline SVG icons for the overlay toolbar (24x24, stroke = currentColor).
const S = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';

export const ICONS: Record<string, string> = {
  rect: `<svg viewBox="0 0 24 24"><rect x="4" y="5.5" width="16" height="13" rx="1" ${S}/></svg>`,
  ellipse: `<svg viewBox="0 0 24 24"><ellipse cx="12" cy="12" rx="8.2" ry="6.8" ${S}/></svg>`,
  arrow: `<svg viewBox="0 0 24 24"><path d="M5 19 L18.5 5.5 M10.5 5.5 H18.5 V13.5" ${S}/></svg>`,
  pen: `<svg viewBox="0 0 24 24"><path d="M4.5 19.5 l1-4 9.6-9.6 3 3-9.6 9.6z M13.6 7.4 l3 3 M15.1 5.9 l1.4-1.4 a1 1 0 0 1 1.4 0 l1.6 1.6 a1 1 0 0 1 0 1.4 L18.1 8.9" ${S}/></svg>`,
  marker: `<svg viewBox="0 0 24 24"><path d="M4 20 h16" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><path d="M7.5 14.5 L15 4.8 l3.4 2.6 -7.5 9.7z" fill="currentColor" fill-opacity=".38" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  mosaic: `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="4.5" height="4.5" rx=".6"/><rect x="10" y="4" width="4.5" height="4.5" rx=".6" opacity=".35"/><rect x="16" y="4" width="4.5" height="4.5" rx=".6"/><rect x="4" y="10" width="4.5" height="4.5" rx=".6" opacity=".35"/><rect x="10" y="10" width="4.5" height="4.5" rx=".6"/><rect x="16" y="10" width="4.5" height="4.5" rx=".6" opacity=".35"/><rect x="4" y="16" width="4.5" height="4.5" rx=".6"/><rect x="10" y="16" width="4.5" height="4.5" rx=".6" opacity=".35"/><rect x="16" y="16" width="4.5" height="4.5" rx=".6"/></svg>`,
  blur: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7.5" fill="currentColor" fill-opacity=".35"/><circle cx="12" cy="12" r="7.5" ${S} stroke-dasharray="2.2 2.6"/></svg>`,
  text: `<svg viewBox="0 0 24 24"><path d="M5 7 V4.8 h14 V7 M12 4.8 V19 M9 19 h6" ${S}/></svg>`,
  number: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.4" ${S}/><path d="M10.4 9.7 L12.6 8.2 V16" ${S}/></svg>`,
  eraser: `<svg viewBox="0 0 24 24"><path d="M9.2 19 L5 14.8 a1.4 1.4 0 0 1 0-2 L12.8 5 l5.6 5.6 -7.6 8.4z M9.2 19 H19 M9.8 8 l5.6 5.6" ${S}/></svg>`,
  undo: `<svg viewBox="0 0 24 24"><path d="M8.5 7 L4.5 11 l4 4 M4.5 11 H14 a5 5 0 0 1 0 10 h-3.5" ${S}/></svg>`,
  redo: `<svg viewBox="0 0 24 24"><path d="M15.5 7 l4 4 -4 4 M19.5 11 H10 a5 5 0 0 0 0 10 h3.5" ${S}/></svg>`,
  pin: `<svg viewBox="0 0 24 24"><path d="M9 4.5 h6 l-1 5.5 3 3 v1 H7 v-1 l3-3z M12 14 v5.5" ${S}/></svg>`,
  save: `<svg viewBox="0 0 24 24"><path d="M12 4 v10.5 M8 10.8 l4 4 4-4 M5 19.5 h14" ${S}/></svg>`,
  close: `<svg viewBox="0 0 24 24"><path d="M6 6 l12 12 M18 6 L6 18" ${S}/></svg>`,
  copy: `<svg viewBox="0 0 24 24"><rect x="8.5" y="8" width="11" height="12" rx="1.6" ${S}/><path d="M15.5 8 V5.6 a1.6 1.6 0 0 0-1.6-1.6 h-8 A1.6 1.6 0 0 0 4.3 5.6 v8.6 a1.6 1.6 0 0 0 1.6 1.6 h2.6" ${S}/></svg>`,
};
