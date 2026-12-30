//! Persistent user settings (`settings.json` in the app config dir) and runtime hotkey state.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub const DEFAULT_CAPTURE_KEY: &str = "F1";
pub const DEFAULT_PIN_KEY: &str = "F3";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    /// Desired hotkeys (accelerator strings understood by tauri-plugin-global-shortcut, e.g. "F1", "Ctrl+Alt+S").
    pub hotkey_capture: String,
    pub hotkey_pin: String,
    /// Directory for "Save as"; empty means the system Pictures folder.
    pub save_dir: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            hotkey_capture: DEFAULT_CAPTURE_KEY.into(),
            hotkey_pin: DEFAULT_PIN_KEY.into(),
            save_dir: String::new(),
        }
    }
}

impl Settings {
    pub fn normalize(&mut self) {
        self.hotkey_capture = self.hotkey_capture.trim().to_string();
        self.hotkey_pin = self.hotkey_pin.trim().to_string();
        self.save_dir = self.save_dir.trim().to_string();
        if self.hotkey_capture.is_empty() {
            self.hotkey_capture = DEFAULT_CAPTURE_KEY.into();
        }
        if self.hotkey_pin.is_empty() {
            self.hotkey_pin = DEFAULT_PIN_KEY.into();
        }
    }
}

/// What is actually registered right now (may be a fallback key if the desired one was taken).
#[derive(Clone, Debug, Default)]
pub struct ActiveHotkeys {
    pub capture: String,
    pub capture_fallback: bool,
    pub pin: String,
    pub pin_fallback: bool,
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
    let Some(path) = settings_path(app) else { return Settings::default() };
    match std::fs::read_to_string(&path) {
        Ok(text) => match serde_json::from_str::<Settings>(&text) {
            Ok(mut s) => {
                s.normalize();
                s
            }
            Err(e) => {
                eprintln!("[snaplite] settings.json is invalid, using defaults: {e}");
                Settings::default()
            }
        },
        Err(_) => Settings::default(),
    }
}

pub fn save(app: &AppHandle, s: &Settings) -> Result<(), String> {
    let path = settings_path(app).ok_or("cannot resolve app config dir")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    std::fs::write(&path, body).map_err(|e| e.to_string())
}
