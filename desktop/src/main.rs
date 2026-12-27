#![cfg_attr(windows, windows_subsystem = "windows")]
//! Khristian Labu portable desktop app.
//!
//! The web app (HTML, JS, JSON corpus, fonts and solfa sheets) is embedded in
//! this exe. On launch the exe serves those files on 127.0.0.1 and opens the
//! app in its own browser window with a private profile stored next to the exe.
//! No install, no account, and no network are needed to read the songbook.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::process::Child;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

mod embedded {
    include!(concat!(env!("OUT_DIR"), "/embedded.rs"));
}

const DEFAULT_PORT: u16 = 47823;
// Fallback when the app runs in the user's normal browser (no tracked window):
// stop the helper after 6 hours without a request.
const BROWSER_IDLE_EXIT_SECS: u64 = 6 * 60 * 60;
// Safety net for the app window: never keep serving after 24 hours of silence.
const TRACKED_IDLE_EXIT_SECS: u64 = 24 * 60 * 60;

static LAST_REQUEST: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Window,
    Browser,
    ServerOnly,
}

#[cfg_attr(not(windows), allow(dead_code))]
enum Launch {
    Window(Child),
    Browser,
    None,
}

fn main() {
    let mut port: Option<u16> = None;
    let mut no_open = false;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--no-open" => no_open = true,
            "--port" => {
                port = args.next().and_then(|v| v.parse::<u16>().ok());
                if port.is_none() {
                    fail("--port needs a number from 1 to 65535");
                }
            }
            "--help" | "-h" => {
                print_help();
                return;
            }
            _ => {}
        }
    }

    let (listener, url) = match port {
        Some(p) => match TcpListener::bind(("127.0.0.1", p)) {
            Ok(l) => (l, format!("http://127.0.0.1:{p}/")),
            Err(e) => fail(&format!("Cannot listen on port {p}: {e}")),
        },
        None => match TcpListener::bind(("127.0.0.1", DEFAULT_PORT)) {
            Ok(l) => (l, format!("http://127.0.0.1:{DEFAULT_PORT}/")),
            Err(_) => {
                // Another copy of the app already serves the songbook.
                if is_running(DEFAULT_PORT) {
                    if !no_open {
                        open_window(&format!("http://127.0.0.1:{DEFAULT_PORT}/"));
                    }
                    return;
                }
                match TcpListener::bind(("127.0.0.1", 0)) {
                    Ok(l) => {
                        let p = l.local_addr().map(|a| a.port()).unwrap_or(DEFAULT_PORT);
                        (l, format!("http://127.0.0.1:{p}/"))
                    }
                    Err(e) => fail(&format!("Cannot start the local server: {e}")),
                }
            }
        },
    };

    let _ = listener.set_nonblocking(true);
    LAST_REQUEST.store(now_secs(), Ordering::Relaxed);
    println!(
        "Khristian Labu {} is running at {url}",
        env!("CARGO_PKG_VERSION")
    );
    println!("Close the app window to quit.");

    let (mut mode, mut child) = if no_open {
        (Mode::ServerOnly, None)
    } else {
        match launch_app(&url) {
            Launch::Window(c) => (Mode::Window, Some(c)),
            Launch::Browser => (Mode::Browser, None),
            Launch::None => (Mode::ServerOnly, None),
        }
    };
    let launched_at = Instant::now();
    let mut next_check = Instant::now();

    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                LAST_REQUEST.store(now_secs(), Ordering::Relaxed);
                std::thread::spawn(move || handle_connection(stream));
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => std::thread::sleep(Duration::from_millis(50)),
        }

        if Instant::now() >= next_check {
            next_check = Instant::now() + Duration::from_secs(1);
            let idle = now_secs().saturating_sub(LAST_REQUEST.load(Ordering::Relaxed));
            if let Some(c) = child.as_mut() {
                match c.try_wait() {
                    Ok(Some(_)) => {
                        child = None;
                        if launched_at.elapsed() < Duration::from_secs(3) {
                            // The browser handed the URL to a profile that was already open.
                            mode = Mode::Browser;
                        } else {
                            // The app window closed.
                            break;
                        }
                    }
                    Ok(None) => {}
                    Err(_) => {
                        child = None;
                        mode = Mode::Browser;
                    }
                }
            }
            let idle_exit = (mode == Mode::Browser && idle >= BROWSER_IDLE_EXIT_SECS)
                || (mode == Mode::Window && idle >= TRACKED_IDLE_EXIT_SECS);
            if idle_exit {
                break;
            }
        }
    }
}

