#![cfg_attr(windows, windows_subsystem = "windows")]
//! Khristian Labu portable desktop app.
//!
//! The web app (HTML, JS, JSON corpus, fonts and solfa sheets) is embedded in
//! this exe. The exe hosts it in its own native window using the web engine
//! built into Windows (WebView2 via wry) and serves the embedded files over a
//! private `labu://` scheme. No browser, no local server, and no network are
//! needed to read the songbook. App data (favorites, playlists, settings and
//! the WebView profile) stays in `KhristianLabu-data` beside the exe.

mod assets;
mod bridge;
mod platform;

use std::collections::HashMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tao::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::monitor::MonitorHandle;
use tao::window::{Fullscreen, Icon, Window, WindowBuilder, WindowId};
use wry::{NewWindowResponse, PageLoadEvent, WebContext, WebView, WebViewBuilder};

pub mod embedded {
    include!(concat!(env!("OUT_DIR"), "/embedded.rs"));
}
mod icon {
    include!(concat!(env!("OUT_DIR"), "/icon.rs"));
}

const APP_TITLE: &str = "Khristian Labu";
/// URL scheme used to load app pages inside the webview. wry maps it to
/// `http://labu.localhost` on Windows and keeps `labu://localhost` elsewhere.
const APP_BASE: &str = "labu://localhost";
const WINDOWS_ORIGIN: &str = "http://labu.localhost";
#[cfg(windows)]
const APP_ORIGIN: &str = "http://labu.localhost";
#[cfg(not(windows))]
const APP_ORIGIN: &str = "labu://localhost";

const MAIN_WINDOW_W: f64 = 1360.0;
const MAIN_WINDOW_H: f64 = 900.0;
const MIN_W: f64 = 800.0;
const MIN_H: f64 = 600.0;
const POPUP_W: f64 = 960.0;
const POPUP_H: f64 = 540.0;
const SMOKE_TIMEOUT_SECS: u64 = 90;

#[derive(Debug, PartialEq, Default)]
struct Options {
    smoke_test: bool,
    smoke_output: Option<PathBuf>,
    help: bool,
    version: bool,
}

impl Options {
    fn parse<I: IntoIterator<Item = String>>(args: I) -> Result<Options, String> {
        let mut opts = Options::default();
        let mut it = args.into_iter();
        while let Some(arg) = it.next() {
            match arg.as_str() {
                "--smoke-test" => opts.smoke_test = true,
                "--smoke-output" => {
                    let v = it
                        .next()
                        .ok_or_else(|| "--smoke-output needs a file path".to_string())?;
                    opts.smoke_output = Some(PathBuf::from(v));
                }
                "--help" | "-h" => opts.help = true,
                "--version" => opts.version = true,
                other => return Err(format!("Unknown option: {other}")),
            }
        }
        Ok(opts)
    }
}

fn usage() -> String {
    format!(
        "Khristian Labu {}\n\nUsage:\n  khristian-labu-windows-x64-portable.exe                 Open the app\n  khristian-labu-windows-x64-portable.exe --smoke-test    Run the built-in self test\n  khristian-labu-windows-x64-portable.exe --help          Show this help\n",
        env!("CARGO_PKG_VERSION")
    )
}

enum UserEvent {
    Ipc {
        window_id: WindowId,
        body: String,
    },
    PopupLoaded {
        opener: WindowId,
        popup_id: String,
    },
    Title {
        window_id: WindowId,
        title: String,
    },
    OpenExternal(String),
}

struct AppWindow {
    window: Window,
    webview: WebView,
    custom_id: String,
    opener: Option<WindowId>,
    displays: Vec<bridge::DisplayInfo>,
    current_display: usize,
    displays_json: String,
    fullscreen: bool,
    /// Last logical (CSS pixel) top-left sent for this window.
    logical_xy: (f64, f64),
}

struct App {
    web_context: WebContext,
    proxy: EventLoopProxy<UserEvent>,
    windows: HashMap<WindowId, AppWindow>,
    by_custom_id: HashMap<String, WindowId>,
    smoke_dir: Option<PathBuf>,
    smoke_deadline: Option<Instant>,
    smoke_output: Option<PathBuf>,
    is_smoke: bool,
    protocol_registered: bool,
}

