//! Embedded web app files served through wry's custom `labu` protocol.
//! No TCP socket is opened; the shell answers every request from memory.

use std::borrow::Cow;

use wry::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use wry::http::{Request, Response, StatusCode};

#[derive(Debug, PartialEq)]
pub enum Asset {
    Found {
        path: &'static str,
        body: &'static [u8],
        mime: &'static str,
    },
    BadRequest,
    NotFound,
}

pub fn resolve(raw_path: &str) -> Asset {
    let decoded = match percent_decode(raw_path) {
        Some(path) => path,
        None => return Asset::BadRequest,
    };
    let trimmed = decoded.trim_start_matches('/');
    if decoded.contains('\0')
        || decoded.contains('\\')
        || trimmed.split('/').any(|seg| seg == ".." || seg == ".")
    {
        return Asset::NotFound;
    }
    let key = if trimmed.is_empty() {
        "index.html"
    } else {
        trimmed
    };
    match crate::embedded::FILES.binary_search_by(|probe| probe.0.cmp(key)) {
        Ok(idx) => {
            let (path, body, mime) = crate::embedded::FILES[idx];
            Asset::Found { path, body, mime }
        }
        Err(_) => Asset::NotFound,
    }
}

pub fn to_response(asset: Asset) -> Response<Cow<'static, [u8]>> {
    match asset {
        Asset::Found { body, mime, .. } => Response::builder()
            .status(StatusCode::OK)
            .header(CONTENT_TYPE, mime)
            .header(CACHE_CONTROL, "no-cache")
            .header("X-Content-Type-Options", "nosniff")
            .body(Cow::Borrowed(body))
            .expect("valid asset response"),
        Asset::BadRequest => {
            text_response(StatusCode::BAD_REQUEST, "Bad Request")
        }
        Asset::NotFound => text_response(StatusCode::NOT_FOUND, "Not Found"),
    }
}

fn text_response(status: StatusCode, body: &'static str) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "text/plain; charset=utf-8")
        .header("X-Content-Type-Options", "nosniff")
        .body(Cow::Borrowed(body.as_bytes()))
        .expect("valid text response")
}

pub fn protocol_response(req: &Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    to_response(resolve(req.uri().path()))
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

#[cfg(test)]
mod tests {
    use super::*;

    fn found_path(raw: &str) -> Option<&'static str> {
        match resolve(raw) {
            Asset::Found { path, .. } => Some(path),
            _ => None,
        }
    }

    #[test]
    fn root_serves_index_html() {
        let asset = resolve("/");
        match asset {
            Asset::Found { path, mime, body } => {
                assert_eq!(path, "index.html");
                assert_eq!(mime, "text/html; charset=utf-8");
                let text = String::from_utf8_lossy(body);
                assert!(text.contains("Khristian Labu"));
            }
            other => panic!("expected index.html, got {other:?}"),
        }
    }

    #[test]
    fn serves_known_assets() {
        assert_eq!(found_path("/app.js"), Some("app.js"));
        assert_eq!(found_path("/assets/fonts/inter-400.woff2"), Some("assets/fonts/inter-400.woff2"));
        assert_eq!(found_path("/%61pp.js"), Some("app.js"));
        assert_eq!(found_path("/songs.json.gzip"), Some("songs.json.gzip"));
    }

    #[test]
    fn rejects_bad_paths() {
        assert_eq!(resolve("/nope.txt"), Asset::NotFound);
        assert_eq!(resolve("/../Cargo.toml"), Asset::NotFound);
        assert_eq!(resolve("/%2e%2e/Cargo.toml"), Asset::NotFound);
        assert_eq!(resolve("/assets/./app.js"), Asset::NotFound);
        assert_eq!(resolve("/assets\\app.js"), Asset::NotFound);
        assert_eq!(resolve("/%00"), Asset::NotFound);
        assert_eq!(resolve("/%zz"), Asset::BadRequest);
        assert_eq!(resolve("/%2"), Asset::BadRequest);
    }

    #[test]
    fn responses_have_status_and_headers() {
        let ok = to_response(resolve("/app.js"));
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(ok.headers().get(CONTENT_TYPE).unwrap(), "text/javascript; charset=utf-8");
        let missing = to_response(resolve("/missing"));
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
        let bad = to_response(resolve("/%zz"));
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
    }

    #[test]
    fn protocol_response_uses_uri_path() {
        let req = Request::builder()
            .uri("labu://localhost/version.json")
            .body(Vec::new())
            .unwrap();
        let res = protocol_response(&req);
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers().get(CONTENT_TYPE).unwrap(), "application/json; charset=utf-8");
        assert!(String::from_utf8_lossy(res.body()).contains("\"version\""));
    }
}
