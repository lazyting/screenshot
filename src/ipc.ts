import { invoke } from '@tauri-apps/api/core';

export interface MonitorMeta {
  x: number;
  y: number;
  w: number;
  h: number;
  scale: number;
}

export interface RectOut {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PinMeta {
  w: number;
  h: number;
  zoom: number;
}

export interface SettingsDto {
  hotkeyCapture: string;
  hotkeyPin: string;
  saveDir: string;
  defaultSaveDir: string;
  activeCapture: string;
  captureFallback: boolean;
  activePin: string;
  pinFallback: boolean;
}

export type HotkeyWhich = 'capture' | 'pin';

/** Payload of the `capture-now` event / `overlay_pending`: capture generation + cursor position. */
export interface CaptureNow {
  gen: number;
  cx: number;
  cy: number;
}

export const api = {
  getMonitor: (m: number) => invoke<MonitorMeta>('get_monitor', { m }),
  getCapture: (m: number) => invoke<ArrayBuffer>('get_capture', { m }),
  overlayReady: (m: number, gen: number) => invoke<void>('overlay_ready', { m, gen }),
  overlayPending: (m: number) => invoke<CaptureNow | null>('overlay_pending', { m }),
  detectWindowAt: (x: number, y: number) => invoke<RectOut | null>('detect_window_at', { x, y }),
  cancelCapture: () => invoke<void>('cancel_capture'),
  copyImage: (png: ArrayBuffer) => invoke<void>('copy_image', png),
  saveImageAs: (png: ArrayBuffer) => invoke<void>('save_image_as', png),
  pinImage: (png: ArrayBuffer) => invoke<void>('pin_image', png),

  getPinMeta: (id: string) => invoke<PinMeta>('get_pin_meta', { id }),
  getPinData: (id: string) => invoke<ArrayBuffer>('get_pin_data', { id }),
  setPinSize: (id: string, w: number, h: number) => invoke<number>('set_pin_size', { id, w, h }),
  copyPin: (id: string) => invoke<void>('copy_pin', { id }),
  savePinAs: (id: string) => invoke<void>('save_pin_as', { id }),
  pinReady: (id: string) => invoke<void>('pin_ready', { id }),

  getSettings: () => invoke<SettingsDto>('get_settings'),
  setHotkey: (which: HotkeyWhich, accelerator: string) => invoke<SettingsDto>('set_hotkey', { which, accelerator }),
  resetHotkeys: () => invoke<SettingsDto>('reset_hotkeys'),
  suspendHotkeys: () => invoke<SettingsDto>('suspend_hotkeys'),
  resumeHotkeys: () => invoke<SettingsDto>('resume_hotkeys'),
  chooseSaveDir: () => invoke<void>('choose_save_dir'),
  resetSaveDir: () => invoke<void>('reset_save_dir'),
};
