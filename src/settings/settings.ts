// Settings window: customize the two global hotkeys (record a key combination) and the default
// "Save as" directory. Changes apply immediately and are persisted by the Rust side.

import { listen } from '@tauri-apps/api/event';
import { api, type HotkeyWhich, type SettingsDto } from '../ipc';
import './settings.css';

// event.code -> token expected by tauri-plugin-global-shortcut (global-hotkey crate).
const CODE_TO_TOKEN: Record<string, string> = {
  Minus: 'MINUS',
  Equal: 'EQUAL',
  Comma: 'COMMA',
  Period: 'PERIOD',
  Slash: 'SLASH',
  Semicolon: 'SEMICOLON',
  Quote: 'QUOTE',
  BracketLeft: 'BRACKETLEFT',
  BracketRight: 'BRACKETRIGHT',
  Backslash: 'BACKSLASH',
  Backquote: 'BACKQUOTE',
  Space: 'SPACE',
  Tab: 'TAB',
  Enter: 'ENTER',
  NumpadEnter: 'NUMPADENTER',
  Backspace: 'BACKSPACE',
  Delete: 'DELETE',
  Insert: 'INSERT',
  Home: 'HOME',
  End: 'END',
  PageUp: 'PAGEUP',
  PageDown: 'PAGEDOWN',
  PrintScreen: 'PRINTSCREEN',
  Pause: 'PAUSE',
  ArrowUp: 'ARROWUP',
  ArrowDown: 'ARROWDOWN',
  ArrowLeft: 'ARROWLEFT',
  ArrowRight: 'ARROWRIGHT',
  NumpadAdd: 'NUMPADADD',
  NumpadSubtract: 'NUMPADSUBTRACT',
  NumpadMultiply: 'NUMPADMULTIPLY',
  NumpadDivide: 'NUMPADDIVIDE',
  NumpadDecimal: 'NUMPADDECIMAL',
  NumpadEqual: 'NUMPADEQUAL',
  CapsLock: 'CAPSLOCK',
};

const PRETTY_TOKENS: Record<string, string> = {
  CTRL: 'Ctrl',
  CONTROL: 'Ctrl',
  ALT: 'Alt',
  SHIFT: 'Shift',
  SUPER: 'Win',
  CMD: 'Win',
  COMMAND: 'Win',
  SPACE: 'Space',
  TAB: 'Tab',
  ENTER: 'Enter',
  NUMPADENTER: 'NumEnter',
  BACKSPACE: 'Backspace',
  DELETE: 'Delete',
  INSERT: 'Insert',
  HOME: 'Home',
  END: 'End',
  PAGEUP: 'PageUp',
  PAGEDOWN: 'PageDown',
  PRINTSCREEN: 'PrintScreen',
  PAUSE: 'Pause',
  ARROWUP: '↑',
  ARROWDOWN: '↓',
  ARROWLEFT: '←',
  ARROWRIGHT: '→',
  MINUS: '-',
  EQUAL: '=',
  COMMA: ',',
  PERIOD: '.',
  SLASH: '/',
  SEMICOLON: ';',
  QUOTE: "'",
  BRACKETLEFT: '[',
  BRACKETRIGHT: ']',
  BACKSLASH: '\\',
  BACKQUOTE: '`',
};

function keyTokenFromCode(code: string): string {
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1];
  m = /^Digit([0-9])$/.exec(code);
  if (m) return m[1];
  m = /^Numpad([0-9])$/.exec(code);
  if (m) return `NUMPAD${m[1]}`;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return CODE_TO_TOKEN[code] ?? '';
}

function prettyAccel(acc: string): string {
  if (!acc) return '—';
  return acc
    .split('+')
    .map((raw) => {
      const t = raw.trim();
      const up = t.toUpperCase();
      return PRETTY_TOKENS[up] ?? up;
    })
    .join(' + ');
}

