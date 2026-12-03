//! 외부 편집기 열기 (SPEC §14.3).

use crate::{commands::CmdError, paths, state::AppState};
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

const PATH_SEGMENT: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'~');

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Editor {
    Vscode,
    Cursor,
    Zed,
    System,
}

#[tauri::command]
pub async fn open_in_editor(doc_id: u64, line: usize, editor: Editor, app: AppHandle) -> Result<(), CmdError> {
    tauri::async_runtime::spawn_blocking(move || {
        // AppState 락은 경로·줄 수만 복사한 뒤 즉시 해제하고 I/O와 외부 프로세스 실행을 수행한다.
        let (root, doc_path, max_line) = {
            let state = app.state::<AppState>();
            let guard = state.0.lock().unwrap();
            let doc = guard.docs.get(&doc_id)
                .filter(|doc| !doc.missing)
                .ok_or_else(|| CmdError::new("NotFound", "열려 있는 문서를 찾을 수 없습니다"))?;
            let root = guard.root.clone()
                .ok_or_else(|| CmdError::new("PathDenied", "활성 작업 폴더가 없습니다"))?;
            (root, doc.path.clone(), doc.text.lines().count().max(1))
        };
        let path = paths::session_file(&root, &doc_path).ok()
            .filter(|path| paths::is_markdown(path))
            .ok_or_else(|| CmdError::new("PathDenied", "열 수 있는 Markdown 문서가 아닙니다"))?;
        let line = clamp_line(line, max_line);

        let (normalized, unc) = paths::os_open_path(&path).ok_or_else(open_error)?;
        let path = normalized.to_str().ok_or_else(open_error)?;
        let opener = app.opener();
        if matches!(editor, Editor::System) {
            return opener.open_path(path, None::<&str>).map_err(|_| open_error());
        }
        if unc {
            return Err(CmdError::new("PathDenied", "네트워크 경로는 시스템 기본 앱으로만 열 수 있습니다"));
        }
        let url = editor_url(editor, path, line).ok_or_else(open_error)?;
        opener.open_url(url, None::<&str>).map_err(|_| open_error())
    })
    .await
    .map_err(|_| open_error())?
}

/// 줄 번호를 1..=lineCount 범위로 제한한다 (SPEC §14.3).
fn clamp_line(line: usize, line_count: usize) -> usize {
    line.clamp(1, line_count.max(1))
}

fn open_error() -> CmdError {
    CmdError::new("EditorOpenFailed", "편집기를 열 수 없습니다. 설치 여부를 확인하세요")
}

fn editor_url(editor: Editor, path: &str, line: usize) -> Option<String> {
    let (scheme, column) = match editor {
        Editor::Vscode => ("vscode", ":1"),
        Editor::Cursor => ("cursor", ":1"),
        Editor::Zed => ("zed", ""),
        Editor::System => return None,
    };
    let path = if cfg!(windows) { path.replace('\\', "/") } else { path.to_owned() };
    let (drive, rest) = if cfg!(windows) {
        let (letter, rest) = path.split_once(':')?;
        if letter.len() != 1 || !letter.as_bytes()[0].is_ascii_alphabetic() {
            return None;
        }
        (format!("/{letter}:"), rest)
    } else {
        (String::new(), path.as_str())
    };
    if !rest.starts_with('/') {
        return None;
    }
    let mut url = format!("{scheme}://file{drive}");
    for segment in rest[1..].split('/') {
        url.push('/');
        url.push_str(&utf8_percent_encode(segment, PATH_SEGMENT).to_string());
    }
    url.push_str(&format!(":{line}{column}"));
    Some(url)
}

#[cfg(test)]
#[test]
fn editor_url_encodes_each_path_component() {
    let (path, expected_path) = if cfg!(windows) {
        (r"C:\한 글\a#?%.md", "/C:/%ED%95%9C%20%EA%B8%80/a%23%3F%25.md")
    } else {
        ("/한 글/a:#?%.md", "/%ED%95%9C%20%EA%B8%80/a%3A%23%3F%25.md")
    };
    assert_eq!(editor_url(Editor::Vscode, path, 4), Some(format!("vscode://file{expected_path}:4:1")));
    assert_eq!(editor_url(Editor::Zed, path, 4), Some(format!("zed://file{expected_path}:4")));
    assert!(editor_url(Editor::System, path, 4).is_none());
    assert_eq!(clamp_line(0, 5), 1);
    assert_eq!(clamp_line(99, 5), 5);
    assert_eq!(clamp_line(3, 0), 1);
}
