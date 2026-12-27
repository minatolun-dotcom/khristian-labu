//! Bridge between the injected JavaScript (`bridge.js` / `smoke.js`) and the
//! native shell: IPC message shapes, monitor geometry, file-save helpers and
//! the JavaScript snippets used to reply.

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const BRIDGE_JS: &str = include_str!("bridge.js");
pub const SMOKE_JS: &str = include_str!("smoke.js");

#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "camelCase")]
pub enum Incoming {
    SaveFile {
        id: String,
        name: String,
        #[serde(default)]
        #[allow(dead_code)]
        mime: String,
        data: String,
    },
    GetDisplays {
        id: String,
    },
    OpenExternal {
        url: String,
    },
    PopupOpen {
        id: String,
        #[serde(default)]
        name: String,
        url: String,
        #[serde(default)]
        x: Option<f64>,
        #[serde(default)]
        y: Option<f64>,
        #[serde(default)]
        w: Option<f64>,
        #[serde(default)]
        h: Option<f64>,
    },
    PopupMove {
        id: String,
        x: f64,
        y: f64,
    },
    PopupResize {
        id: String,
        w: f64,
        h: f64,
    },
    PopupFocus {
        id: String,
    },
    PopupClose {
        id: String,
    },
    CloseSelf,
    SetFullscreen {
        on: bool,
        #[serde(default)]
        display: Option<usize>,
    },
    Smoke {
        #[allow(dead_code)]
        id: String,
        ok: bool,
        #[serde(default)]
        payload: Value,
    },
}

/// One monitor in CSS-pixel (logical) coordinates. `physical` is kept for
/// matching the monitor back to tao's `MonitorHandle` and is not sent to JS.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
    pub avail_left: f64,
    pub avail_top: f64,
    pub avail_width: f64,
    pub avail_height: f64,
    pub scale_factor: f64,
    pub primary: bool,
    pub label: String,
    #[serde(skip)]
    pub physical: (i32, i32, u32, u32),
}

impl DisplayInfo {
    /// `scale_factor` is the monitor's own scale (reported to JS); logical
    /// screen coordinates use one `desktop_scale` (the primary monitor's
    /// scale) for every monitor, so the logical rectangles never overlap.
    pub fn from_physical(
        physical: (i32, i32, u32, u32),
        scale_factor: f64,
        desktop_scale: f64,
        primary: bool,
        label: String,
    ) -> Self {
        let scale = if scale_factor.is_finite() && scale_factor > 0.0 { scale_factor } else { 1.0 };
        let desktop = if desktop_scale.is_finite() && desktop_scale > 0.0 { desktop_scale } else { 1.0 };
        let (px, py, pw, ph) = physical;
        let left = px as f64 / desktop;
        let top = py as f64 / desktop;
        let width = pw as f64 / desktop;
        let height = ph as f64 / desktop;
        Self {
            left,
            top,
            width,
            height,
            avail_left: left,
            avail_top: top,
            avail_width: width,
            avail_height: height,
            scale_factor: scale,
            primary,
            label,
            physical,
        }
    }
}

/// Logical screen coordinates use the primary monitor's scale for the whole
/// virtual desktop (the same way browser screen coordinates are expressed).
pub fn desktop_scale(displays: &[DisplayInfo]) -> f64 {
    displays
        .iter()
        .find(|d| d.primary)
        .or_else(|| displays.first())
        .map(|d| d.scale_factor)
        .unwrap_or(1.0)
}

/// Convert a logical (CSS pixel) point to physical pixels.
pub fn logical_to_physical(displays: &[DisplayInfo], x: f64, y: f64) -> (i32, i32) {
    let scale = desktop_scale(displays);
    ((x * scale).round() as i32, (y * scale).round() as i32)
}

/// Convert a logical size to physical pixels.
pub fn logical_size_to_physical(displays: &[DisplayInfo], w: f64, h: f64) -> (u32, u32) {
    let scale = desktop_scale(displays);
    let pw = (w * scale).round().max(1.0) as u32;
    let ph = (h * scale).round().max(1.0) as u32;
    (pw, ph)
}

