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

    let db_conn = Arc::clone(&state.db);
    let cache_dir = state.cache_dir.clone();
    state.interactive_pool.spawn(move || {
        // Trinn 13: redigert miniatyr hvis den finnes og er oppdatert.
        let edited_pending = match crate::edited_thumbs::lookup(&cache_dir, &location) {
            crate::edited_thumbs::Lookup::Found(bytes) => {
                responder.respond(no_store(bytes));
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
                if edited_pending { no_store(result.jpeg) } else { jpeg(result.jpeg) }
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

fn jpeg(body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        // URL-en inneholder ?v=<mtime>, så innholdet for en gitt URL endres aldri.
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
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
    use super::parse_id;

    #[test]
    fn ids() {
        assert_eq!(parse_id("/42"), Some(42));
        assert_eq!(parse_id("42"), Some(42));
        assert_eq!(parse_id("/abc"), None);
        assert_eq!(parse_id("/"), None);
    }
}

/// Redigerte bilder: miniatyren kan endres uten at URL-en endres – ikke la WebView bufre den.
fn no_store(body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(body)
        .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR))
}
