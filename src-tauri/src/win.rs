//! Windows-specific helpers: DPI awareness, monitor enumeration, GDI screen capture,
//! z-order window detection (for auto-selecting a window under the cursor) and small Win32 bits.

use std::ffi::c_void;

use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, POINT, RECT, TRUE};
use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows_sys::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, EnumDisplayMonitors, GetDC,
    GetMonitorInfoW, MonitorFromPoint, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, CAPTUREBLT,
    DIB_RGB_COLORS, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST, SRCCOPY,
};
use windows_sys::Win32::UI::HiDpi::{
    GetDpiForMonitor, SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    MDT_EFFECTIVE_DPI,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, EnumChildWindows, EnumWindows, GetClassNameW, GetCursorPos, GetForegroundWindow,
    GetWindowLongW, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow,
    ShowWindowAsync, GWL_EXSTYLE, SW_HIDE, SW_SHOW, SW_SHOWNOACTIVATE, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    WS_EX_TRANSPARENT,
};
use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId};

const WDA_EXCLUDEFROMCAPTURE: u32 = 0x11;

/// Opt the process into per-monitor DPI awareness v2 so every coordinate we deal with
/// (monitor rects, cursor, window rects, webview window bounds) is in physical pixels.
pub fn enable_dpi_awareness() {
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
    pub fn intersect(&self, o: &Rect) -> Option<Rect> {
        let x1 = self.x.max(o.x);
        let y1 = self.y.max(o.y);
        let x2 = (self.x + self.w).min(o.x + o.w);
        let y2 = (self.y + self.h).min(o.y + o.h);
        if x2 > x1 && y2 > y1 {
            Some(Rect { x: x1, y: y1, w: x2 - x1, h: y2 - y1 })
        } else {
            None
        }
    }
}

#[derive(Clone, Debug)]
pub struct Monitor {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub scale: f64,
}

/// All display monitors in physical pixels, ordered left-to-right / top-to-bottom.
pub fn enumerate_monitors() -> Vec<Monitor> {
    let mut out: Vec<Monitor> = Vec::new();
    unsafe {
        EnumDisplayMonitors(
            std::ptr::null_mut(),
            std::ptr::null(),
            Some(enum_monitor_proc),
            &mut out as *mut _ as LPARAM,
        );
    }
    out.sort_by_key(|m| (m.x, m.y));
    out
}

unsafe extern "system" fn enum_monitor_proc(hmon: HMONITOR, _hdc: HDC, _clip: *mut RECT, lparam: LPARAM) -> BOOL {
    let out = &mut *(lparam as *mut Vec<Monitor>);
    let mut mi: MONITORINFOEXW = std::mem::zeroed();
    mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
    if GetMonitorInfoW(hmon, &mut mi as *mut _ as *mut MONITORINFO) == 0 {
        return TRUE;
    }
    let mut dx: u32 = 96;
    let mut dy: u32 = 96;
    if GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dx, &mut dy) != 0 {
        dx = 96;
    }
    let r = mi.monitorInfo.rcMonitor;
    out.push(Monitor {
        x: r.left,
        y: r.top,
        w: r.right - r.left,
        h: r.bottom - r.top,
        scale: dx as f64 / 96.0,
    });
    TRUE
}

/// Work area (screen minus taskbar) of the monitor nearest to the given physical point.
pub fn work_area_at(x: i32, y: i32) -> Rect {
    unsafe {
        let hmon = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST);
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(hmon, &mut mi) != 0 {
            let r = mi.rcWork;
            return Rect { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top };
        }
    }
    Rect { x: 0, y: 0, w: 1280, h: 800 }
}

pub fn cursor_pos() -> (i32, i32) {
    let mut p = POINT { x: 0, y: 0 };
    unsafe {
        GetCursorPos(&mut p);
    }
    (p.x, p.y)
}

