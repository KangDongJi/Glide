//! `mdlocal` 프로토콜: 워크스페이스 안의 이미지 파일만 읽기 전용으로 제공한다 (SPEC §2.4).
//! URL 경로 형식: `/<grant>/<루트 기준 상대 경로>`

use crate::paths::{image_mime, resolve_existing};
use crate::state::AppState;
use percent_encoding::percent_decode_str;
use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext};

pub fn handle<R: Runtime>(ctx: UriSchemeContext<'_, R>, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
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

    let state = ctx.app_handle().state::<AppState>();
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

fn deny(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(status).body(Vec::new()).unwrap()
}
