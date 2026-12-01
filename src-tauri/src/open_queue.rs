//! 모든 "열기" 요청의 단일 경로 (SPEC §8.1).
//!
//! 입력원: argv, macOS Opened, Windows 두 번째 실행, 대화상자, 드롭.
//! - OS·대화상자에서 받은 경로는 **일회성 요청 ID**에 묶어 Rust가 보관한다. JS는 경로가 아니라 ID로만
//!   `open_doc`을 부를 수 있으므로, 루트 밖 파일 열기(=루트 전환) 권한은 이 경로에만 있다.
//! - 전달은 정확히 한 번: UI 준비 전 요청은 `app_ready` 응답으로, 준비 후 요청은 `open://request` 이벤트로.
//!   준비 상태 전환과 초기 대기열 인출은 같은 임계 구역에서 수행한다 (`commands::app_ready`).

use crate::state::AppState;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequest {
    pub request_id: u64,
    /// 표시용 파일 이름 (경로 전체는 JS에 주지 않는다)
    pub name: String,
    /// 폴더 열기 요청이면 true (JS는 open_folder를 부른다)
    pub folder: bool,
}

pub fn push(app: &AppHandle, path: PathBuf) {
    let state = app.state::<AppState>();
    let (req, ready) = {
        let mut inner = state.0.lock().unwrap();
        let req = inner.grant_open(path);
        if !inner.ui_ready {
            inner.pending_opens.push(req.clone());
        }
        (req, inner.ui_ready)
    };
    if ready {
        let _ = app.emit_to("main", "open://request", req);
        focus_main(app);
    }
}

/// 실행 인수 처리. 첫 인수(실행 파일)는 건너뛴다. `cwd`는 Windows 두 번째 실행의 상대 경로 해석용.
pub fn push_args<I: IntoIterator<Item = String>>(app: &AppHandle, args: I, cwd: Option<&Path>) {
    for arg in args.into_iter().skip(1) {
        if arg.starts_with('-') {
            continue;
        }
        let p = PathBuf::from(&arg);
        let p = match (p.is_absolute(), cwd) {
            (false, Some(c)) => c.join(p),
            _ => p,
        };
        push(app, p);
    }
}

pub fn focus_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}