export async function initSettings(): Promise<void> {
  document.body.classList.add('settings-mode');
  const app = document.getElementById('app')!;
  app.innerHTML = `
    <div class="page">
      <header class="hero">
        <div class="hero-icon">S</div>
        <div>
          <h1>SnapLite 设置</h1>
          <p>截图 · 标注 · 贴图 — 修改后立即生效并自动保存</p>
        </div>
      </header>

      <section class="card">
        <h2>快捷键</h2>
        <div class="row">
          <div class="row-text">
            <div class="row-title">截图</div>
            <div class="row-desc">冻结屏幕并开始框选</div>
          </div>
          <button class="hotkey-btn" id="hk-capture" type="button"><span class="keys"></span><span class="edit"></span></button>
        </div>
        <div class="row">
          <div class="row-text">
            <div class="row-title">贴图</div>
            <div class="row-desc">把选区或剪贴板图片钉在屏幕上</div>
          </div>
          <button class="hotkey-btn" id="hk-pin" type="button"><span class="keys"></span><span class="edit"></span></button>
        </div>
        <p class="hint" id="hk-hint"></p>
        <div class="status" id="hk-msg"></div>
        <div class="card-foot"><button class="link-btn" id="hk-reset" type="button">恢复默认快捷键</button></div>
      </section>

      <section class="card">
        <h2>保存</h2>
        <div class="row">
          <div class="row-text">
            <div class="row-title">「另存为」默认目录</div>
            <div class="row-desc">按 Ctrl+S 保存截图时，文件对话框从这里打开</div>
          </div>
        </div>
        <div class="path-box"><span id="save-dir"></span></div>
        <div class="btn-row">
          <button class="btn primary" id="dir-choose" type="button">选择目录…</button>
          <button class="btn ghost" id="dir-reset" type="button">恢复默认（图片文件夹）</button>
        </div>
        <div class="status error" id="dir-msg"></div>
      </section>

      <footer class="footer">关闭本窗口后 SnapLite 仍在托盘运行 · 托盘右键可再次打开设置</footer>
    </div>`;

  const btnFor = (which: HotkeyWhich): HTMLButtonElement =>
    document.getElementById(which === 'capture' ? 'hk-capture' : 'hk-pin') as HTMLButtonElement;
  const hintEl = document.getElementById('hk-hint') as HTMLParagraphElement;
  const hkMsg = document.getElementById('hk-msg') as HTMLDivElement;
  const hkResetBtn = document.getElementById('hk-reset') as HTMLButtonElement;
  const saveDirEl = document.getElementById('save-dir') as HTMLSpanElement;
  const dirChooseBtn = document.getElementById('dir-choose') as HTMLButtonElement;
  const dirResetBtn = document.getElementById('dir-reset') as HTMLButtonElement;
  const dirMsg = document.getElementById('dir-msg') as HTMLDivElement;

  const HINT_IDLE =
    '点击右侧按钮后直接按下新的组合键；字母、数字等普通键需要搭配 Ctrl / Alt / Shift，F1–F24 可单独使用。';
  const HINT_RECORDING = '正在录制：直接按下想要的组合键（例如 Ctrl+Alt+A），按 Esc 取消。';

  let dto: SettingsDto | null = null;
  let recording: HotkeyWhich | null = null;
  let recordText = '';
  let submitting = false;
  let flashMsg = '';
  let flashIsError = false;
  let flashTimer = 0;

  function renderStatus(): void {
    if (flashMsg) {
      hkMsg.textContent = flashMsg;
      hkMsg.className = 'status ' + (flashIsError ? 'error' : 'ok');
      return;
    }
    if (!dto) return;
    if (recording) {
      hkMsg.textContent = '快捷键已暂时停用，录制结束或按 Esc 后自动恢复';
      hkMsg.className = 'status mute';
      return;
    }
    const parts: string[] = [];
    if (dto.captureFallback) {
      parts.push(`设定的 ${prettyAccel(dto.hotkeyCapture)} 不可用，当前用 ${prettyAccel(dto.activeCapture)} 截图`);
    }
    if (dto.pinFallback) {
      parts.push(`设定的 ${prettyAccel(dto.hotkeyPin)} 不可用，当前用 ${prettyAccel(dto.activePin)} 贴图`);
    }
    if (parts.length > 0) {
      hkMsg.textContent = '⚠ ' + parts.join('；');
      hkMsg.className = 'status warn';
    } else {
      hkMsg.textContent = `当前生效：${prettyAccel(dto.activeCapture)} 截图 · ${prettyAccel(dto.activePin)} 贴图`;
      hkMsg.className = 'status mute';
    }
  }

  function render(): void {
    if (!dto) return;
    for (const which of ['capture', 'pin'] as HotkeyWhich[]) {
      const btn = btnFor(which);
      const isRec = recording === which;
      const fallback = which === 'capture' ? dto.captureFallback : dto.pinFallback;
      btn.classList.toggle('recording', isRec);
      btn.classList.toggle('fallback', !isRec && fallback);
      const keys = btn.querySelector('.keys') as HTMLElement;
      const edit = btn.querySelector('.edit') as HTMLElement;
      if (isRec) {
        keys.textContent = recordText || '请按下快捷键…';
        edit.textContent = 'Esc 取消';
      } else {
        keys.textContent = prettyAccel(which === 'capture' ? dto.hotkeyCapture : dto.hotkeyPin);
        edit.textContent = '修改';
      }
    }
    hintEl.textContent = recording ? HINT_RECORDING : HINT_IDLE;
    renderStatus();

    const custom = dto.saveDir.length > 0;
    saveDirEl.textContent = custom ? dto.saveDir : `${dto.defaultSaveDir || '图片'}（默认）`;
    saveDirEl.title = saveDirEl.textContent;
    saveDirEl.classList.toggle('custom', custom);
    dirResetBtn.classList.toggle('is-disabled', !custom);
  }

  function showFlash(text: string, isError: boolean): void {
    flashMsg = text;
    flashIsError = isError;
    window.clearTimeout(flashTimer);
    flashTimer = window.setTimeout(
      () => {
        flashMsg = '';
        renderStatus();
      },
      isError ? 5000 : 2500,
    );
    renderStatus();
  }

  async function onHotkeyButtonClick(which: HotkeyWhich): Promise<void> {
    if (submitting) return;
    if (recording === which) {
      await cancelRecording();
      return;
    }
    if (recording === null) {
      flashMsg = '';
      try {
        // Unregister both hotkeys so the next key presses reach this page instead of being
        // swallowed (or fired) by RegisterHotKey.
        dto = await api.suspendHotkeys();
      } catch (err) {
        showFlash(`无法暂停当前快捷键：${String(err)}`, true);
        return;
      }
    }
    recording = which;
    recordText = '';
    render();
  }

  async function cancelRecording(): Promise<void> {
    if (!recording) return;
    recording = null;
    recordText = '';
    try {
      dto = await api.resumeHotkeys();
    } catch (err) {
      showFlash(String(err), true);
    }
    render();
  }

  async function submitHotkey(acc: string): Promise<void> {
    if (!recording || submitting) return;
    const which = recording;
    submitting = true;
    try {
      dto = await api.setHotkey(which, acc);
      recording = null;
      recordText = '';
      // Re-register the other hotkey that was suspended while recording.
      dto = await api.resumeHotkeys();
      flashMsg = '';
      showFlash(`已保存：${prettyAccel(acc)} 立即生效`, false);
      render();
    } catch (err) {
      // Stay in recording mode so the user can simply try another combination.
      recordText = '';
      showFlash(`${String(err)}，请换一个组合或按 Esc 取消`, true);
    } finally {
      submitting = false;
    }
  }

  btnFor('capture').addEventListener('click', () => void onHotkeyButtonClick('capture'));
  btnFor('pin').addEventListener('click', () => void onHotkeyButtonClick('pin'));

  window.addEventListener(
    'keydown',
    (e) => {
      if (!recording) return;
      e.preventDefault();
      e.stopPropagation();
      if (submitting) return;
      const mods: string[] = [];
      if (e.ctrlKey) mods.push('Ctrl');
      if (e.altKey) mods.push('Alt');
      if (e.shiftKey) mods.push('Shift');
      if (e.metaKey) mods.push('Super');
      // Modifier-only press: show the partial combination and wait for the main key.
      if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'OS'].includes(e.key)) {
        recordText = mods.length ? `${mods.map((m) => PRETTY_TOKENS[m.toUpperCase()] ?? m).join(' + ')} + …` : '';
        render();
        return;
      }
      if (e.key === 'Escape' || e.code === 'Escape') {
        if (mods.length === 0) void cancelRecording();
        return;
      }
      const key = keyTokenFromCode(e.code);
      if (!key) {
        showFlash('不支持这个按键，请换一个组合或按 Esc 取消', true);
        return;
      }
      if (mods.length === 0 && !/^F/.test(key)) {
        showFlash('普通按键需要搭配 Ctrl、Alt 或 Shift 使用', true);
        return;
      }
      void submitHotkey([...mods, key].join('+'));
    },
    true,
  );

  // Losing focus ends recording and restores the hotkeys.
  window.addEventListener('blur', () => {
    if (recording) void cancelRecording();
  });

  hkResetBtn.addEventListener('click', async () => {
    if (submitting) return;
    recording = null;
    recordText = '';
    try {
      dto = await api.resetHotkeys();
      flashMsg = '';
      showFlash('已恢复默认快捷键：F1 截图 / F3 贴图', false);
    } catch (err) {
      showFlash(String(err), true);
    }
    render();
  });

  dirChooseBtn.addEventListener('click', async () => {
    dirMsg.textContent = '';
    try {
      await api.chooseSaveDir();
    } catch (err) {
      dirMsg.textContent = `无法打开目录选择：${String(err)}`;
    }
  });

  dirResetBtn.addEventListener('click', async () => {
    if (!dto || !dto.saveDir) return;
    dirMsg.textContent = '';
    try {
      await api.resetSaveDir();
    } catch (err) {
      dirMsg.textContent = `恢复默认失败：${String(err)}`;
    }
  });

  // Fired by the Rust side after a folder was picked or the save dir was reset.
  void listen('settings-changed', async () => {
    try {
      dto = await api.getSettings();
      render();
    } catch {
      /* ignore */
    }
  });

  try {
    dto = await api.getSettings();
  } catch (err) {
    hkMsg.textContent = `读取设置失败：${String(err)}`;
    hkMsg.className = 'status error';
  }
  render();
}