fn app_icon() -> Option<Icon> {
    Icon::from_rgba(icon::RGBA.to_vec(), icon::WIDTH, icon::HEIGHT).ok()
}

fn main() {
    let opts = match Options::parse(std::env::args().skip(1)) {
        Ok(o) => o,
        Err(e) => fail(&format!("{e}\n\n{}", usage())),
    };
    if opts.help {
        platform::info_box(APP_TITLE, &usage());
        return;
    }
    if opts.version {
        platform::info_box(APP_TITLE, &format!("Khristian Labu {}", env!("CARGO_PKG_VERSION")));
        return;
    }
    if !opts.smoke_test && platform::focus_existing_instance() {
        return;
    }

    let data_dir = platform::data_dir();
    let webview_dir = data_dir.join("webview");
    if let Err(e) = std::fs::create_dir_all(&webview_dir) {
        fail(&format!("Cannot create the data folder {}: {e}", webview_dir.display()));
    }
    let smoke_dir = if opts.smoke_test {
        let dir = std::env::temp_dir().join(format!("labu-smoke-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        if let Err(e) = std::fs::create_dir_all(&dir) {
            fail(&format!("Cannot create the smoke test folder: {e}"));
        }
        Some(dir)
    } else {
        None
    };

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let mut main_builder = WindowBuilder::new()
        .with_title(APP_TITLE)
        .with_inner_size(LogicalSize::new(MAIN_WINDOW_W, MAIN_WINDOW_H))
        .with_min_inner_size(LogicalSize::new(MIN_W, MIN_H))
        .with_visible(false);
    if let Some(icon) = app_icon() {
        main_builder = main_builder.with_window_icon(Some(icon));
    }
    let main_window = match main_builder.build(&event_loop) {
        Ok(w) => w,
        Err(e) => fail(&format!("Cannot create the app window: {e}")),
    };
    center_window(&main_window);

    let mut app = App {
        web_context: WebContext::new(Some(webview_dir)),
        proxy,
        windows: HashMap::new(),
        by_custom_id: HashMap::new(),
        smoke_dir,
        smoke_deadline: None,
        smoke_output: opts.smoke_output.clone(),
        is_smoke: opts.smoke_test,
        protocol_registered: false,
    };
    if let Err(e) = app.create_main(main_window) {
        fail(&format!("Cannot open the app window: {e}"));
    }
    if app.is_smoke {
        app.smoke_deadline = Some(Instant::now() + Duration::from_secs(SMOKE_TIMEOUT_SECS));
    }

    event_loop.run(move |event, elwt, control_flow| {
        match app.smoke_deadline {
            Some(deadline) if Instant::now() >= deadline => app.fail_smoke("timeout"),
            _ => {}
        }
        *control_flow = match app.smoke_deadline {
            Some(deadline) => ControlFlow::WaitUntil(deadline),
            None => ControlFlow::Wait,
        };
        match event {
            Event::WindowEvent { window_id, event, .. } => {
                app.on_window_event(window_id, event, control_flow);
            }
            Event::UserEvent(ev) => app.on_user_event(ev, elwt, control_flow),
            _ => {}
        }
    });
}

fn fail(message: &str) -> ! {
    let detail = format!(
        "{message}\n\nKhristian Labu needs the Microsoft Edge WebView2 Runtime. It is included with Windows 11 and up-to-date Windows 10.\nIf it is missing, install it from:\n{}",
        webview2_url()
    );
    platform::error_box(APP_TITLE, &detail);
    #[cfg(windows)]
    {
        platform::open_external(platform::WEBVIEW2_URL);
    }
    std::process::exit(1);
}

#[cfg(windows)]
fn webview2_url() -> &'static str {
    platform::WEBVIEW2_URL
}

#[cfg(not(windows))]
fn webview2_url() -> &'static str {
    "https://developer.microsoft.com/microsoft-edge/webview2/"
}

// ─── Pure helpers ────────────────────────────────────────────────────────────

fn is_app_url(url: &str) -> bool {
    let base = url.split('#').next().unwrap_or(url).trim_end_matches('/');
    base == APP_BASE
        || base == WINDOWS_ORIGIN
        || url.starts_with(&format!("{APP_BASE}/"))
        || url.starts_with(&format!("{WINDOWS_ORIGIN}/"))
}

