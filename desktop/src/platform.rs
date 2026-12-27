//! Small platform helpers: data folder, message boxes, opening web links,
//! and single-instance focus on Windows.

use std::path::PathBuf;
#[cfg(not(windows))]
use std::process::{Command, Stdio};

#[cfg(windows)]
pub const WEBVIEW2_URL: &str = "https://developer.microsoft.com/microsoft-edge/webview2/";

/// Only web and mail links may be handed to the operating system.
pub fn is_safe_external_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:")
        || lower.starts_with("tel:")
}

pub fn open_external(url: &str) -> bool {
    if !is_safe_external_url(url) {
        return false;
    }
    #[cfg(windows)]
    {
        win::shell_open(url)
    }
    #[cfg(not(windows))]
    {
        Command::new("xdg-open")
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .is_ok()
    }
}

/// Portable data folder beside the exe, with a per-user fallback when the exe
/// sits in a read-only place.
pub fn data_dir() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let portable = dir.join("KhristianLabu-data");
            if std::fs::create_dir_all(&portable).is_ok() {
                return portable;
            }
        }
    }
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .unwrap_or_else(std::env::temp_dir);
    let fallback = base.join("KhristianLabu");
    let _ = std::fs::create_dir_all(&fallback);
    fallback
}

/// Save destination used on non-Windows development builds (Windows uses a
/// native Save As dialog).
#[cfg(not(windows))]
pub fn fallback_save_dir() -> PathBuf {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    let downloads = home.join("Downloads");
    if downloads.is_dir() {
        downloads
    } else {
        std::env::temp_dir()
    }
}

pub fn error_box(title: &str, message: &str) {
    #[cfg(windows)]
    {
        win::message_box(title, message, 0x0000_0010);
    }
    #[cfg(not(windows))]
    {
        eprintln!("{title}: {message}");
    }
}

pub fn info_box(title: &str, message: &str) {
    #[cfg(windows)]
    {
        win::message_box(title, message, 0x0000_0040);
    }
    #[cfg(not(windows))]
    {
        println!("{title}\n\n{message}");
    }
}

/// On Windows, if another copy is running, restore and focus its main window.
/// Returns true when this process should exit.
pub fn focus_existing_instance() -> bool {
    #[cfg(windows)]
    {
        win::focus_existing()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(windows)]
mod win {
    use std::ffi::c_void;

    type Handle = *mut c_void;

    #[derive(Clone, Copy)]
    struct FocusCtx {
        own: *const u16,
        own_len: usize,
        found: bool,
    }

    fn same_exe_path(path: &[u16], own: &[u16]) -> bool {
        if path.len() != own.len() {
            return false;
        }
        path.iter().zip(own).all(|(a, b)| {
            let lower = |c: u16| if (b'A' as u16..=b'Z' as u16).contains(&c) { c + 32 } else { c };
            lower(*a) == lower(*b)
        })
    }

    unsafe extern "system" fn enum_focus(hwnd: Handle, lparam: isize) -> i32 {
        const SW_RESTORE: i32 = 9;
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        let ctx = &mut *(lparam as *mut FocusCtx);
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let mut pid: u32 = 0;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if pid == 0 {
            return 1;
        }
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if process.is_null() {
            return 1;
        }
        let mut buf = [0u16; 32768];
        let mut len = buf.len() as u32;
        let ok = unsafe { QueryFullProcessImageNameW(process, 0, buf.as_mut_ptr(), &mut len) };
        unsafe { CloseHandle(process) };
        if ok == 0 {
            return 1;
        }
        let own = unsafe { std::slice::from_raw_parts(ctx.own, ctx.own_len) };
        if same_exe_path(&buf[..len as usize], own) {
            unsafe {
                ShowWindow(hwnd, SW_RESTORE);
                SetForegroundWindow(hwnd);
            }
            ctx.found = true;
            return 0;
        }
        1
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(attrs: *mut c_void, owner: i32, name: *const u16) -> Handle;
        fn GetLastError() -> u32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn QueryFullProcessImageNameW(handle: Handle, flags: u32, buf: *mut u16, len: *mut u32) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(hwnd: *mut c_void, text: *const u16, caption: *const u16, utype: u32) -> i32;
        fn EnumWindows(proc: unsafe extern "system" fn(Handle, isize) -> i32, lparam: isize) -> i32;
        fn GetWindowThreadProcessId(hwnd: Handle, pid: *mut u32) -> u32;
        fn IsWindowVisible(hwnd: Handle) -> i32;
        fn ShowWindow(hwnd: *mut c_void, cmd: i32) -> i32;
        fn SetForegroundWindow(hwnd: *mut c_void) -> i32;
    }

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            op: *const u16,
            file: *const u16,
            params: *const u16,
            dir: *const u16,
            show: i32,
        ) -> *mut c_void;
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn message_box(title: &str, message: &str, flags: u32) {
        let text = wide(message);
        let caption = wide(title);
        unsafe {
            MessageBoxW(std::ptr::null_mut(), text.as_ptr(), caption.as_ptr(), flags);
        }
    }

    pub fn shell_open(url: &str) -> bool {
        const SW_SHOWNORMAL: i32 = 1;
        let op = wide("open");
        let file = wide(url);
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        result as isize > 32
    }

    pub fn focus_existing() -> bool {
        const ERROR_ALREADY_EXISTS: u32 = 183;
        let name = wide("Local\\KhristianLabuDesktop");
        let mutex = unsafe { CreateMutexW(std::ptr::null_mut(), 0, name.as_ptr()) };
        let err = unsafe { GetLastError() };
        if mutex.is_null() || err != ERROR_ALREADY_EXISTS {
            return false; // first instance; keep the mutex handle for the process lifetime
        }
        // Restore any visible top-level window of a process running this same exe
        // (the title changes with the open song, so a title match is not enough).
        let own: Vec<u16> = std::env::current_exe()
            .map(|p| p.to_string_lossy().encode_utf16().collect())
            .unwrap_or_default();
        if !own.is_empty() {
            let mut ctx = FocusCtx { own: own.as_ptr(), own_len: own.len(), found: false };
            unsafe { EnumWindows(enum_focus, &mut ctx as *mut FocusCtx as isize) };
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_url_filter() {
        assert!(is_safe_external_url("https://example.com/a?b=1"));
        assert!(is_safe_external_url("http://example.com"));
        assert!(is_safe_external_url("HTTPS://EXAMPLE.COM"));
        assert!(is_safe_external_url("mailto:someone@example.com"));
        assert!(is_safe_external_url("tel:+123"));
        assert!(!is_safe_external_url("file:///C:/Windows/System32/calc.exe"));
        assert!(!is_safe_external_url("javascript:alert(1)"));
        assert!(!is_safe_external_url("about:blank"));
        assert!(!is_safe_external_url("data:text/html,hi"));
        assert!(!is_safe_external_url(""));
        assert!(!is_safe_external_url("labu://localhost/index.html"));
    }
}