/// Keep one of our own windows out of any screen capture (including our own BitBlt).
pub unsafe fn exclude_from_capture(hwnd: *mut c_void) {
    use windows_sys::Win32::UI::WindowsAndMessaging::SetWindowDisplayAffinity;
    SetWindowDisplayAffinity(hwnd as HWND, WDA_EXCLUDEFROMCAPTURE);
}

/// Non-blocking ShowWindow: posting is instant, while the synchronous variant used by tao blocks
/// for ~20-45 ms per hidden WebView2 window (it would make a three-monitor reveal take ~90 ms).
pub unsafe fn show_window_async(hwnd: *mut c_void, activate: bool) {
    ShowWindowAsync(hwnd as HWND, if activate { SW_SHOW } else { SW_SHOWNOACTIVATE });
}

pub unsafe fn hide_window_async(hwnd: *mut c_void) {
    ShowWindowAsync(hwnd as HWND, SW_HIDE);
}

pub unsafe fn is_window_visible(hwnd: *mut c_void) -> bool {
    IsWindowVisible(hwnd as HWND) != 0
}

/// Brings a just-shown window to the foreground. Tries SetForegroundWindow first and, when the
/// foreground lock refuses it, attaches to the foreground thread's input queue and retries.
pub unsafe fn activate_window(hwnd: *mut c_void) {
    let h = hwnd as HWND;
    if GetForegroundWindow() == h {
        return;
    }
    if SetForegroundWindow(h) != 0 {
        return;
    }
    let fg = GetForegroundWindow();
    let fg_tid = if fg.is_null() { 0 } else { GetWindowThreadProcessId(fg, std::ptr::null_mut()) };
    let cur_tid = GetCurrentThreadId();
    if fg_tid != 0 && fg_tid != cur_tid {
        AttachThreadInput(cur_tid, fg_tid, 1);
        BringWindowToTop(h);
        SetForegroundWindow(h);
        AttachThreadInput(cur_tid, fg_tid, 0);
    } else {
        BringWindowToTop(h);
    }
}

/// Copy a screen rectangle (physical pixels, virtual-screen coordinates) into a top-down RGBA buffer.
pub fn capture_rect(x: i32, y: i32, w: i32, h: i32) -> Result<Vec<u8>, String> {
    if w <= 0 || h <= 0 {
        return Err("empty capture rect".into());
    }
    unsafe {
        let screen_dc = GetDC(std::ptr::null_mut());
        if screen_dc.is_null() {
            return Err("GetDC failed".into());
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = w;
        bmi.bmiHeader.biHeight = -h; // top-down DIB
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = 0; // BI_RGB

        let mut bits: *mut c_void = std::ptr::null_mut();
        let bmp = CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0);
        if bmp.is_null() || bits.is_null() {
            DeleteDC(mem_dc);
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            return Err("CreateDIBSection failed".into());
        }
        let old = SelectObject(mem_dc, bmp);
        let ok = BitBlt(mem_dc, 0, 0, w, h, screen_dc, x, y, SRCCOPY | CAPTUREBLT);
        SelectObject(mem_dc, old);

        let mut out = Vec::new();
        if ok != 0 {
            let n = w as usize * h as usize;
            let src = std::slice::from_raw_parts(bits as *const u8, n * 4);
            out.resize(n * 4, 255);
            for i in 0..n {
                // BGRA -> RGBA
                out[i * 4] = src[i * 4 + 2];
                out[i * 4 + 1] = src[i * 4 + 1];
                out[i * 4 + 2] = src[i * 4];
                out[i * 4 + 3] = 255;
            }
        }
        DeleteObject(bmp);
        DeleteDC(mem_dc);
        ReleaseDC(std::ptr::null_mut(), screen_dc);
        if ok == 0 {
            return Err("BitBlt failed".into());
        }
        Ok(out)
    }
}

fn window_rect(hwnd: HWND) -> Option<Rect> {
    unsafe {
        let mut r: RECT = std::mem::zeroed();
        let hr = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            &mut r as *mut _ as *mut c_void,
            std::mem::size_of::<RECT>() as u32,
        );
        if hr != 0 && GetWindowRect(hwnd, &mut r) == 0 {
            return None;
        }
        let (w, h) = (r.right - r.left, r.bottom - r.top);
        if w <= 0 || h <= 0 {
            return None;
        }
        Some(Rect { x: r.left, y: r.top, w, h })
    }
}