fn valid_popup_path(path: &str) -> bool {
    path.starts_with('/')
        && !path.starts_with("//")
        && !path.contains('\\')
        && !path.contains('\0')
        && !path.contains("://")
}

fn popup_title(path: &str) -> String {
    let name = path.split(['?', '#']).next().unwrap_or(path);
    match name {
        "/projection.html" => "Projector — Khristian Labu".to_string(),
        "/presenter.html" => "Presenter View — Khristian Labu".to_string(),
        _ => APP_TITLE.to_string(),
    }
}

fn center_window(window: &Window) {
    let Some(mon) = window.primary_monitor().or_else(|| window.current_monitor()) else {
        return;
    };
    let mon_pos = mon.position();
    let mon_size = mon.size();
    let outer = window.outer_size();
    let x = mon_pos.x + ((mon_size.width as i32 - outer.width as i32) / 2).max(0);
    let y = mon_pos.y + ((mon_size.height as i32 - outer.height as i32) / 2).max(0);
    window.set_outer_position(PhysicalPosition::new(x, y));
}

fn displays_for(window: &Window) -> (Vec<bridge::DisplayInfo>, usize) {
    let monitors: Vec<MonitorHandle> = window.available_monitors().collect();
    let primary = window.primary_monitor();
    let current = window.current_monitor();
    let matches = |a: &MonitorHandle, b: &MonitorHandle| a.position() == b.position() && a.size() == b.size();
    if monitors.is_empty() {
        return (Vec::new(), 0);
    }
    let primary_index = primary
        .as_ref()
        .and_then(|pm| monitors.iter().position(|m| matches(pm, m)))
        .unwrap_or(0);
    let desktop_scale = monitors[primary_index].scale_factor();
    let mut list = Vec::with_capacity(monitors.len());
    for (i, m) in monitors.iter().enumerate() {
        let p = m.position();
        let s = m.size();
        let label = m.name().unwrap_or_else(|| format!("Screen {}", i + 1));
        list.push(bridge::DisplayInfo::from_physical(
            (p.x, p.y, s.width, s.height),
            m.scale_factor(),
            desktop_scale,
            i == primary_index,
            label,
        ));
    }
    let current_index = current
        .as_ref()
        .and_then(|cm| monitors.iter().position(|m| matches(cm, m)))
        .unwrap_or(0);
    (list, current_index)
}

fn find_monitor(window: &Window, display: &bridge::DisplayInfo) -> Option<MonitorHandle> {
    window.available_monitors().find(|m| {
        let p = m.position();
        let s = m.size();
        (p.x, p.y, s.width, s.height) == display.physical
    })
}

#[cfg(windows)]
fn choose_save_path(window: &Window, smoke_dir: Option<&Path>, name: &str) -> Option<PathBuf> {
    if let Some(dir) = smoke_dir {
        return Some(dir.join(name));
    }
    rfd::FileDialog::new()
        .set_title("Save file")
        .set_file_name(name)
        .set_parent(window)
        .save_file()
}

#[cfg(not(windows))]
fn choose_save_path(_window: &Window, smoke_dir: Option<&Path>, name: &str) -> Option<PathBuf> {
    if let Some(dir) = smoke_dir {
        return Some(dir.join(name));
    }
    Some(platform::fallback_save_dir().join(name))
}

#[cfg(windows)]
fn build_webview<'a>(builder: WebViewBuilder<'a>, window: &Window) -> wry::Result<WebView> {
    builder.build(window)
}

#[cfg(not(windows))]
fn build_webview<'a>(builder: WebViewBuilder<'a>, window: &Window) -> wry::Result<WebView> {
    use tao::platform::unix::WindowExtUnix;
    use wry::WebViewBuilderExtUnix;
    let vbox = window.default_vbox().expect("tao GTK window has a default vbox");
    builder.build_gtk(vbox)
}

// ─── App ─────────────────────────────────────────────────────────────────────

impl App {
    fn init_script(&self, is_main: bool) -> String {
        let mut script = String::from(bridge::BRIDGE_JS);
        if self.is_smoke && is_main {
            script.push_str("\n");
            script.push_str(bridge::SMOKE_JS);
        }
        script
    }

