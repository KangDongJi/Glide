//! 읽기 모드의 원본 바이트 일부 교체 (SPEC §4.5, §14.2).
use crate::{commands::CmdError, edit, fileio, render, save, state::AppState, timeline};
use serde::Serialize;
use std::time::Instant;
use tauri::{AppHandle, Manager};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSaved {
    doc_id: u64,
    disk_hash: String,
    text: String,
    html: String,
    frontmatter: Option<crate::frontmatter::FrontMatter>,
    text_info: fileio::TextInfo,
    version: u64,
    modified_at: Option<u64>,
}

fn mismatch() -> CmdError {
    CmdError::new("TaskMismatch", "작업 항목 위치나 체크 상태가 바뀌었습니다")
}

fn conflict() -> CmdError {
    CmdError::new("ConflictDisk", "디스크의 문서가 변경되었습니다")
}

#[tauri::command]
pub async fn toggle_task(
    app: AppHandle, doc_id: u64, line: usize, col: usize, expected: bool, base_hash: String,
) -> save::Result<TaskSaved> {
    edit::blocking(move || save_read_edit(&app, doc_id, &base_hash, true, |bytes, doc| {
        let index = task_byte(bytes, line, col, expected).ok_or_else(mismatch)?;
        if !render::is_task_item(&doc.text, line, col, expected) { return Err(mismatch()); }
        bytes[index] = if expected { b' ' } else { b'x' };
        Ok(())
    })).await
}

#[tauri::command]
pub async fn set_code_language(
    app: AppHandle, doc_id: u64, line: usize, col: usize, language: String, base_hash: String,
) -> save::Result<TaskSaved> {
    if language.is_empty() || language.len() > 48 || !language.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'_' | b'+' | b'#' | b'.' | b'-')
    }) {
        return Err(CmdError::new("InvalidCodeLanguage", "코드 언어 태그가 올바르지 않습니다"));
    }
    edit::blocking(move || save_read_edit(&app, doc_id, &base_hash, false, |bytes, doc| {
        let mismatch = || CmdError::new("CodeFenceMismatch", "코드 블록의 위치가 바뀌었습니다");
        if !render::is_code_fence(&doc.text, line, col) { return Err(mismatch()); }
        let mut column = col.checked_sub(1).ok_or_else(mismatch)?;
        if doc.info.encoding == fileio::TextEncoding::Cp949 {
            // sourcepos는 디코딩한 UTF-8의 바이트 열이므로 디스크의 열 위치로 환산한다.
            let prefix = doc.text.lines().nth(line - 1).and_then(|s| s.get(..column)).ok_or_else(mismatch)?;
            column = encoding_rs::EUC_KR.encode(prefix).0.len();
        }
        let range = code_language_bytes(bytes, line, column).ok_or_else(mismatch)?;
        bytes.splice(range, language.bytes());
        Ok(())
    })).await
}

fn save_read_edit(
    app: &AppHandle, doc_id: u64, base_hash: &str, task: bool,
    change: impl FnOnce(&mut Vec<u8>, &crate::state::DocSession) -> save::Result<()>,
) -> save::Result<TaskSaved> {
    let gate = edit::doc_gate(app, doc_id)?;
    let _guard = gate.lock().unwrap();
    let (root, doc) = edit::session(app, doc_id)?;
    if doc.missing || base_hash != doc.disk_hash {
        return Err(conflict());
    }
    if doc.info.read_only.is_some() || (task && doc.info.eol == fileio::Eol::Mixed) {
        let message = if task { "이 문서에서는 체크 상태를 바꿀 수 없습니다" } else { "읽기 전용 문서입니다" };
        return Err(CmdError::new("ReadOnly", message));
    }
    if doc.editing || doc.is_dirty() || doc.must_write || doc.writing.active || doc.saves.lock().unwrap().is_running() {
        return Err(if task {
            CmdError::new("TaskUnavailable", "읽기 모드의 저장된 문서에서만 체크 상태를 바꿀 수 있습니다")
        } else {
            CmdError::new("CodeLanguageUnavailable", "읽기 모드의 저장된 문서에서만 코드 언어를 바꿀 수 있습니다")
        });
    }
    let mut bytes = save::check_hash(&root, &doc.path, base_hash)?;
    change(&mut bytes, &doc)?;
    save::replace(&root, &doc.path, base_hash, &bytes, edit::checkpoint)?;
    let disk_hash = blake3::hash(&bytes).to_hex().to_string();
    let text = fileio::decode(&bytes).text;
    let shared_text: std::sync::Arc<str> = std::sync::Arc::from(text.as_str());
    let rendered = render::render(&text);
    let modified_at = crate::commands::file_mtime_secs(&doc.path);
    let state = app.state::<AppState>();
    let (version, root_gen, show_hidden) = {
        let mut inner = state.0.lock().unwrap();
        let root_gen = inner.root_gen;
        let show_hidden = inner.show_hidden;
        let doc = inner.docs.get_mut(&doc_id).ok_or_else(edit::closed)?;
        doc.disk_hash.clone_from(&disk_hash);
        doc.text = shared_text.clone();
        // 저장 대기열의 세대는 편집 저장만 올린다. 대기 중인 편집 저장은 이 바이트를 외부 변경처럼 확인한다.
        doc.version += 1;
        doc.last_change_by_self = true;
        (doc.version, root_gen, show_hidden)
    };
    let event = doc.timeline.lock().unwrap().record(
        doc_id, timeline::Source::Saved, &disk_hash, shared_text, bytes.len(), Instant::now(), false,
    );
    timeline::emit(app, event);
    edit::update_links(app, &root, root_gen, show_hidden, doc.path);
    Ok(TaskSaved {
        doc_id, disk_hash, text, html: rendered.html, frontmatter: rendered.frontmatter,
        text_info: doc.info, version, modified_at,
    })
}

