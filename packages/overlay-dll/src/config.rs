use serde::Deserialize;
use std::fs;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayConfig {
    #[serde(default = "default_credits_text")]
    pub credits_text: String,
    #[serde(default = "default_splash_seconds")]
    pub splash_seconds: f32,
    #[serde(default = "default_true")]
    pub show_corner_watermark: bool,
}

fn default_credits_text() -> String {
    "Việt hóa bởi HOKAVH".to_string()
}

fn default_splash_seconds() -> f32 {
    4.5
}

fn default_true() -> bool {
    true
}

impl Default for OverlayConfig {
    fn default() -> Self {
        Self {
            credits_text: default_credits_text(),
            splash_seconds: default_splash_seconds(),
            show_corner_watermark: true,
        }
    }
}

pub fn load_overlay_config() -> OverlayConfig {
    let Ok(mut exe_path) = std::env::current_exe() else {
        return OverlayConfig::default();
    };
    exe_path.pop();
    let cfg_path = exe_path.join("hokavh_overlay.json");
    let Ok(raw) = fs::read_to_string(cfg_path) else {
        return OverlayConfig::default();
    };
    serde_json::from_str::<OverlayConfig>(&raw).unwrap_or_default()
}

pub fn to_wide_null(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}