fn class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 256];
    let n = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    if n <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..n as usize])
}

fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked: u32 = 0;
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            &mut cloaked as *mut _ as *mut c_void,
            std::mem::size_of::<u32>() as u32,
        )
    };
    hr == 0 && cloaked != 0
}

unsafe extern "system" fn collect_window(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let out = &mut *(lparam as *mut Vec<HWND>);
    out.push(hwnd);
    TRUE
}

/// Find the visible window (or child control) under a physical screen point.
/// Top-level windows are scanned in z-order so popups, pinned images and floating panels win.
pub fn detect_window_at(px: i32, py: i32) -> Option<Rect> {
    let pid = unsafe { GetCurrentProcessId() };
    let mut wins: Vec<HWND> = Vec::new();
    unsafe {
        EnumWindows(Some(collect_window), &mut wins as *mut _ as LPARAM);
    }

    let mut found: Option<(HWND, Rect)> = None;
    for &hwnd in &wins {
        unsafe {
            if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                continue;
            }
            let mut wpid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut wpid);
            if wpid == pid {
                continue;
            }
            if is_cloaked(hwnd) {
                continue;
            }
            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            if ex & WS_EX_TRANSPARENT != 0 {
                continue;
            }
            let cls = class_name(hwnd);
            if matches!(cls.as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd") {
                continue;
            }
            // tool windows (palettes, tooltips, IME helpers) are skipped unless they are popup menus
            if ex & WS_EX_TOOLWINDOW != 0 && ex & WS_EX_APPWINDOW == 0 && cls != "#32768" {
                continue;
            }
            let Some(rect) = window_rect(hwnd) else { continue };
            if rect.contains(px, py) {
                found = Some((hwnd, rect));
                break;
            }
        }
    }
    let (top_hwnd, top_rect) = found?;

    // Clamp to the monitor that contains the point.
    let monitors = enumerate_monitors();
    let mon_rect = monitors
        .iter()
        .find(|m| px >= m.x && px < m.x + m.w && py >= m.y && py < m.y + m.h)
        .map(|m| Rect { x: m.x, y: m.y, w: m.w, h: m.h });
    let clamp = |r: Rect| -> Option<Rect> { match &mon_rect { Some(m) => r.intersect(m), None => Some(r) } };
    let top_rect = clamp(top_rect)?;

    // Drill into child controls: pick the smallest visible child containing the point.
    let mut children: Vec<HWND> = Vec::new();
    unsafe {
        EnumChildWindows(top_hwnd, Some(collect_window), &mut children as *mut _ as LPARAM);
    }
    let mut best: Option<Rect> = None;
    for c in children {
        unsafe {
            if IsWindowVisible(c) == 0 || is_cloaked(c) {
                continue;
            }
            let Some(cr) = window_rect(c) else { continue };
            if cr.w < 16 || cr.h < 10 {
                continue;
            }
            if !(px >= cr.x && px < cr.x + cr.w && py >= cr.y && py < cr.y + cr.h) {
                continue;
            }
            let Some(cr) = cr.intersect(&top_rect) else { continue };
            if best.map_or(true, |b| (cr.w as i64 * cr.h as i64) < (b.w as i64 * b.h as i64)) {
                best = Some(cr);
            }
        }
    }
    Some(best.unwrap_or(top_rect))
}

/// Local date/time as "YYYYMMDD_HHMMSS" for auto file names.
pub fn timestamp() -> String {
    use windows_sys::Win32::Foundation::SYSTEMTIME;
    use windows_sys::Win32::System::SystemInformation::GetLocalTime;
    let mut st: SYSTEMTIME = unsafe { std::mem::zeroed() };
    unsafe { GetLocalTime(&mut st) };
    format!(
        "{:04}{:02}{:02}_{:02}{:02}{:02}",
        st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond
    )
}
