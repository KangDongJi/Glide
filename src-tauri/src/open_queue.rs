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
    push_with_root(app, path, None);
}

pub fn push_with_root(app: &AppHandle, path: PathBuf, root: Option<PathBuf>) {
    let state = app.state::<AppState>();
    let (req, ready) = {
        let mut inner = state.0.lock().unwrap();
        let req = inner.grant_open_with_root(path, root);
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

#[derive(Debug, PartialEq, Eq)]
pub struct ParsedArgs {
    pub root: Option<PathBuf>,
    pub targets: Vec<PathBuf>,
}

fn resolve_arg_path(raw: &str, cwd: Option<&Path>) -> PathBuf {
    let p = PathBuf::from(raw);
    match (p.is_absolute(), cwd) {
        (false, Some(c)) => c.join(p),
        _ => p,
    }
}

/// CLI 인수 해석: `md-viewer [파일|폴더] [--root <dir>]` (SPEC §8.2, §10 P3a+).
/// 첫 인수(실행 파일)는 건너뛴다. `--root`의 다음 토큰은 루트 폴더로만 쓰고 열기 대상으로 삼지 않는다.
pub fn parse_args<I: IntoIterator<Item = String>>(args: I, cwd: Option<&Path>) -> ParsedArgs {
    let mut root = None;
    let mut targets = Vec::new();
    let mut iter = args.into_iter().skip(1);
    let mut positional_only = false;
    while let Some(arg) = iter.next() {
        if !positional_only {
            if arg == "--" {
                positional_only = true;
                continue;
            }
            if arg == "--root" {
                if let Some(dir) = iter.next() {
                    if !dir.is_empty() {
                        root = Some(resolve_arg_path(&dir, cwd));
                    }
                }
                continue;
            }
            if let Some(dir) = arg.strip_prefix("--root=") {
                if !dir.is_empty() {
                    root = Some(resolve_arg_path(dir, cwd));
                }
                continue;
            }
            if arg.starts_with('-') {
                continue;
            }
        }
        targets.push(resolve_arg_path(&arg, cwd));
    }
    ParsedArgs { root, targets }
}

/// 실행 인수 처리. `cwd`는 Windows 두 번째 실행의 상대 경로 해석용.
pub fn push_args<I: IntoIterator<Item = String>>(app: &AppHandle, args: I, cwd: Option<&Path>) {
    let parsed = parse_args(args, cwd);
    match (parsed.root, parsed.targets.is_empty()) {
        (Some(root), true) => {
            // 대상 파일 없이 `--root <dir>`만 주어지면 폴더 열기 요청으로 등록한다.
            push_with_root(app, root, None);
        }
        (root, false) => {
            for target in parsed.targets {
                push_with_root(app, target, root.clone());
            }
        }
        (None, true) => {}
    }
}

pub fn focus_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(list: &[&str]) -> Vec<String> {
        list.iter().map(|x| (*x).to_string()).collect()
    }

    #[test]
    fn parses_root_flag_before_and_after_target() {
        let p1 = parse_args(s(&["md-viewer", "--root", "/ws", "/ws/docs/a.md"]), None);
        assert_eq!(p1.root, Some(PathBuf::from("/ws")));
        assert_eq!(p1.targets, vec![PathBuf::from("/ws/docs/a.md")]);

        let p2 = parse_args(s(&["md-viewer", "/ws/docs/a.md", "--root", "/ws"]), None);
        assert_eq!(p2.root, Some(PathBuf::from("/ws")));
        assert_eq!(p2.targets, vec![PathBuf::from("/ws/docs/a.md")]);

        let p3 = parse_args(s(&["md-viewer", "--root=/ws", "docs/a.md"]), Some(Path::new("/ws")));
        assert_eq!(p3.root, Some(PathBuf::from("/ws")));
        assert_eq!(p3.targets, vec![PathBuf::from("/ws/docs/a.md")]);
    }

    #[test]
    fn root_only_does_not_become_document_target() {
        let p = parse_args(s(&["md-viewer", "--root", "/ws"]), None);
        assert_eq!(p.root, Some(PathBuf::from("/ws")));
        assert!(p.targets.is_empty());
    }

    #[test]
    fn ignores_unknown_flags_and_handles_dangling_root() {
        let p = parse_args(s(&["md-viewer", "-psn_0_1234", "/ws/a.md", "--root"]), None);
        assert_eq!(p.root, None);
        assert_eq!(p.targets, vec![PathBuf::from("/ws/a.md")]);
    }
}