    fn build_webview(
        &mut self,
        window: &Window,
        custom_id: &str,
        path: &str,
        opener: Option<WindowId>,
    ) -> Result<WebView, String> {
        let init = self.init_script(opener.is_none());
        let register_protocol = cfg!(windows) || !self.protocol_registered;
        let proxy_ipc = self.proxy.clone();
        let proxy_nav = self.proxy.clone();
        let proxy_new = self.proxy.clone();
        let wid_ipc = window.id();
        let wid_title = window.id();
        let mut builder = WebViewBuilder::new_with_web_context(&mut self.web_context)
            .with_initialization_script(init);
        if register_protocol {
            // On Windows wry registers the scheme per webview; on Linux/GTK it
            // is registered once on the shared WebContext and inherited.
            builder = builder.with_custom_protocol("labu".into(), |_id, req| assets::protocol_response(&req));
        }
        builder = builder
            .with_ipc_handler(move |req: wry::http::Request<String>| {
                let _ = proxy_ipc.send_event(UserEvent::Ipc {
                    window_id: wid_ipc,
                    body: req.body().clone(),
                });
            })
            .with_navigation_handler(move |url| {
                if is_app_url(&url) {
                    true
                } else {
                    let _ = proxy_nav.send_event(UserEvent::OpenExternal(url));
                    false
                }
            })
            .with_new_window_req_handler(move |url, _features| {
                if !is_app_url(&url) {
                    let _ = proxy_new.send_event(UserEvent::OpenExternal(url));
                }
                NewWindowResponse::Deny
            })
            .with_download_started_handler(|_url, _path| false)
            .with_clipboard(true)
            .with_background_color((9, 10, 16, 255))
            .with_devtools(cfg!(debug_assertions));
        #[cfg(windows)]
        {
            use wry::WebViewBuilderExtWindows;
            builder = builder.with_browser_accelerator_keys(cfg!(debug_assertions));
        }
        if let Some(opener) = opener {
            let popup_id = custom_id.to_string();
            let proxy_load = self.proxy.clone();
            builder = builder.with_on_page_load_handler(move |event, _url| {
                if matches!(event, PageLoadEvent::Finished) {
                    let _ = proxy_load.send_event(UserEvent::PopupLoaded {
                        opener,
                        popup_id: popup_id.clone(),
                    });
                }
            });
            let proxy_title = self.proxy.clone();
            builder = builder.with_document_title_changed_handler(move |title| {
                let _ = proxy_title.send_event(UserEvent::Title {
                    window_id: wid_title,
                    title,
                });
            });
        }
        builder = builder.with_url(format!("{APP_BASE}{path}"));
        let result = build_webview(builder, window).map_err(|e| e.to_string());
        if result.is_ok() {
            self.protocol_registered = true;
        }
        result
    }

