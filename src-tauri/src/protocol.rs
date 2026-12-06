//! `mdlocal` 프로토콜: 워크스페이스 안의 이미지 파일만 읽기 전용으로 제공한다 (SPEC §2.4).
//! URL 경로 형식: `/<grant>/<루트 기준 상대 경로>`
//! 원격 이미지(사용자가 허용한 문서만): `/r-<grant>/<docId>/<퍼센트 인코딩한 원격 URL>` → Rust 프록시(remote.rs)

use crate::paths::{image_mime, resolve_existing};
use crate::state::AppState;
use percent_encoding::percent_decode_str;
use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::{AppHandle, Manager, Runtime};

/// 로컬 이미지 최대 크기 (50MB). 비정상 대용량 파일로 인한 메모리 폭주를 방지한다.
const MAX_LOCAL_IMAGE_BYTES: u64 = 50 * 1024 * 1024;

/// 블로킹 함수: 원격 이미지는 네트워크를 쓰므로 비동기 프로토콜 등록에서 별도 스레드로 부른다.
pub fn handle<R: Runtime>(app: &AppHandle<R>, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    if req.method() != Method::GET {
        return deny(StatusCode::METHOD_NOT_ALLOWED);
    }
    let raw_path = req.uri().path().trim_start_matches('/');
    let Some((grant, rel_enc)) = raw_path.split_once('/') else {
        return deny(StatusCode::NOT_FOUND);
    };
    // 퍼센트 디코딩은 정확히 한 번
    let Ok(rel) = percent_decode_str(rel_enc).decode_utf8() else {
        return deny(StatusCode::BAD_REQUEST);
    };

    let state = app.state::<AppState>();
    if let Some(g) = grant.strip_prefix("r-") {
        return remote_image(&state, g, &rel);
    }
    let root = {
        let inner = state.0.lock().unwrap();
        match &inner.root {
            Some(r) if inner.grant == grant => r.clone(),
            _ => return deny(StatusCode::FORBIDDEN),
        }
    };

    let path = match resolve_existing(&root, &root, &rel) {
        Ok(p) => p,
        Err(crate::paths::PathDenied::NotFound) => return deny(StatusCode::NOT_FOUND),
        Err(_) => return deny(StatusCode::FORBIDDEN),
    };
    let Some(mime) = image_mime(&path) else {
        return deny(StatusCode::FORBIDDEN);
    };
    let Ok(meta) = std::fs::metadata(&path) else {
        return deny(StatusCode::NOT_FOUND);
    };
    if meta.len() > MAX_LOCAL_IMAGE_BYTES {
        return deny(StatusCode::PAYLOAD_TOO_LARGE);
    }
    match std::fs::read(&path) {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header("X-Content-Type-Options", "nosniff")
            // SVG가 문서로 열려도 스크립트가 실행되지 않게 한다
            .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
            .header(header::CACHE_CONTROL, "no-store")
            .body(bytes)
            .unwrap(),
        Err(_) => deny(StatusCode::NOT_FOUND),
    }
}

fn remote_image(state: &AppState, grant: &str, rel: &str) -> Response<Vec<u8>> {
    let Some((doc_id, url)) = rel.split_once('/') else { return deny(StatusCode::NOT_FOUND) };
    let Ok(doc_id) = doc_id.parse::<u64>() else { return deny(StatusCode::NOT_FOUND) };
    {
        let inner = state.0.lock().unwrap();
        let allowed = inner.root.is_some() && inner.grant == grant && inner.docs.get(&doc_id).is_some_and(|d| d.allow_remote);
        if !allowed {
            return deny(StatusCode::FORBIDDEN);
        }
    }
    match crate::remote::fetch_image(url) {
        Ok((mime, bytes)) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header("X-Content-Type-Options", "nosniff")
            .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
            // 같은 문서를 다시 그릴 때(외부 변경 등) 다시 받지 않도록 WebView 캐시에 짧게 둔다
            .header(header::CACHE_CONTROL, "private, max-age=300")
            .body(bytes)
            .unwrap(),
        Err(crate::remote::RemoteError::Blocked | crate::remote::RemoteError::BadUrl) => deny(StatusCode::FORBIDDEN),
        Err(crate::remote::RemoteError::NotImage) => deny(StatusCode::UNSUPPORTED_MEDIA_TYPE),
        Err(crate::remote::RemoteError::TooLarge) => deny(StatusCode::PAYLOAD_TOO_LARGE),
        Err(_) => deny(StatusCode::BAD_GATEWAY),
    }
}

fn deny(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(status).body(Vec::new()).unwrap()
}
