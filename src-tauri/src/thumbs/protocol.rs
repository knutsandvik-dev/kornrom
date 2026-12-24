//! Egendefinert URI-protokoll `thumb://localhost/<fil-id>` (Windows: `http://thumb.localhost/<id>`).
//!
//! Frontend bruker bare fil-ID-er, aldri stier. Backend slår opp stien i katalogen,
//! så kun filer under registrerte rotmapper kan leses.

use std::sync::Arc;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{AppHandle, Manager, Runtime, UriSchemeResponder};

use super::ensure;
use crate::library::{db, lock, LibraryState};

pub fn handle<R: Runtime>(app: &AppHandle<R>, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let Some(state) = app.try_state::<LibraryState>() else {
        responder.respond(empty(StatusCode::SERVICE_UNAVAILABLE));
        return;
    };
    let Some(id) = parse_id(request.uri().path()) else {
        responder.respond(empty(StatusCode::BAD_REQUEST));
        return;
    };
    let location = {
        let conn = state.lock_db();
        db::file_location(&conn, id)
    };
    let location = match location {
        Ok(Some(loc)) => loc,
        Ok(None) => {
            responder.respond(empty(StatusCode::NOT_FOUND));
            return;
        }
        Err(e) => {
            eprintln!("Miniatyr: databasefeil for fil {id}: {e}");
            responder.respond(empty(StatusCode::INTERNAL_SERVER_ERROR));
            return;
        }
    };

    let origin = request
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .and_then(allowed_origin)
        .map(str::to_owned);
    let db_conn = Arc::clone(&state.db);
    let cache_dir = state.cache_dir.clone();
    state.interactive_pool.spawn(move || {
        // Trinn 13: redigert miniatyr hvis den finnes og er oppdatert.
        let edited_pending = match crate::edited_thumbs::lookup(&cache_dir, &location) {
            crate::edited_thumbs::Lookup::Found(bytes) => {
                responder.respond(no_store(bytes, origin.as_deref()));
                return;
            }
            crate::edited_thumbs::Lookup::Stale => true,
            crate::edited_thumbs::Lookup::NotEdited => false,
        };
        let response = match ensure(&cache_dir, &location.abs_path, location.size, location.mtime, location.kind) {
            Ok(result) => {
                if let Some(meta) = result.meta.as_ref() {
                    let conn = lock(&db_conn);
                    if let Err(e) = db::set_thumb_ok(&conn, location.id, Some(meta)) {
                        eprintln!("Miniatyr: kunne ikke lagre metadata: {e}");
                    }
                }
                if edited_pending { no_store(result.jpeg, origin.as_deref()) } else { jpeg(result.jpeg, origin.as_deref()) }
            }
            Err(e) if e.is_missing() => empty(StatusCode::NOT_FOUND),
            Err(e) => {
                eprintln!("Miniatyr feilet for {}: {e}", location.abs_path.display());
                let conn = lock(&db_conn);
                let _ = db::set_thumb_failed(&conn, location.id);
                empty(StatusCode::INTERNAL_SERVER_ERROR)
            }
        };
        responder.respond(response);
    });
}

fn parse_id(path: &str) -> Option<i64> {
    path.trim_start_matches('/').split('/').next()?.parse().ok()
}

fn allowed_origin(origin: &str) -> Option<&str> {
    match origin {
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost" => Some(origin),
        #[cfg(debug_assertions)]
        "http://localhost:1420" => Some(origin),
        _ => None,
    }
}

fn jpeg(body: Vec<u8>, origin: Option<&str>) -> Response<Vec<u8>> {
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        // URL-en inneholder ?v=<mtime>, så innholdet for en gitt URL endres aldri.
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable");
    if let Some(o) = origin {
        builder = builder.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, o);
    }
    builder
        .body(body)
        .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR))
}

fn empty(status: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = status;
    response
}

#[cfg(test)]
mod tests {
    use super::{allowed_origin, parse_id};

    #[test]
    fn ids() {
        assert_eq!(parse_id("/42"), Some(42));
        assert_eq!(parse_id("42"), Some(42));
        assert_eq!(parse_id("/abc"), None);
        assert_eq!(parse_id("/"), None);
    }

    #[test]
    fn cors_allowlist() {
        assert_eq!(allowed_origin("tauri://localhost"), Some("tauri://localhost"));
        assert_eq!(allowed_origin("http://tauri.localhost"), Some("http://tauri.localhost"));
        assert_eq!(allowed_origin("https://tauri.localhost"), Some("https://tauri.localhost"));
        assert_eq!(allowed_origin("https://evil.example"), None);
    }
}

/// Redigerte bilder: miniatyren kan endres uten at URL-en endres – ikke la WebView bufre den.
fn no_store(body: Vec<u8>, origin: Option<&str>) -> Response<Vec<u8>> {
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "no-store");
    if let Some(o) = origin {
        builder = builder.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, o);
    }
    builder
        .body(body)
        .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR))
}