/// BOM과 CRLF·LF·CR을 건너뛰어 펜스 뒤 첫 토큰의 디스크 바이트 범위를 찾는다.
fn code_language_bytes(bytes: &[u8], line: usize, column: usize) -> Option<std::ops::Range<usize>> {
    let bom = usize::from(bytes.starts_with(b"\xef\xbb\xbf")) * 3;
    let newlines = bytes.iter().enumerate().skip(bom).filter_map(|(i, &b)| match b {
        b'\n' => Some(i + 1),
        b'\r' if bytes.get(i + 1) != Some(&b'\n') => Some(i + 1),
        _ => None,
    });
    let line_start = std::iter::once(bom).chain(newlines).nth(line.checked_sub(1)?)?;
    let source_line = bytes[line_start..].split(|&b| matches!(b, b'\r' | b'\n')).next()?;
    let source = source_line.get(column..)?;
    let marker = *source.first()?;
    if !matches!(marker, b'`' | b'~') { return None; }
    let fence_len = source.iter().take_while(|&&b| b == marker).count();
    if fence_len < 3 { return None; }
    let is_space = |b: u8| b.is_ascii_whitespace() || b == b'\x0b';
    let spaces = source[fence_len..].iter().take_while(|&&b| is_space(b)).count();
    let tag_start = fence_len + spaces;
    let tag_len = source[tag_start..].iter().take_while(|&&b| !is_space(b)).count();
    let start = line_start + column + tag_start;
    Some(start..start + tag_len)
}

/// sourcepos의 줄·열 시작점에서 ASCII 목록 마커와 체크 상태를 확인한다.
fn task_byte(bytes: &[u8], line: usize, col: usize, checked: bool) -> Option<usize> {
    let line_index = line.checked_sub(1)?;
    let column = col.checked_sub(1)?;
    let bom = usize::from(bytes.starts_with(b"\xef\xbb\xbf")) * 3;
    let mut lines = bytes[bom..].split_inclusive(|&b| b == b'\n');
    let mut line_start = bom;
    for _ in 0..line_index {
        line_start += lines.next()?.len();
    }
    let source_line = lines.next()?;
    let source = source_line.get(column..)?;
    let marker_len = match source.first()? {
        b'-' | b'+' | b'*' => 1,
        b'0'..=b'9' => {
            let digits = source.iter().take_while(|b| b.is_ascii_digit()).count();
            if digits > 9 || !matches!(source.get(digits), Some(b'.' | b')')) {
                return None;
            }
            digits + 1
        }
        _ => return None,
    };
    let whitespace = source[marker_len..].iter().take_while(|&&b| matches!(b, b' ' | b'\t')).count();
    if whitespace == 0 { return None; }
    let bracket = marker_len + whitespace;
    let Some([b'[', value @ (b' ' | b'x' | b'X'), b']', rest @ ..]) = source.get(bracket..) else {
        return None;
    };
    if (*value != b' ') != checked || rest.first().is_some_and(|b| !b.is_ascii_whitespace()) {
        return None;
    }
    Some(line_start + column + bracket + 1)
}

#[cfg(test)]
mod tests {
    use super::task_byte;
    use crate::render::is_task_item;

    #[test]
    fn raw_task_byte_preserves_each_supported_document_format() {
        use std::borrow::Cow;
        let input = "---\r\ntitle: 문서\r\n---\r\n\r\n- - [X] 할 일";
        let (cp949, _, failed) = encoding_rs::EUC_KR.encode(input);
        assert!(!failed);
        let mut bom = b"\xef\xbb\xbf".to_vec();
        bom.extend_from_slice(input.as_bytes());
        let lf = input.replace("\r\n", "\n");
        for raw in [Cow::Borrowed(lf.as_bytes()), Cow::Borrowed(input.as_bytes()), Cow::Owned(bom), cp949] {
            let decoded = crate::fileio::decode(&raw);
            assert!(is_task_item(&decoded.text, 5, 3, true));
            assert!(task_byte(&raw, 5, 1, true).is_none());
            assert!(task_byte(&raw, 5, 3, false).is_none());
            let offset = task_byte(&raw, 5, 3, true).unwrap();
            let mut result = raw.to_vec();
            assert_eq!(result[offset], b'X');
            result[offset] = b' ';
            assert_eq!(&result[..offset], &raw[..offset]);
            assert_eq!(&result[offset + 1..], &raw[offset + 1..]);
        }
    }

    #[test]
    fn quoted_task_uses_the_byte_column_after_a_tab() {
        let raw = ">\t- [ ] 확인\n";
        assert!(is_task_item(raw, 1, 3, false));
        let index = task_byte(raw.as_bytes(), 1, 3, false).unwrap();
        assert_eq!(index, 5);
        assert_eq!(raw.as_bytes()[index], b' ');
    }

    #[test]
    fn markdown_in_code_is_not_a_task() {
        let raw = "~~~md\n- [ ] example\n~~~\n";
        assert!(task_byte(raw.as_bytes(), 2, 1, false).is_some());
        assert!(!is_task_item(raw, 2, 1, false));
    }
}