pub fn displays_payload(displays: &[DisplayInfo], current: usize) -> Value {
    json!({
        "screens": displays.iter().enumerate().map(|(i, d)| {
            let mut v = serde_json::to_value(d).unwrap_or(Value::Null);
            if let Some(obj) = v.as_object_mut() {
                obj.insert("index".into(), json!(i));
            }
            v
        }).collect::<Vec<_>>(),
        "current": current,
    })
}

pub fn sanitize_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                ' '
            } else {
                c
            }
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches(|c: char| c == '.' || c == ' ').trim();
    let out: String = trimmed.chars().take(120).collect();
    if out.is_empty() {
        "file".to_string()
    } else {
        out
    }
}

pub fn decode_base64(data: &str) -> Result<Vec<u8>, String> {
    let cleaned: String = data.chars().filter(|c| !c.is_whitespace()).collect();
    STANDARD
        .decode(cleaned.as_bytes())
        .map_err(|e| format!("invalid file data: {e}"))
}

pub fn js_string(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string())
}

pub fn resolve_script(id: &str, payload: &Value) -> String {
    format!(
        "window.__labuNative&&window.__labuNative.resolve({},{});",
        js_string(id),
        serde_json::to_string(payload).unwrap_or_else(|_| "null".to_string())
    )
}

pub fn popup_event_script(id: &str, event: &str) -> String {
    format!(
        "window.__labuNative&&window.__labuNative.popup({},{});",
        js_string(id),
        js_string(event)
    )
}