fn request_header(req: &[u8], name: &str) -> Option<String> {
    let text = String::from_utf8_lossy(req);
    let mut lines = text.split("\r\n");
    lines.next()?; // request line
    for line in lines {
        if line.is_empty() {
            break;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        if key.eq_ignore_ascii_case(name) {
            return Some(value.trim().to_ascii_lowercase());
        }
    }
    None
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn print_help() {
    println!("Khristian Labu for Windows (portable)");
    println!();
    println!("Usage:");
    println!("  khristian-labu-windows-x64-portable.exe              Start the app and open its window");
    println!("  khristian-labu-windows-x64-portable.exe --no-open    Start the local server only");
    println!("  khristian-labu-windows-x64-portable.exe --port 47823 Use a chosen port");
}

fn fail(message: &str) -> ! {
    eprintln!("Khristian Labu: {message}");
    std::process::exit(1);
}

// ─── Browser launch ──────────────────────────────────────────────────────────

#[cfg(windows)]
fn launch_app(url: &str) -> Launch {
    if let Some(exe) = find_browser() {
        if let Some(child) = spawn_app_window(&exe, url) {
            return Launch::Window(child);
        }
    }
    if start_default_browser(url) {
        Launch::Browser
    } else {
        Launch::None
    }
}

#[cfg(not(windows))]
fn launch_app(url: &str) -> Launch {
    use std::process::{Command, Stdio};
    match Command::new("xdg-open")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(_) => Launch::Browser,
        Err(_) => Launch::None,
    }
}

fn open_window(url: &str) {
    #[cfg(windows)]
    {
        if let Some(exe) = find_browser() {
            if spawn_app_window(&exe, url).is_some() {
                return;
            }
        }
        let _ = start_default_browser(url);
    }
    #[cfg(not(windows))]
    {
        let _ = launch_app(url);
    }
}

#[cfg(windows)]
fn find_browser() -> Option<std::path::PathBuf> {
    use std::path::PathBuf;
    let bases: Vec<PathBuf> = ["ProgramFiles(x86)", "ProgramFiles", "ProgramW6432", "LOCALAPPDATA"]
        .iter()
        .filter_map(|var| std::env::var(var).ok())
        .map(PathBuf::from)
        .collect();
    for rel in [
        r"Microsoft\Edge\Application\msedge.exe",
        r"Google\Chrome\Application\chrome.exe",
    ] {
        for base in &bases {
            let candidate = base.join(rel);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(windows)]
fn profile_dir() -> std::path::PathBuf {
    use std::path::PathBuf;
    // Portable data lives next to the exe so favorites, playlists and settings
    // move with the exe and never touch a normal browser profile.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let portable = dir.join("KhristianLabu-data").join("profile");
            if std::fs::create_dir_all(&portable).is_ok() {
                return portable;
            }
        }
    }
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let fallback = base.join("KhristianLabu").join("profile");
    let _ = std::fs::create_dir_all(&fallback);
    fallback
}

#[cfg(windows)]
fn spawn_app_window(exe: &std::path::Path, url: &str) -> Option<Child> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let profile = profile_dir();
    Command::new(exe)
        .arg(format!("--app={url}"))
        .arg(format!("--user-data-dir={}", profile.display()))
        .arg("--window-size=1360,900")
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg("--disable-background-mode")
        .arg("--disable-features=msEdgeStartupBoost")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .ok()
}

#[cfg(windows)]
fn start_default_browser(url: &str) -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    Command::new("cmd")
        .args(["/C", "start", "", url])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000)
        .spawn()
        .is_ok()
}

// ─── Local server ────────────────────────────────────────────────────────────

fn is_running(port: u16) -> bool {
    let addr: SocketAddr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(400)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1500)));
    let req = format!(
        "GET /version.json HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 512];
    let n = stream.read(&mut buf).unwrap_or(0);
    let text = String::from_utf8_lossy(&buf[..n]);
    text.starts_with("HTTP/1.1 200") && text.contains("application/json")
}

fn handle_connection(mut stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let mut buf = [0u8; 4096];
    let mut req = Vec::with_capacity(1024);
    while req.len() < 16384 {
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                req.extend_from_slice(&buf[..n]);
                if req.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    if req.is_empty() {
        return;
    }

    let line_end = req.iter().position(|&b| b == b'\n').unwrap_or(req.len());
    let line = String::from_utf8_lossy(&req[..line_end]);
    let line = line.trim_end_matches('\r');
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");
    let head_only = method == "HEAD";
    if method != "GET" && method != "HEAD" {
        respond(
            &mut stream,
            405,
            "Method Not Allowed",
            "text/plain; charset=utf-8",
            b"Method Not Allowed",
            false,
        );
        return;
    }

    // Only answer requests addressed to this local server. This blocks DNS
    // rebinding from a website that resolves its own host name to 127.0.0.1.
    let port = stream.local_addr().map(|addr| addr.port()).unwrap_or(0);
    let host = request_header(&req, "host").unwrap_or_default();
    let allowed_host = host == "127.0.0.1"
        || host == "localhost"
        || host == format!("127.0.0.1:{port}")
        || host == format!("localhost:{port}");
    if !allowed_host {
        respond(
            &mut stream,
            403,
            "Forbidden",
            "text/plain; charset=utf-8",
            b"Forbidden",
            head_only,
        );
        return;
    }

    let raw_path = target
        .split(|c| c == '?' || c == '#')
        .next()
        .unwrap_or("/");
    let decoded = match percent_decode(raw_path) {
        Some(path) => path,
        None => {
            respond(
                &mut stream,
                400,
                "Bad Request",
                "text/plain; charset=utf-8",
                b"Bad Request",
                head_only,
            );
            return;
        }
    };
    let trimmed = decoded.trim_start_matches('/');
    if decoded.contains('\0')
        || decoded.contains('\\')
        || trimmed.split('/').any(|seg| seg == ".." || seg == ".")
    {
        respond(
            &mut stream,
            404,
            "Not Found",
            "text/plain; charset=utf-8",
            b"Not Found",
            head_only,
        );
        return;
    }
    let key = if trimmed.is_empty() {
        "index.html"
    } else {
        trimmed
    };

    let entry = embedded::FILES
        .binary_search_by(|probe| probe.0.cmp(key))
        .ok()
        .map(|idx| &embedded::FILES[idx]);
    match entry {
        Some((_, body, mime)) => respond(&mut stream, 200, "OK", mime, body, head_only),
        None => respond(
            &mut stream,
            404,
            "Not Found",
            "text/plain; charset=utf-8",
            b"Not Found",
            head_only,
        ),
    }
}

fn respond(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    content_type: &str,
    body: &[u8],
    head_only: bool,
) {
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-cache\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    if !head_only {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_value(bytes[i + 1])?;
            let lo = hex_value(bytes[i + 2])?;
            out.push(hi * 16 + lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}
