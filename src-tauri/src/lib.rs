mod settings;
mod win;

use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use arboard::{Clipboard, ImageData};
use serde::Serialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use settings::{ActiveHotkeys, Settings};

struct MonitorCap {
    /// Frozen frame as PNG (fast fdeflate encode, small enough for the IPC round-trip).
    png: Vec<u8>,
    w: u32,
    h: u32,
    x: i32,
    y: i32,
    scale: f64,
}

struct PinData {
    png: Vec<u8>,
    w: u32,
    h: u32,
}

#[derive(Default)]
struct AppState {
    monitors: Mutex<Vec<MonitorCap>>,
    overlay_active: AtomicBool,
    capturing: AtomicBool,
    pins: Mutex<HashMap<String, PinData>>,
    next_pin: AtomicU32,
    settings: Mutex<Settings>,
    hotkeys: Mutex<ActiveHotkeys>,
    /// Capture generation: bumped whenever a capture session starts or ends, so late "ready"
    /// calls from an older generation are ignored.
    overlay_gen: AtomicU32,
    /// Generation whose overlay windows are currently shown (0 = none).
    overlay_shown_gen: AtomicU32,
    /// Monitor indexes whose overlay page has painted the current generation.
    overlay_ready: Mutex<HashSet<usize>>,
    /// Geometry of the existing warm overlay windows (empty = none).
    overlay_layout: Mutex<Vec<(i32, i32, u32, u32)>>,
    /// Last time the warm overlay pool was used; the pool is released after an idle period.
    overlay_last_used: Mutex<Option<Instant>>,
    /// Cursor position (virtual-screen physical px) at the moment the current capture started.
    capture_cursor: Mutex<(i32, i32)>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct MonitorMeta {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    scale: f64,
}

#[derive(Serialize)]
struct RectOut {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

/// Payload of the `capture-now` event / `overlay_pending` result.
#[derive(Serialize, Clone)]
struct CaptureNow {
    gen: u32,
    /// Cursor position on the virtual screen at capture time, so the magnifier can appear at once.
    cx: i32,
    cy: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PinMeta {
    w: u32,
    h: u32,
    zoom: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsDto {
    hotkey_capture: String,
    hotkey_pin: String,
    /// Configured save directory; empty string means the default (Pictures).
    save_dir: String,
    default_save_dir: String,
    /// Hotkeys that are actually registered right now (fallback key when the desired one is taken).
    active_capture: String,
    capture_fallback: bool,
    active_pin: String,
    pin_fallback: bool,
}

// ---------------------------------------------------------------------------
// PNG helpers
// ---------------------------------------------------------------------------

fn encode_png(w: u32, h: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Fast);
        let mut writer = enc.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(rgba).map_err(|e| e.to_string())?;
    }
    Ok(out)
}

fn decode_png(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    let mut dec = png::Decoder::new(Cursor::new(bytes));
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = dec.read_info().map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).map_err(|e| e.to_string())?;
    let (w, h) = (info.width, info.height);
    let data = &buf[..info.buffer_size()];
    let n = (w as usize) * (h as usize);
    let rgba = match info.color_type {
        png::ColorType::Rgba => data.to_vec(),
        png::ColorType::Rgb => {
            let mut v = Vec::with_capacity(n * 4);
            for px in data.chunks_exact(3) {
                v.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
            v
        }
        png::ColorType::Grayscale => {
            let mut v = Vec::with_capacity(n * 4);
            for &g in data {
                v.extend_from_slice(&[g, g, g, 255]);
            }
            v
        }
        png::ColorType::GrayscaleAlpha => {
            let mut v = Vec::with_capacity(n * 4);
            for px in data.chunks_exact(2) {
                v.extend_from_slice(&[px[0], px[0], px[0], px[1]]);
            }
            v
        }
        other => return Err(format!("unsupported png color type {other:?}")),
    };
    Ok((w, h, rgba))
}

fn png_size(bytes: &[u8]) -> Result<(u32, u32), String> {
    if bytes.len() < 24 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" {
        return Err("invalid png".into());
    }
    let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    Ok((w, h))
}

fn raw_body(request: &tauri::ipc::Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => Ok(b.clone()),
        _ => Err("expected raw binary body".into()),
    }
}

// ---------------------------------------------------------------------------
// Clipboard
// ---------------------------------------------------------------------------

fn set_clipboard_rgba(w: usize, h: usize, rgba: &[u8]) -> Result<(), String> {
    let mut last = String::new();
    for _ in 0..8 {
        let img = ImageData { width: w, height: h, bytes: rgba.to_vec().into() };
        match Clipboard::new().and_then(|mut cb| cb.set_image(img)) {
            Ok(_) => return Ok(()),
            Err(e) => {
                last = e.to_string();
                std::thread::sleep(Duration::from_millis(40));
            }
        }
    }
    Err(last)
}