pub fn push_displays_script(payload: &Value) -> String {
    format!(
        "window.__labuNative&&window.__labuNative.displays({});",
        serde_json::to_string(payload).unwrap_or_else(|_| "null".to_string())
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_commands() {
        let cases = [
            (r#"{"cmd":"saveFile","id":"r1","name":"a.png","mime":"image/png","data":"AQID"}"#, "save"),
            (r#"{"cmd":"getDisplays","id":"r2"}"#, "displays"),
            (r#"{"cmd":"openExternal","url":"https://example.com"}"#, "external"),
            (r#"{"cmd":"popupOpen","id":"p1","name":"labu_projector","url":"/projection.html","x":10,"y":20,"w":640,"h":360}"#, "popupOpen"),
            (r#"{"cmd":"popupMove","id":"p1","x":1.5,"y":2.5}"#, "move"),
            (r#"{"cmd":"popupResize","id":"p1","w":800,"h":600}"#, "resize"),
            (r#"{"cmd":"popupFocus","id":"p1"}"#, "focus"),
            (r#"{"cmd":"popupClose","id":"p1"}"#, "close"),
            (r#"{"cmd":"closeSelf"}"#, "self"),
            (r#"{"cmd":"setFullscreen","on":true,"display":1}"#, "fullscreen"),
            (r#"{"cmd":"setFullscreen","on":false}"#, "fullscreenOff"),
            (r#"{"cmd":"smoke","id":"smoke","ok":true,"payload":{"a":1}}"#, "smoke"),
        ];
        for (raw, label) in cases {
            let parsed: Result<Incoming, _> = serde_json::from_str(raw);
            assert!(parsed.is_ok(), "{label} failed to parse: {parsed:?}");
        }
        match serde_json::from_str::<Incoming>(r#"{"cmd":"popupOpen","id":"p1","url":"/presenter.html"}"#).unwrap() {
            Incoming::PopupOpen { name, x, y, w, h, .. } => {
                assert_eq!(name, "");
                assert_eq!((x, y, w, h), (None, None, None, None));
            }
            other => panic!("unexpected {other:?}"),
        }
        match serde_json::from_str::<Incoming>(r#"{"cmd":"setFullscreen","on":false}"#).unwrap() {
            Incoming::SetFullscreen { on: false, display: None } => {}
            other => panic!("unexpected {other:?}"),
        }
        assert!(serde_json::from_str::<Incoming>(r#"{"cmd":"nope"}"#).is_err());
    }

    #[test]
    fn sanitizes_file_names() {
        assert_eq!(sanitize_file_name("song-1.png"), "song-1.png");
        assert_eq!(sanitize_file_name("  ..No. 12 - Jesu..png  "), "No. 12 - Jesu..png");
        assert_eq!(sanitize_file_name("a/b\\c:d*e?f\"g<h>i|j.txt"), "a b c d e f g h i j.txt");
        assert_eq!(sanitize_file_name("bad\nname\u{0007}.txt"), "bad name .txt");
        assert_eq!(sanitize_file_name(""), "file");
        assert_eq!(sanitize_file_name("..."), "file");
        assert_eq!(sanitize_file_name("   "), "file");
        let long = "x".repeat(300);
        assert_eq!(sanitize_file_name(&long).chars().count(), 120);
    }

    #[test]
    fn decodes_and_rejects_base64() {
        assert_eq!(decode_base64("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(decode_base64("aGVs\nbG8=").unwrap(), b"hello");
        assert!(decode_base64("@@@not-base64@@@").is_err());
    }

    #[test]
    fn converts_logical_coordinates_across_monitors() {
        // Primary monitor at 100%: logical space equals physical pixels.
        let displays = vec![
            DisplayInfo::from_physical((0, 0, 1920, 1080), 1.0, 1.0, true, "Left".into()),
            DisplayInfo::from_physical((1920, 0, 2560, 1440), 2.0, 1.0, false, "Right".into()),
        ];
        assert_eq!((displays[1].left, displays[1].top, displays[1].width, displays[1].height), (1920.0, 0.0, 2560.0, 1440.0));
        assert_eq!(displays[1].scale_factor, 2.0);
        assert_eq!(logical_to_physical(&displays, 100.0, 200.0), (100, 200));
        assert_eq!(logical_to_physical(&displays, 2000.0, 100.0), (2000, 100));
        assert_eq!(logical_size_to_physical(&displays, 2560.0, 1440.0), (2560, 1440));

        // Primary monitor at 200%: every logical coordinate is halved.
        let hidpi = vec![
            DisplayInfo::from_physical((0, 0, 3840, 2160), 2.0, 2.0, true, "Laptop".into()),
            DisplayInfo::from_physical((3840, 0, 1920, 1080), 1.0, 2.0, false, "Projector".into()),
        ];
        assert_eq!((hidpi[0].width, hidpi[0].height), (1920.0, 1080.0));
        assert_eq!((hidpi[1].left, hidpi[1].top, hidpi[1].width, hidpi[1].height), (1920.0, 0.0, 960.0, 540.0));
        assert_eq!(logical_to_physical(&hidpi, 100.0, 200.0), (200, 400));
        assert_eq!(logical_to_physical(&hidpi, 2020.0, 100.0), (4040, 200));
        assert_eq!(logical_size_to_physical(&hidpi, 960.0, 540.0), (1920, 1080));
        assert_eq!(logical_to_physical(&[], 10.0, 20.0), (10, 20));
    }

    #[test]
    fn displays_payload_has_index_and_hides_physical() {
        let displays = vec![DisplayInfo::from_physical((0, 0, 1280, 800), 1.0, 1.0, true, "Main".into())];
        let payload = displays_payload(&displays, 0);
        let screen = &payload["screens"][0];
        assert_eq!(screen["index"], 0);
        assert_eq!(screen["label"], "Main");
        assert_eq!(screen["availWidth"], 1280.0);
        assert_eq!(screen["scaleFactor"], 1.0);
        assert!(screen.get("physical").is_none());
        assert_eq!(payload["current"], 0);
    }

    #[test]
    fn builds_js_snippets() {
        let s = resolve_script("r1", &json!({"ok": true, "path": "C:\\a\\b\"c.txt"}));
        assert!(s.starts_with("window.__labuNative&&window.__labuNative.resolve(\"r1\","));
        assert!(s.contains(r#"C:\\a\\b\"c.txt"#));
        assert!(s.ends_with(");"));
        assert_eq!(
            popup_event_script("p1", "load"),
            "window.__labuNative&&window.__labuNative.popup(\"p1\",\"load\");"
        );
        assert_eq!(js_string("a\"b"), "\"a\\\"b\"");
    }
}
