// Entry point: routes by URL query to the overlay (capture UI) or a pinned-image window.
const params = new URLSearchParams(location.search);
const mode = params.get('mode');

if (mode === 'pin') {
  // Avoid a white flash before the pin stylesheet loads: the pin window is transparent.
  document.documentElement.style.background = 'transparent';
  document.body.style.background = 'transparent';
  const id = params.get('id') ?? '';
  void import('./pin/pin')
    .then((m) => m.initPin(id))
    .catch((e) => console.error('[snaplite] pin init failed', e));
} else if (mode === 'overlay') {
  const m = Number(params.get('m') ?? '0');
  void import('./overlay/overlay')
    .then((mod) => mod.initOverlay(m))
    .catch((e) => console.error('[snaplite] overlay init failed', e));
} else if (mode === 'settings') {
  void import('./settings/settings')
    .then((mod) => mod.initSettings())
    .catch((e) => console.error('[snaplite] settings init failed', e));
}