fn get_clipboard_image() -> Result<(usize, usize, Vec<u8>), String> {
    let mut last = String::new();
    for _ in 0..6 {
        match Clipboard::new().and_then(|mut cb| cb.get_image()) {
            Ok(img) => {
                let n = img.width * img.height * 4;
                if img.bytes.len() < n {
                    return Err("clipboard image has unexpected size".into());
                }
                return Ok((img.width, img.height, img.bytes[..n].to_vec()));
            }
            Err(e) => {
                last = e.to_string();
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
    Err(last)
}

// ---------------------------------------------------------------------------
// Capture session
// ---------------------------------------------------------------------------

/// How long the hidden warm overlay pool may stay resident without being used. Keeping three
/// WebView2 pages loaded costs a few hundred MB, so an idle pool is torn down and recreated on the
/// next capture (the pages are always created hidden and only shown once painted — never a flash).
fn overlay_idle_release() -> Duration {
    let secs = std::env::var("SNAPLITE_OVERLAY_IDLE_SECS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(180);
    Duration::from_secs(secs.max(2))
}

/// Destroys the hidden warm overlay windows so their WebView2 processes exit. The pool is rebuilt
/// on the next capture by `ensure_overlay_windows`.
fn release_overlay_pool(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.overlay_active.load(Ordering::SeqCst) {
        return;
    }
    let existing: Vec<String> = app.webview_windows().into_keys().filter(|l| l.starts_with("overlay-")).collect();
    if existing.is_empty() {
        return;
    }
    state.overlay_gen.fetch_add(1, Ordering::SeqCst);
    state.overlay_ready.lock().unwrap().clear();
    state.overlay_layout.lock().unwrap().clear();
    for l in &existing {
        if let Some(w) = app.get_webview_window(l) {
            let _ = w.destroy();
        }
    }
}

/// Ends the current capture session: overlays are hidden (kept warm for the next capture) and any
/// in-flight "prepare" from the previous generation is invalidated. Returns true if any overlay was visible.
fn hide_overlays_inner(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    state.overlay_active.store(false, Ordering::SeqCst);
    state.overlay_gen.fetch_add(1, Ordering::SeqCst);
    state.overlay_ready.lock().unwrap().clear();
    let mut was_visible = false;
    let mut hwnds: Vec<usize> = Vec::new();
    for (label, w) in app.webview_windows() {
        if label.starts_with("overlay-") {
            if w.is_visible().unwrap_or(false) {
                was_visible = true;
                // Non-blocking hide: tao's synchronous hide costs ~20-45 ms per window.
                if let Ok(h) = w.hwnd() {
                    let raw = h.0 as *mut std::ffi::c_void;
                    hwnds.push(raw as usize);
                    unsafe { win::hide_window_async(raw) };
                }
            }
        }
    }
    if was_visible {
        *state.overlay_last_used.lock().unwrap() = Some(Instant::now());
        // When SNAPLITE_PERF_FILE is set, record when each overlay really becomes invisible so the
        // hide can be verified to happen in one step (diagnostics only).
        if std::env::var("SNAPLITE_PERF_FILE").is_ok() {
            std::thread::spawn(move || {
                let t0 = Instant::now();
                let mut done = vec![false; hwnds.len()];
                let mut remaining = hwnds.len();
                while remaining > 0 && t0.elapsed() < Duration::from_millis(400) {
                    for (i, &h) in hwnds.iter().enumerate() {
                        if !done[i] && !unsafe { win::is_window_visible(h as *mut std::ffi::c_void) } {
                            done[i] = true;
                            remaining -= 1;
                            perf_note(&format!("  hide flip[{i}] at {:.1}ms", t0.elapsed().as_secs_f64() * 1000.0));
                        }
                    }
                    std::thread::sleep(Duration::from_millis(1));
                }
                perf_note(&format!("  hide complete after {:.1}ms (remaining={remaining})", t0.elapsed().as_secs_f64() * 1000.0));
            });
        }
    }
    was_visible
}

/// Makes sure exactly one hidden overlay window exists per monitor with matching geometry.
/// Windows are created hidden and are only shown by `overlay_ready` once the page has painted the
/// frozen screenshot, so an empty dark window is never visible on screen.
fn ensure_overlay_windows(app: &AppHandle, mons: &[win::Monitor]) -> Result<(), String> {
    let state = app.state::<AppState>();
    let want: Vec<(i32, i32, u32, u32)> = mons.iter().map(|m| (m.x, m.y, m.w as u32, m.h as u32)).collect();
    let same_layout = { *state.overlay_layout.lock().unwrap() == want };
    let existing: Vec<String> = app.webview_windows().into_keys().filter(|l| l.starts_with("overlay-")).collect();
    let want_labels: Vec<String> = (0..mons.len()).map(|i| format!("overlay-{i}")).collect();
    let missing = want_labels.iter().any(|l| !existing.contains(l));
    let extra = existing.iter().any(|l| !want_labels.contains(l));
    if same_layout && !missing && !extra {
        return Ok(());
    }
    // Monitor layout changed (or windows were closed): rebuild the whole pool.
    if (!existing.is_empty() && !same_layout) || extra {
        for l in &existing {
            if let Some(w) = app.get_webview_window(l) {
                let _ = w.destroy();
            }
        }
        state.overlay_layout.lock().unwrap().clear();
        std::thread::sleep(Duration::from_millis(170));
    }
    // SNAPLITE_SHOW_IN_CAPTURE=1 makes overlays capturable (used by the automated visual self-test).
    let exclude = std::env::var("SNAPLITE_SHOW_IN_CAPTURE").is_err();
    for (i, m) in mons.iter().enumerate() {
        let label = format!("overlay-{i}");
        if app.get_webview_window(&label).is_some() {
            continue;
        }
        let url = WebviewUrl::App(format!("index.html?mode=overlay&m={i}").into());
        let win = WebviewWindowBuilder::new(app, &label, url)
            .title("SnapLite")
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .visible(false)
            .focused(false)
            .background_color(tauri::window::Color(15, 15, 15, 255))
            .build()
            .map_err(|e| e.to_string())?;
        // Move first: crossing monitors triggers WM_DPICHANGED and tao re-scales the window to keep its
        // logical size, so the physical size must be applied afterwards.
        let _ = win.set_position(PhysicalPosition::new(m.x, m.y));
        let _ = win.set_size(PhysicalSize::new(m.w as u32, m.h as u32));
        if exclude {
            if let Ok(h) = win.hwnd() {
                unsafe { win::exclude_from_capture(h.0 as *mut std::ffi::c_void) };
            }
        }
    }
    *state.overlay_layout.lock().unwrap() = want;
    Ok(())
}

fn start_capture(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.capturing.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Err(e) = do_start_capture(app) {
        eprintln!("[snaplite] capture failed: {e}");
        hide_overlays_inner(app);
    }
    state.capturing.store(false, Ordering::SeqCst);
}

fn do_start_capture(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();

    perf_note(&format!("t={:.1} capture enter", since_capture_start()));
    // 1. Invalidate in-flight sessions and hide any overlay that is still on screen.
    if hide_overlays_inner(app) {
        // Give DWM a moment to drop the hidden overlay (it is also excluded from capture anyway).
        std::thread::sleep(Duration::from_millis(110));
    }

    // 2. Make sure a hidden warm overlay window exists for every monitor, then grab the screens.
    let mons = win::enumerate_monitors();
    if mons.is_empty() {
        return Err("no monitor found".into());
    }
    let (cur_x, cur_y) = win::cursor_pos();
    *state.capture_cursor.lock().unwrap() = (cur_x, cur_y);
    ensure_overlay_windows(app, &mons)?;

    // Grab and PNG-encode all monitors in parallel: one thread per monitor does BitBlt -> RGBA ->
    // fast PNG (fdeflate). Raw pixels would be 8 MB per screen over IPC; the fast PNG is a fraction
    // of that and decodes natively in the overlay page (createImageBitmap).
    let results: Vec<Result<MonitorCap, String>> = std::thread::scope(|scope| {
        let handles: Vec<_> = mons
            .iter()
            .enumerate()
            .map(|(i, m)| {
                scope.spawn(move || -> Result<MonitorCap, String> {
                    let rgba = win::capture_rect(m.x, m.y, m.w, m.h).map_err(|e| format!("monitor {i}: {e}"))?;
                    let png = encode_png(m.w as u32, m.h as u32, &rgba)?;
                    Ok(MonitorCap { png, w: m.w as u32, h: m.h as u32, x: m.x, y: m.y, scale: m.scale })
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().unwrap_or_else(|_| Err("capture thread panicked".into())))
            .collect()
    });
    let mut caps = Vec::with_capacity(mons.len());
    for r in results {
        caps.push(r?);
    }
    *state.monitors.lock().unwrap() = caps;
    perf_note(&format!("t={:.1} monitors captured", since_capture_start()));

    // 3. Final generation for this capture: ask every (hidden, already loaded) overlay page to fetch
    //    and paint the frozen bitmap. They call `overlay_ready`; all overlays are shown together
    //    once every monitor has painted, so the screen never flashes an empty dark window.
    let gen = state.overlay_gen.fetch_add(1, Ordering::SeqCst) + 1;
    state.overlay_ready.lock().unwrap().clear();
    state.overlay_active.store(true, Ordering::SeqCst);
    let payload = CaptureNow { gen, cx: cur_x, cy: cur_y };
    for i in 0..mons.len() {
        let label = format!("overlay-{i}");
        let _ = app.emit_to(label.as_str(), "capture-now", payload.clone());
    }
    *state.overlay_last_used.lock().unwrap() = Some(Instant::now());
    perf_note(&format!("t={:.1} capture-now emitted", since_capture_start()));
    Ok(())
}

// ---------------------------------------------------------------------------
// Pinned images
// ---------------------------------------------------------------------------

fn create_pin_window(app: &AppHandle, png: Vec<u8>, w: u32, h: u32) -> Result<String, String> {
    let n = {
        let st = app.state::<AppState>();
        let n = st.next_pin.fetch_add(1, Ordering::SeqCst) + 1;
        st.pins.lock().unwrap().insert(format!("pin-{n}"), PinData { png, w, h });
        n
    };
    let label = format!("pin-{n}");
    let (cx, cy) = win::cursor_pos();
    let work = win::work_area_at(cx, cy);

    // Fit large images into the work area; smaller ones stay 1:1.
    let mut sw = w as f64;
    let mut sh = h as f64;
    let max_w = (work.w as f64) * 0.92;
    let max_h = (work.h as f64) * 0.92;
    let f = (max_w / sw).min(max_h / sh).min(1.0);
    if f < 1.0 {
        sw = (sw * f).round().max(24.0);
        sh = (sh * f).round().max(24.0);
    }
    let x = ((cx as f64) - sw / 2.0).clamp(work.x as f64, (work.x + work.w) as f64 - sw) as i32;
    let y = ((cy as f64) - 16.0).clamp(work.y as f64, (work.y + work.h) as f64 - sh) as i32;

    let url = WebviewUrl::App(format!("index.html?mode=pin&id={label}").into());
    let win = WebviewWindowBuilder::new(app, &label, url)
        .title("SnapLite Pin")
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .transparent(true)
        .visible(false)
        .focused(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .inner_size(sw, sh)
        .build()
        .map_err(|e| e.to_string())?;
    let _ = win.set_position(PhysicalPosition::new(x, y));
    let _ = win.set_size(PhysicalSize::new(sw as u32, sh as u32));
    // Shown by `pin_ready` once the page has decoded and painted the image (avoids a blank flash).
    Ok(label)
}

fn pin_from_clipboard(app: &AppHandle) {
    match get_clipboard_image() {
        Ok((w, h, rgba)) => match encode_png(w as u32, h as u32, &rgba) {
            Ok(png) => {
                if let Err(e) = create_pin_window(app, png, w as u32, h as u32) {
                    eprintln!("[snaplite] pin failed: {e}");
                }
            }
            Err(e) => eprintln!("[snaplite] pin encode failed: {e}"),
        },
        Err(e) => eprintln!("[snaplite] clipboard has no image: {e}"),
    }
}

fn on_f3(app: &AppHandle) {
    if app.state::<AppState>().overlay_active.load(Ordering::SeqCst) {
        for (label, w) in app.webview_windows() {
            if label.starts_with("overlay-") && w.is_visible().unwrap_or(false) {
                let _ = app.emit_to(label.as_str(), "request-pin", ());
            }
        }
    } else {
        let a = app.clone();
        std::thread::spawn(move || pin_from_clipboard(&a));
    }
}

/// Shows the native "Save as" dialog. When `overlay_caller` is set, the topmost overlay windows are
/// hidden while the dialog is open (otherwise they would cover it) and restored if the user cancels.
fn dialog_save_png(app: &AppHandle, bytes: Vec<u8>, overlay_caller: Option<String>) {
    let name = format!("SnapLite_{}.png", win::timestamp());
    let mut builder = app.dialog().file().set_file_name(name.clone()).add_filter("PNG 图片", &["png"]);
    // Configured save directory from the settings window; falls back to Pictures when unset/missing.
    let configured = app.state::<AppState>().settings.lock().unwrap().save_dir.clone();
    let dir = if !configured.is_empty() && std::path::Path::new(&configured).is_dir() {
        Some(std::path::PathBuf::from(configured))
    } else {
        app.path().picture_dir().ok()
    };
    if let Some(dir) = dir {
        builder = builder.set_directory(dir);
    }
    let app_cb = app.clone();
    let hide_overlays = overlay_caller.is_some();
    if hide_overlays {
        // The overlay page already hides itself on Ctrl+S; this is a no-op safety net for any
        // overlay that is still visible (posted asynchronously, never blocking the dialog).
        for (label, w) in app.webview_windows() {
            if label.starts_with("overlay-") {
                if let Ok(h) = w.hwnd() {
                    unsafe { win::hide_window_async(h.0 as *mut std::ffi::c_void) };
                }
            }
        }
    }
    builder.save_file(move |path| {
        let saved = path.and_then(|fp| fp.into_path().ok());
        match saved {
            Some(p) => {
                if let Err(e) = std::fs::write(&p, &bytes) {
                    eprintln!("[snaplite] save failed: {e}");
                }
                if hide_overlays {
                    hide_overlays_inner(&app_cb);
                }
            }
            None => {
                // Cancelled: bring the overlays back in one step and return focus to the caller.
                if hide_overlays {
                    app_cb.state::<AppState>().overlay_active.store(true, Ordering::SeqCst);
                    let mut caller_hwnd: Option<*mut std::ffi::c_void> = None;
                    for (label, w) in app_cb.webview_windows() {
                        if !label.starts_with("overlay-") {
                            continue;
                        }
                        let is_caller = overlay_caller.as_deref() == Some(label.as_str());
                        if let Ok(h) = w.hwnd() {
                            let raw = h.0 as *mut std::ffi::c_void;
                            unsafe { win::show_window_async(raw, is_caller) };
                            if is_caller {
                                caller_hwnd = Some(raw);
                            }
                        }
                    }
                    if let Some(raw) = caller_hwnd {
                        let raw = raw as usize;
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(12));
                            unsafe { win::activate_window(raw as *mut std::ffi::c_void) };
                        });
                    }
                }
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Commands: overlay
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_monitor(state: State<AppState>, m: usize) -> Result<MonitorMeta, String> {
    let mons = state.monitors.lock().unwrap();
    let c = mons.get(m).ok_or("monitor index out of range")?;
    Ok(MonitorMeta { x: c.x, y: c.y, w: c.w, h: c.h, scale: c.scale })
}

/// Frozen frame of monitor `m` as PNG bytes.
#[tauri::command]
fn get_capture(state: State<AppState>, m: usize) -> Result<tauri::ipc::Response, String> {
    let mons = state.monitors.lock().unwrap();
    let c = mons.get(m).ok_or("monitor index out of range")?;
    Ok(tauri::ipc::Response::new(c.png.clone()))
}

fn perf_note(msg: &str) {
    if let Ok(path) = std::env::var("SNAPLITE_PERF_FILE") {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(f, "{msg}");
        }
    } else {
        eprintln!("[perf] {msg}");
    }
}

/// Timestamp of the last capture trigger, for latency logging only.
static CAPTURE_START: Mutex<Option<Instant>> = Mutex::new(None);

fn since_capture_start() -> f64 {
    CAPTURE_START
        .lock()
        .unwrap()
        .map(|t| t.elapsed().as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

#[tauri::command]
fn detect_window_at(x: i32, y: i32) -> Option<RectOut> {
    win::detect_window_at(x, y).map(|r| RectOut { x: r.x, y: r.y, w: r.w, h: r.h })
}

/// Called by an overlay page once it has painted the frozen screenshot for generation `gen`.
/// When every monitor's overlay is ready they are shown at once, focusing the monitor under the cursor.
#[tauri::command]
fn overlay_ready(app: AppHandle, state: State<AppState>, m: usize, gen: u32) {
    if state.overlay_gen.load(Ordering::SeqCst) != gen || !state.overlay_active.load(Ordering::SeqCst) {
        return; // stale generation (cancelled or superseded by a newer capture)
    }
    perf_note(&format!("t={:.1} overlay_ready m={m}", since_capture_start()));
    let n = state.monitors.lock().unwrap().len();
    if n == 0 {
        return;
    }
    let all_ready = {
        let mut ready = state.overlay_ready.lock().unwrap();
        ready.insert(m);
        ready.len() >= n
    };
    if !all_ready {
        return;
    }
    if state.overlay_shown_gen.swap(gen, Ordering::SeqCst) == gen {
        return; // already shown for this generation
    }
    let tb = Instant::now();
    let (cx, cy) = *state.capture_cursor.lock().unwrap();
    let focus_idx = {
        let mons = state.monitors.lock().unwrap();
        mons.iter().position(|c| cx >= c.x && cx < c.x + c.w as i32 && cy >= c.y && cy < c.y + c.h as i32).unwrap_or(0)
    };
    let t_book = tb.elapsed().as_secs_f64() * 1000.0;
    // Reveal every monitor at once with non-blocking ShowWindowAsync: non-focused monitors first
    // (no activation), then the monitor under the cursor (activated, so keys reach it immediately).
    // tao's synchronous show() blocks ~20-45 ms per hidden WebView2 window; posting all three keeps
    // the reveal effectively atomic and instantaneous.
    let mut focus_hwnd: Option<*mut std::ffi::c_void> = None;
    for pass in 0..2 {
        for i in 0..n {
            let is_focus = i == focus_idx;
            if (pass == 1) != is_focus {
                continue;
            }
            let label = format!("overlay-{i}");
            if let Some(w) = app.get_webview_window(&label) {
                if let Ok(h) = w.hwnd() {
                    let raw = h.0 as *mut std::ffi::c_void;
                    unsafe { win::show_window_async(raw, is_focus) };
                    if is_focus {
                        focus_hwnd = Some(raw);
                    }
                }
            }
        }
    }
    // `SW_SHOW` from the posted message normally activates the focused overlay by itself; if the
    // foreground lock refuses, retry shortly from a helper thread (attaching to the foreground
    // thread can block, so it must never run on the capture critical path).
    if let Some(raw) = focus_hwnd {
        let raw = raw as usize;
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(12));
            unsafe { win::activate_window(raw as *mut std::ffi::c_void) };
        });
    }
    perf_note(&format!("t={:.1} overlays shown (bookkeeping={t_book:.1}ms reveal={:.1}ms)", since_capture_start(), tb.elapsed().as_secs_f64() * 1000.0 - t_book));
}

/// Asked by an overlay page when it loads (covers the race where `capture-now` was emitted before
/// the page finished loading): returns the capture it should prepare, if any.
#[tauri::command]
fn overlay_pending(state: State<AppState>, m: usize) -> Option<CaptureNow> {
    if !state.overlay_active.load(Ordering::SeqCst) {
        return None;
    }
    let gen = state.overlay_gen.load(Ordering::SeqCst);
    if state.overlay_shown_gen.load(Ordering::SeqCst) == gen {
        return None;
    }
    if state.overlay_ready.lock().unwrap().contains(&m) {
        return None;
    }
    let (cx, cy) = *state.capture_cursor.lock().unwrap();
    Some(CaptureNow { gen, cx, cy })
}

#[tauri::command]
fn cancel_capture(app: AppHandle) {
    perf_note(&format!("t={:.1} cancel_capture", since_capture_start()));
    hide_overlays_inner(&app);
}

#[tauri::command(async)]
fn copy_image(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    perf_note(&format!("t={:.1} copy_image enter", since_capture_start()));
    let bytes = raw_body(&request)?;
    let (w, h, rgba) = decode_png(&bytes)?;
    perf_note(&format!("t={:.1} copy_image decoded", since_capture_start()));
    set_clipboard_rgba(w as usize, h as usize, &rgba)?;
    perf_note(&format!("t={:.1} copy_image clipboard done", since_capture_start()));
    hide_overlays_inner(&app);
    Ok(())
}

#[tauri::command]
fn save_image_as(app: AppHandle, window: tauri::WebviewWindow, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let bytes = raw_body(&request)?;
    dialog_save_png(&app, bytes, Some(window.label().to_string()));
    Ok(())
}

// `async` (thread-pool): creating a WebView2 window must not run on the main thread inside an IPC handler.
#[tauri::command(async)]
fn pin_image(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let bytes = raw_body(&request)?;
    let (w, h) = png_size(&bytes)?;
    // End the overlay immediately (the page also hides itself on F3); creating the WebView2 pin
    // window takes a few hundred ms, which must happen after the screen is already unfrozen.
    hide_overlays_inner(&app);
    let label = create_pin_window(&app, bytes, w, h)?;
    // If the pin was already shown by `pin_ready`, give it focus back; otherwise `pin_ready` will
    // focus it when it is shown.
    std::thread::sleep(Duration::from_millis(90));
    if let Some(win) = app.get_webview_window(&label) {
        if win.is_visible().unwrap_or(false) {
            let _ = win.set_focus();
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Commands: pinned windows
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_pin_meta(app: AppHandle, state: State<AppState>, id: String) -> Result<PinMeta, String> {
    let pins = state.pins.lock().unwrap();
    let p = pins.get(&id).ok_or("pin not found")?;
    let sw = app
        .get_webview_window(&id)
        .and_then(|w| w.inner_size().ok())
        .map(|s| s.width)
        .unwrap_or(p.w);
    Ok(PinMeta { w: p.w, h: p.h, zoom: sw as f64 / p.w.max(1) as f64 })
}

#[tauri::command]
fn get_pin_data(state: State<AppState>, id: String) -> Result<tauri::ipc::Response, String> {
    let pins = state.pins.lock().unwrap();
    let p = pins.get(&id).ok_or("pin not found")?;
    Ok(tauri::ipc::Response::new(p.png.clone()))
}

#[tauri::command]
fn set_pin_size(app: AppHandle, id: String, w: u32, h: u32) -> Result<f64, String> {
    let win = app.get_webview_window(&id).ok_or("pin window not found")?;
    let w = w.clamp(24, 30000);
    let h = h.clamp(24, 30000);
    win.set_size(PhysicalSize::new(w, h)).map_err(|e| e.to_string())?;
    let orig_w = app.state::<AppState>().pins.lock().unwrap().get(&id).map(|p| p.w).unwrap_or(w);
    Ok(w as f64 / orig_w.max(1) as f64)
}

#[tauri::command]
fn copy_pin(state: State<AppState>, id: String) -> Result<(), String> {
    let png = { state.pins.lock().unwrap().get(&id).map(|p| p.png.clone()).ok_or("pin not found")? };
    let (w, h, rgba) = decode_png(&png)?;
    set_clipboard_rgba(w as usize, h as usize, &rgba)
}

#[tauri::command]
fn save_pin_as(app: AppHandle, state: State<AppState>, id: String) -> Result<(), String> {
    let png = { state.pins.lock().unwrap().get(&id).map(|p| p.png.clone()).ok_or("pin not found")? };
    dialog_save_png(&app, png, None);
    Ok(())
}

/// Called by a pin page once the image is decoded: the window is shown only now to avoid a blank
/// flash. It takes focus when no overlay session is active (F3 from the clipboard flow).
#[tauri::command]
fn pin_ready(app: AppHandle, state: State<AppState>, id: String) {
    if !state.pins.lock().unwrap().contains_key(&id) {
        return;
    }
    if let Some(win) = app.get_webview_window(&id) {
        let _ = win.show();
        if !state.overlay_active.load(Ordering::SeqCst) {
            let _ = win.set_focus();
        }
    }
}

// ---------------------------------------------------------------------------
// Commands: settings window
// ---------------------------------------------------------------------------

fn settings_dto(app: &AppHandle, state: &AppState) -> SettingsDto {
    let s = state.settings.lock().unwrap().clone();
    let hk = state.hotkeys.lock().unwrap().clone();
    SettingsDto {
        hotkey_capture: s.hotkey_capture,
        hotkey_pin: s.hotkey_pin,
        save_dir: s.save_dir,
        default_save_dir: app.path().picture_dir().map(|p| p.display().to_string()).unwrap_or_default(),
        active_capture: hk.capture,
        capture_fallback: hk.capture_fallback,
        active_pin: hk.pin,
        pin_fallback: hk.pin_fallback,
    }
}

#[tauri::command]
fn get_settings(app: AppHandle, state: State<AppState>) -> SettingsDto {
    settings_dto(&app, &state)
}

/// Re-registers one action's hotkey. On failure (key taken by another program / invalid accelerator)
/// the previous registration is restored and an error is returned to the settings window.
#[tauri::command]
fn set_hotkey(app: AppHandle, state: State<AppState>, which: String, accelerator: String) -> Result<SettingsDto, String> {
    let acc = accelerator.trim().to_string();
    if acc.is_empty() {
        return Err("快捷键不能为空".into());
    }
    let (action, is_capture, other_label): (fn(&AppHandle), bool, &str) = match which.as_str() {
        "capture" => (action_capture, true, "贴图"),
        "pin" => (action_pin, false, "截图"),
        _ => return Err("未知的快捷键类型".into()),
    };
    let (cur_desired, cur_active, other_desired, other_active) = {
        let s = state.settings.lock().unwrap().clone();
        let hk = state.hotkeys.lock().unwrap().clone();
        if is_capture {
            (s.hotkey_capture, hk.capture, s.hotkey_pin, hk.pin)
        } else {
            (s.hotkey_pin, hk.pin, s.hotkey_capture, hk.capture)
        }
    };
    if acc.eq_ignore_ascii_case(&other_desired) || acc.eq_ignore_ascii_case(&other_active) {
        return Err(format!("{acc} 已被「{other_label}」占用"));
    }
    if acc == cur_desired && cur_active == cur_desired {
        return Ok(settings_dto(&app, &state));
    }

    // Swap: drop the current registration, try the new key, roll back if the system rejects it.
    let gs = app.global_shortcut();
    if !cur_active.is_empty() {
        let _ = gs.unregister(cur_active.as_str());
    }
    match register_action(&app, &acc, action) {
        Ok(_) => {
            {
                let mut s = state.settings.lock().unwrap();
                if is_capture {
                    s.hotkey_capture = acc.clone();
                } else {
                    s.hotkey_pin = acc.clone();
                }
                if let Err(e) = settings::save(&app, &s) {
                    eprintln!("[snaplite] save settings failed: {e}");
                }
            }
            {
                let mut hk = state.hotkeys.lock().unwrap();
                if is_capture {
                    hk.capture = acc.clone();
                    hk.capture_fallback = false;
                } else {
                    hk.pin = acc.clone();
                    hk.pin_fallback = false;
                }
            }
            update_tray_tooltip(&app);
            Ok(settings_dto(&app, &state))
        }
        Err(_) => {
            if !cur_active.is_empty() {
                let _ = register_action(&app, &cur_active, action);
            }
            Err(format!("快捷键 {acc} 注册失败，可能已被其他程序占用"))
        }
    }
}

/// Restores default hotkeys (F1 / F3), falling back to Ctrl+Alt+F1 / Ctrl+Alt+F3 if taken.
#[tauri::command]
fn reset_hotkeys(app: AppHandle, state: State<AppState>) -> SettingsDto {
    {
        let hk = state.hotkeys.lock().unwrap().clone();
        let gs = app.global_shortcut();
        if !hk.capture.is_empty() {
            let _ = gs.unregister(hk.capture.as_str());
        }
        if !hk.pin.is_empty() {
            let _ = gs.unregister(hk.pin.as_str());
        }
    }
    {
        let mut s = state.settings.lock().unwrap();
        s.hotkey_capture = settings::DEFAULT_CAPTURE_KEY.into();
        s.hotkey_pin = settings::DEFAULT_PIN_KEY.into();
        if let Err(e) = settings::save(&app, &s) {
            eprintln!("[snaplite] save settings failed: {e}");
        }
    }
    init_hotkeys(&app);
    settings_dto(&app, &state)
}

/// Temporarily unregister all hotkeys while the settings window records a new combination, so the
/// pressed keys reach the page instead of being swallowed (or fired) by RegisterHotKey.
#[tauri::command]
fn suspend_hotkeys(app: AppHandle, state: State<AppState>) -> SettingsDto {
    {
        let mut hk = state.hotkeys.lock().unwrap();
        let gs = app.global_shortcut();
        if !hk.capture.is_empty() {
            let _ = gs.unregister(hk.capture.as_str());
        }
        if !hk.pin.is_empty() {
            let _ = gs.unregister(hk.pin.as_str());
        }
        hk.capture.clear();
        hk.capture_fallback = false;
        hk.pin.clear();
        hk.pin_fallback = false;
    }
    update_tray_tooltip(&app);
    settings_dto(&app, &state)
}

/// Re-registers any hotkey that is currently not registered (after recording ends or is cancelled).
#[tauri::command]
fn resume_hotkeys(app: AppHandle, state: State<AppState>) -> SettingsDto {
    ensure_hotkeys(&app);
    settings_dto(&app, &state)
}

#[tauri::command]
fn choose_save_dir(app: AppHandle) -> Result<(), String> {
    let a = app.clone();
    app.dialog().file().set_title("选择截图保存目录").pick_folder(move |path| {
        let Some(fp) = path else { return };
        let Ok(dir) = fp.into_path() else { return };
        {
            let st = a.state::<AppState>();
            let mut s = st.settings.lock().unwrap();
            s.save_dir = dir.display().to_string();
            if let Err(e) = settings::save(&a, &s) {
                eprintln!("[snaplite] save settings failed: {e}");
            }
        }
        let _ = a.emit_to("settings", "settings-changed", ());
    });
    Ok(())
}

#[tauri::command]
fn reset_save_dir(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    {
        let mut s = state.settings.lock().unwrap();
        s.save_dir.clear();
        settings::save(&app, &s)?;
    }
    let _ = app.emit_to("settings", "settings-changed", ());
    Ok(())
}

// ---------------------------------------------------------------------------
// App wiring
// ---------------------------------------------------------------------------

const FALLBACK_CAPTURE_KEY: &str = "Ctrl+Alt+F1";
const FALLBACK_PIN_KEY: &str = "Ctrl+Alt+F3";

/// Register one global shortcut with its action.
fn register_action(app: &AppHandle, key: &str, action: fn(&AppHandle)) -> Result<(), String> {
    app.global_shortcut()
        .on_shortcut(key, move |ah, _sc, ev| {
            if ev.state() == ShortcutState::Pressed {
                action(ah);
            }
        })
        .map_err(|e| e.to_string())
}

/// Registers any hotkey that is not registered yet (desired key from settings, falling back to
/// Ctrl+Alt+F1 / Ctrl+Alt+F3 when it is unavailable) and records what is actually active.
fn ensure_hotkeys(app: &AppHandle) {
    let (kc, kp) = {
        let st = app.state::<AppState>();
        let s = st.settings.lock().unwrap();
        (s.hotkey_capture.clone(), s.hotkey_pin.clone())
    };
    let mut hk = app.state::<AppState>().hotkeys.lock().unwrap().clone();
    let mut changed = false;

    if hk.capture.is_empty() {
        match register_action(app, &kc, action_capture) {
            Ok(_) => {
                hk.capture = kc.clone();
                hk.capture_fallback = false;
                changed = true;
            }
            Err(e) => {
                eprintln!("[snaplite] hotkey {kc} unavailable ({e})");
                if kc != FALLBACK_CAPTURE_KEY && register_action(app, FALLBACK_CAPTURE_KEY, action_capture).is_ok() {
                    hk.capture = FALLBACK_CAPTURE_KEY.into();
                    hk.capture_fallback = true;
                    changed = true;
                }
            }
        }
    }
    if hk.pin.is_empty() {
        match register_action(app, &kp, action_pin) {
            Ok(_) => {
                hk.pin = kp.clone();
                hk.pin_fallback = false;
                changed = true;
            }
            Err(e) => {
                eprintln!("[snaplite] hotkey {kp} unavailable ({e})");
                if kp != FALLBACK_PIN_KEY && register_action(app, FALLBACK_PIN_KEY, action_pin).is_ok() {
                    hk.pin = FALLBACK_PIN_KEY.into();
                    hk.pin_fallback = true;
                    changed = true;
                }
            }
        }
    }

    if changed {
        *app.state::<AppState>().hotkeys.lock().unwrap() = hk;
        update_tray_tooltip(app);
    }
}

/// Registers both hotkeys from scratch (startup, reset to defaults).
fn init_hotkeys(app: &AppHandle) {
    *app.state::<AppState>().hotkeys.lock().unwrap() = ActiveHotkeys::default();
    ensure_hotkeys(app);
}

fn update_tray_tooltip(app: &AppHandle) {
    let hk = app.state::<AppState>().hotkeys.lock().unwrap().clone();
    if let Some(tray) = app.tray_by_id("main-tray") {
        let mut tip = String::from("SnapLite");
        if !hk.capture.is_empty() {
            tip.push_str(&format!(" — {} 截图", hk.capture));
        }
        if !hk.pin.is_empty() {
            tip.push_str(&format!(" · {} 贴图", hk.pin));
        }
        let _ = tray.set_tooltip(Some(tip));
    }
}

/// Opens (or focuses) the settings window. Creation happens on a worker thread: building a WebView2
/// window from the main thread inside a menu/command handler deadlocks.
fn open_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let a = app.clone();
    std::thread::spawn(move || {
        let url = WebviewUrl::App("index.html?mode=settings".into());
        match WebviewWindowBuilder::new(&a, "settings", url)
            .title("SnapLite 设置")
            .inner_size(520.0, 596.0)
            .resizable(false)
            .maximizable(false)
            .center()
            .background_color(tauri::window::Color(244, 245, 247, 255))
            .build()
        {
            Ok(w) => {
                let _ = w.set_focus();
            }
            Err(e) => {
                if let Some(w) = a.get_webview_window("settings") {
                    let _ = w.set_focus();
                } else {
                    eprintln!("[snaplite] open settings failed: {e}");
                }
            }
        }
    });
}

fn action_capture(app: &AppHandle) {
    *CAPTURE_START.lock().unwrap() = Some(Instant::now());
    let a = app.clone();
    std::thread::spawn(move || start_capture(&a));
}

fn action_pin(app: &AppHandle) {
    on_f3(app);
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let capture = MenuItem::with_id(app, "capture", "截图", true, None::<&str>)?;
    let pin = MenuItem::with_id(app, "pin", "贴图剪贴板图片", true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "settings", "设置…", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出 SnapLite", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&capture, &pin, &sep, &settings_item, &sep2, &quit])?;

    TrayIconBuilder::with_id("main-tray")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("SnapLite")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            "capture" => action_capture(app),
            "pin" => action_pin(app),
            "settings" => open_settings(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                action_capture(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn handle_cli_args(app: &AppHandle, args: &[String]) {
    if args.iter().any(|a| a == "--capture") {
        let a = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            start_capture(&a);
        });
    } else if args.iter().any(|a| a == "--pin-clipboard") {
        let a = app.clone();
        std::thread::spawn(move || pin_from_clipboard(&a));
    } else if args.iter().any(|a| a == "--settings") {
        open_settings(app);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    win::enable_dpi_awareness();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            handle_cli_args(app, &args);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            get_monitor,
            get_capture,
            overlay_ready,
            overlay_pending,
            detect_window_at,
            cancel_capture,
            copy_image,
            save_image_as,
            pin_image,
            get_pin_meta,
            get_pin_data,
            set_pin_size,
            copy_pin,
            save_pin_as,
            pin_ready,
            get_settings,
            set_hotkey,
            reset_hotkeys,
            suspend_hotkeys,
            resume_hotkeys,
            choose_save_dir,
            reset_save_dir
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let label = window.label().to_string();
                if label.starts_with("pin-") {
                    window.app_handle().state::<AppState>().pins.lock().unwrap().remove(&label);
                } else if label.starts_with("overlay-") {
                    let app = window.app_handle();
                    // A Destroyed event for a label that already exists again comes from an old window of a
                    // rebuilt overlay pool (monitor layout changed) — ignore it.
                    if app.get_webview_window(&label).is_none() {
                        // An overlay was closed externally (e.g. Alt+F4): end the capture session, hide the
                        // remaining overlays and force the pool to be rebuilt on the next capture.
                        let st = app.state::<AppState>();
                        st.overlay_active.store(false, Ordering::SeqCst);
                        st.overlay_gen.fetch_add(1, Ordering::SeqCst);
                        st.overlay_ready.lock().unwrap().clear();
                        st.overlay_layout.lock().unwrap().clear();
                        for (l, w) in app.webview_windows() {
                            if l.starts_with("overlay-") && l != label {
                                let _ = w.hide();
                            }
                        }
                    }
                } else if label == "settings" {
                    // The settings window may be closed while recording a hotkey (hotkeys suspended):
                    // make sure the desired hotkeys are registered again.
                    ensure_hotkeys(window.app_handle());
                }
            }
        })
        .setup(|app| {
            build_tray(app)?;
            let handle = app.handle();
            let loaded = settings::load(handle);
            *handle.state::<AppState>().settings.lock().unwrap() = loaded;
            init_hotkeys(handle);
            // Pre-create the hidden overlay windows a moment after startup so the first F1 is fast
            // and shows the frozen screenshot immediately (no dark flash).
            let warm = handle.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(500));
                let mons = win::enumerate_monitors();
                match ensure_overlay_windows(&warm, &mons) {
                    Ok(_) => *warm.state::<AppState>().overlay_last_used.lock().unwrap() = Some(Instant::now()),
                    Err(e) => eprintln!("[snaplite] overlay warm-up failed: {e}"),
                }
            });
            // Release the idle warm overlay pool so its WebView2 processes exit when unused.
            let reaper = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(5));
                let st = reaper.state::<AppState>();
                if st.overlay_active.load(Ordering::SeqCst) {
                    continue;
                }
                let idle = st.overlay_last_used.lock().unwrap().map(|t| t.elapsed()).unwrap_or(Duration::ZERO);
                if idle < overlay_idle_release() {
                    continue;
                }
                // Reuse the `capturing` flag so a capture starting right now is not disturbed.
                if st.capturing.swap(true, Ordering::SeqCst) {
                    continue;
                }
                if !st.overlay_active.load(Ordering::SeqCst)
                    && st.overlay_last_used.lock().unwrap().map(|t| t.elapsed()).unwrap_or(Duration::ZERO) >= overlay_idle_release()
                {
                    release_overlay_pool(&reaper);
                }
                st.capturing.store(false, Ordering::SeqCst);
            });
            let args: Vec<String> = std::env::args().collect();
            handle_cli_args(handle, &args);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            if let tauri::RunEvent::ExitRequested { code, api, .. } = event {
                // Keep running in the tray when the last window closes; exit only via app.exit().
                if code.is_none() {
                    api.prevent_exit();
                }
            }
        });
}