    fn create_main(&mut self, window: Window) -> Result<(), String> {
        let wid = window.id();
        let webview = self.build_webview(&window, "main", "/", None)?;
        let (displays, current_display) = displays_for(&window);
        let payload = bridge::displays_payload(&displays, current_display);
        let displays_json = serde_json::to_string(&payload).unwrap_or_default();
        let app_window = AppWindow {
            window,
            webview,
            custom_id: "main".to_string(),
            opener: None,
            displays,
            current_display,
            displays_json,
            fullscreen: false,
            logical_xy: (0.0, 0.0),
        };
        app_window.window.set_visible(true);
        app_window.window.set_focus();
        self.windows.insert(wid, app_window);
        self.by_custom_id.insert("main".to_string(), wid);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn create_popup(
        &mut self,
        elwt: &EventLoopWindowTarget<UserEvent>,
        opener: WindowId,
        id: String,
        _name: String,
        path: String,
        x: Option<f64>,
        y: Option<f64>,
        w: Option<f64>,
        h: Option<f64>,
    ) {
        if !valid_popup_path(&path) {
            return;
        }
        if let Some(existing) = self.by_custom_id.get(&id).copied() {
            if let Some(win) = self.windows.get(&existing) {
                win.window.set_focus();
            }
            return;
        }
        let Some((displays, current)) = self.windows.get(&opener).map(|w| (w.displays.clone(), w.current_display)) else {
            return;
        };
        let width = w.unwrap_or(POPUP_W).clamp(320.0, 4096.0);
        let height = h.unwrap_or(POPUP_H).clamp(240.0, 4096.0);
        let (lx, ly) = match (x, y) {
            (Some(x), Some(y)) => (x, y),
            _ => {
                let d = displays.get(current).or_else(|| displays.iter().find(|d| d.primary)).or_else(|| displays.first());
                match d {
                    Some(d) => (
                        d.left + ((d.width - width) / 2.0).max(0.0),
                        d.top + ((d.height - height) / 2.0).max(0.0),
                    ),
                    None => (60.0, 40.0),
                }
            }
        };
        let (px, py) = bridge::logical_to_physical(&displays, lx, ly);
        let (pw, ph) = bridge::logical_size_to_physical(&displays, width, height);
        let mut builder = WindowBuilder::new()
            .with_title(popup_title(&path))
            .with_inner_size(PhysicalSize::new(pw.max(200), ph.max(150)))
            .with_position(PhysicalPosition::new(px, py))
            .with_visible(false);
        if let Some(icon) = app_icon() {
            builder = builder.with_window_icon(Some(icon));
        }
        let window = match builder.build(elwt) {
            Ok(win) => win,
            Err(e) => {
                eprintln!("Khristian Labu: cannot create popup window: {e}");
                return;
            }
        };
        let wid = window.id();
        let webview = match self.build_webview(&window, &id, &path, Some(opener)) {
            Ok(wv) => wv,
            Err(e) => {
                eprintln!("Khristian Labu: cannot open popup webview: {e}");
                return;
            }
        };
        let (win_displays, win_current) = displays_for(&window);
        let payload = bridge::displays_payload(&win_displays, win_current);
        let displays_json = serde_json::to_string(&payload).unwrap_or_default();
        let app_window = AppWindow {
            window,
            webview,
            custom_id: id.clone(),
            opener: Some(opener),
            displays: win_displays,
            current_display: win_current,
            displays_json,
            fullscreen: false,
            logical_xy: (lx, ly),
        };
        app_window.window.set_visible(true);
        app_window.window.set_focus();
        self.windows.insert(wid, app_window);
        self.by_custom_id.insert(id, wid);
    }

    fn close_window(&mut self, wid: WindowId, control_flow: &mut ControlFlow) {
        let Some(app_window) = self.windows.remove(&wid) else {
            return;
        };
        self.by_custom_id.remove(&app_window.custom_id);
        let is_main = app_window.custom_id == "main";
        let opener = app_window.opener;
        let popup_id = app_window.custom_id.clone();
        drop(app_window); // closes the native window (and its webview)
        if is_main {
            *control_flow = ControlFlow::Exit;
            return;
        }
        if let Some(opener_wid) = opener {
            if let Some(ow) = self.windows.get(&opener_wid) {
                let _ = ow.webview.evaluate_script(&bridge::popup_event_script(&popup_id, "closed"));
            }
        }
    }

    fn refresh_displays(&mut self, wid: WindowId) {
        let Some(win) = self.windows.get_mut(&wid) else {
            return;
        };
        let (displays, current) = displays_for(&win.window);
        let payload = bridge::displays_payload(&displays, current);
        let json = serde_json::to_string(&payload).unwrap_or_default();
        win.displays = displays;
        win.current_display = current;
        if json != win.displays_json {
            win.displays_json = json;
            let _ = win.webview.evaluate_script(&bridge::push_displays_script(&payload));
        }
    }

    fn on_window_event(&mut self, window_id: WindowId, event: WindowEvent, control_flow: &mut ControlFlow) {
        match event {
            WindowEvent::CloseRequested => self.close_window(window_id, control_flow),
            WindowEvent::Resized(_) | WindowEvent::Moved(_) | WindowEvent::ScaleFactorChanged { .. } => {
                self.refresh_displays(window_id);
            }
            _ => {}
        }
    }

    fn on_user_event(&mut self, ev: UserEvent, elwt: &EventLoopWindowTarget<UserEvent>, control_flow: &mut ControlFlow) {
        match ev {
            UserEvent::OpenExternal(url) => {
                platform::open_external(&url);
            }
            UserEvent::Title { window_id, title } => {
                if let Some(win) = self.windows.get(&window_id) {
                    if win.custom_id != "main" {
                        let t = title.trim();
                        if !t.is_empty() {
                            win.window.set_title(t);
                        }
                    }
                }
            }
            UserEvent::PopupLoaded { opener, popup_id } => {
                if let Some(win) = self.windows.get(&opener) {
                    let _ = win.webview.evaluate_script(&bridge::popup_event_script(&popup_id, "load"));
                }
            }
            UserEvent::Ipc { window_id, body } => self.on_ipc(window_id, body, elwt, control_flow),
        }
    }

    fn on_ipc(
        &mut self,
        wid: WindowId,
        body: String,
        elwt: &EventLoopWindowTarget<UserEvent>,
        control_flow: &mut ControlFlow,
    ) {
        let msg: bridge::Incoming = match serde_json::from_str(&body) {
            Ok(m) => m,
            Err(e) => {
                if self.is_smoke {
                    self.fail_smoke(&format!("Invalid IPC message: {e}: {body}"));
                }
                return;
            }
        };
        match msg {
            bridge::Incoming::SaveFile { id, name, data, .. } => {
                let result = self.save_file(wid, &name, &data);
                self.reply(wid, &id, &result);
            }
            bridge::Incoming::GetDisplays { id } => {
                let payload = match self.windows.get(&wid) {
                    Some(win) => {
                        let (displays, current) = displays_for(&win.window);
                        bridge::displays_payload(&displays, current)
                    }
                    None => json!({ "screens": [], "current": 0 }),
                };
                self.reply(wid, &id, &payload);
            }
            bridge::Incoming::OpenExternal { url } => {
                platform::open_external(&url);
            }
            bridge::Incoming::PopupOpen { id, name, url, x, y, w, h } => {
                self.create_popup(elwt, wid, id, name, url, x, y, w, h);
            }
            bridge::Incoming::PopupMove { id, x, y } => {
                if let Some(wid) = self.by_custom_id.get(&id).copied() {
                    if let Some(win) = self.windows.get_mut(&wid) {
                        let (displays, _) = displays_for(&win.window);
                        let (px, py) = bridge::logical_to_physical(&displays, x, y);
                        win.logical_xy = (x, y);
                        win.window.set_outer_position(PhysicalPosition::new(px, py));
                    }
                }
            }
            bridge::Incoming::PopupResize { id, w, h } => {
                if let Some(wid) = self.by_custom_id.get(&id).copied() {
                    if let Some(win) = self.windows.get_mut(&wid) {
                        let (displays, _) = displays_for(&win.window);
                        let (pw, ph) = bridge::logical_size_to_physical(&displays, w, h);
                        win.window.set_inner_size(PhysicalSize::new(pw.max(200), ph.max(150)));
                    }
                }
            }
            bridge::Incoming::PopupFocus { id } => {
                if let Some(wid) = self.by_custom_id.get(&id).copied() {
                    if let Some(win) = self.windows.get(&wid) {
                        win.window.set_focus();
                    }
                }
            }
            bridge::Incoming::PopupClose { id } => {
                if let Some(wid) = self.by_custom_id.get(&id).copied() {
                    if wid != self.by_custom_id.get("main").copied().unwrap_or(wid) {
                        self.close_window(wid, control_flow);
                    }
                }
            }
            bridge::Incoming::CloseSelf => {
                self.close_window(wid, control_flow);
            }
            bridge::Incoming::SetFullscreen { on, display } => {
                if let Some(win) = self.windows.get_mut(&wid) {
                    if on {
                        let monitor = display
                            .and_then(|i| win.displays.get(i))
                            .and_then(|d| find_monitor(&win.window, d))
                            .or_else(|| win.window.current_monitor());
                        win.window.set_fullscreen(Some(Fullscreen::Borderless(monitor)));
                        win.fullscreen = true;
                    } else {
                        win.window.set_fullscreen(None);
                        win.fullscreen = false;
                    }
                }
            }
            bridge::Incoming::Smoke { ok, payload, .. } => {
                self.finish_smoke(ok, payload);
            }
        }
    }

    fn reply(&self, wid: WindowId, id: &str, payload: &Value) {
        if let Some(win) = self.windows.get(&wid) {
            let _ = win.webview.evaluate_script(&bridge::resolve_script(id, payload));
        }
    }

    fn save_file(&mut self, wid: WindowId, name: &str, data_b64: &str) -> Value {
        let bytes = match bridge::decode_base64(data_b64) {
            Ok(b) => b,
            Err(e) => return json!({ "ok": false, "error": e }),
        };
        let safe = bridge::sanitize_file_name(name);
        let Some(win) = self.windows.get(&wid) else {
            return json!({ "ok": false, "error": "Window is closed" });
        };
        let Some(path) = choose_save_path(&win.window, self.smoke_dir.as_deref(), &safe) else {
            return json!({ "ok": false, "cancelled": true });
        };
        match std::fs::write(&path, &bytes) {
            Ok(()) => json!({ "ok": true, "path": path.display().to_string() }),
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        }
    }

    fn write_smoke_report(&self, report: &Value) {
        let text = serde_json::to_string(report).unwrap_or_else(|_| "{\"ok\":false}".to_string());
        println!("LABU_SMOKE {text}");
        let _ = std::io::stdout().flush();
        if let Some(path) = &self.smoke_output {
            let _ = std::fs::write(path, &text);
        }
    }

    fn finish_smoke(&mut self, js_ok: bool, payload: Value) -> ! {
        let rust_save_ok = match &self.smoke_dir {
            Some(dir) => std::fs::read_to_string(dir.join("smoke-save.txt"))
                .map(|s| s == "hello smoke")
                .unwrap_or(false),
            None => false,
        };
        let origin = payload.get("origin").and_then(|v| v.as_str()).unwrap_or("");
        let origin_ok = origin == APP_ORIGIN;
        let ok = js_ok && rust_save_ok && origin_ok;
        let report = json!({
            "ok": ok,
            "jsOk": js_ok,
            "rustSaveOk": rust_save_ok,
            "originOk": origin_ok,
            "expectedOrigin": APP_ORIGIN,
            "version": env!("CARGO_PKG_VERSION"),
            "os": std::env::consts::OS,
            "checks": payload,
        });
        self.write_smoke_report(&report);
        std::process::exit(if ok { 0 } else { 1 });
    }

    fn fail_smoke(&mut self, message: &str) -> ! {
        let report = json!({ "ok": false, "error": message, "version": env!("CARGO_PKG_VERSION") });
        self.write_smoke_report(&report);
        std::process::exit(2);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parses_cli_options() {
        assert_eq!(Options::parse(args(&[])).unwrap(), Options::default());
        assert_eq!(
            Options::parse(args(&["--smoke-test", "--smoke-output", "C:\\x\\out.json"])).unwrap(),
            Options {
                smoke_test: true,
                smoke_output: Some(PathBuf::from("C:\\x\\out.json")),
                help: false,
                version: false,
            }
        );
        assert!(Options::parse(args(&["--smoke-output"])).is_err());
        assert!(Options::parse(args(&["--bogus"])).is_err());
        assert!(Options::parse(args(&["--help"])).unwrap().help);
    }

    #[test]
    fn recognises_app_urls() {
        assert!(is_app_url("labu://localhost/"));
        assert!(is_app_url("labu://localhost"));
        assert!(is_app_url("labu://localhost/projection.html?x=1#y"));
        assert!(is_app_url("http://labu.localhost/app.js"));
        assert!(!is_app_url("https://example.com/"));
        assert!(!is_app_url("http://labu.localhost.evil.com/"));
        assert!(!is_app_url("labu://localhost.evil.com/"));
        assert!(!is_app_url("file:///C:/x"));
    }

    #[test]
    fn validates_popup_paths() {
        assert!(valid_popup_path("/presenter.html"));
        assert!(valid_popup_path("/projection.html?v=2#x"));
        assert!(!valid_popup_path("presenter.html"));
        assert!(!valid_popup_path("//evil.com/x"));
        assert!(!valid_popup_path("/a\\b"));
        assert!(!valid_popup_path("http://labu.localhost/presenter.html"));
        assert!(!valid_popup_path("/a\0b"));
    }

    #[test]
    fn popup_titles_match_pages() {
        assert_eq!(popup_title("/projection.html"), "Projector — Khristian Labu");
        assert_eq!(popup_title("/presenter.html?x=1"), "Presenter View — Khristian Labu");
        assert_eq!(popup_title("/other.html"), APP_TITLE);
    }
}
