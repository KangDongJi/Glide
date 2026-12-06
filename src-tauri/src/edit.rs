//! 편집 IPC. 파일 저장·감시 재검사는 같은 문서의 잠금을 공유한다.
use crate::{
    commands::{CmdError, Opened, TabSlot},
    fileio, paste, render, save,
    state::{AppState, DocSession, InfoPolicy},
};
use serde::Serialize;
use std::{path::PathBuf, sync::{Arc, Mutex}, time::Instant};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

pub(crate) fn closed() -> CmdError {
    CmdError::new("NotFound", "이미 닫힌 문서입니다")
}
fn superseded() -> CmdError {
    CmdError::new("Superseded", "더 최근 저장 요청이 있습니다")
}

pub(crate) fn session(app: &AppHandle, id: u64) -> save::Result<(PathBuf, DocSession)> {
    let state = app.state::<AppState>();
    let inner = state.0.lock().unwrap();
    let root = inner.root.clone().ok_or_else(closed)?;
    let doc = inner.docs.get(&id).ok_or_else(closed)?.clone();
    Ok((root, doc))
}

/// 문서별 직렬 잠금(`gate`)만 가볍게 가져온다.
pub(crate) fn doc_gate(app: &AppHandle, id: u64) -> save::Result<Arc<Mutex<()>>> {
    let state = app.state::<AppState>();
    let inner = state.0.lock().unwrap();
    Ok(inner.docs.get(&id).ok_or_else(closed)?.gate.clone())
}

pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> save::Result<T> + Send + 'static) -> save::Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| CmdError::new("IoError", e.to_string()))?
}

#[tauri::command]
pub async fn mark_edited(app: AppHandle, doc_id: u64, rev: u64, editing: Option<bool>) -> save::Result<()> {
    if let Some(editing) = editing {
        // 읽기/편집 모드 전환 호출에서는 JS rev가 외부 변경·체크박스 토글로 앞서 있을 수 있으므로
        // edited_rev를 갱신하지 않고 editing 상태만 동기화한다.
        blocking(move || {
            let gate = doc_gate(&app, doc_id)?;
            let _guard = gate.lock().unwrap();
            let state = app.state::<AppState>();
            let mut inner = state.0.lock().unwrap();
            let doc = inner.docs.get_mut(&doc_id).ok_or_else(closed)?;
            doc.editing = editing;
            Ok(())
        }).await
    } else {
        let state = app.state::<AppState>();
        let mut inner = state.0.lock().unwrap();
        let doc = inner.docs.get_mut(&doc_id).ok_or_else(closed)?;
        doc.edited_rev = doc.edited_rev.max(rev);
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    doc_id: u64,
    rev: u64,
    html: String,
    frontmatter: Option<crate::frontmatter::FrontMatter>,
}

#[tauri::command]
pub async fn render_preview(doc_id: u64, rev: u64, text: String, state: State<'_, AppState>) -> save::Result<Preview> {
    let preview_rev = {
        let inner = state.0.lock().unwrap();
        inner.docs.get(&doc_id).ok_or_else(closed)?.preview_rev.clone()
    };
    preview_rev.fetch_max(rev, std::sync::atomic::Ordering::AcqRel);
    blocking(move || {
        // 더 최신 rev 요청이 이미 도착했으면 비용이 큰 파싱·정화를 건너뛴다.
        if preview_rev.load(std::sync::atomic::Ordering::Acquire) > rev {
            return Ok(Preview { doc_id, rev, html: String::new(), frontmatter: None });
        }
        let r = render::render(&text);
        Ok(Preview {doc_id, rev, html:r.html, frontmatter:r.frontmatter})
    }).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    doc_id: u64,
    rev: u64,
    disk_hash: String,
    text_info: fileio::TextInfo,
    version: u64,
    modified_at: Option<u64>,
}

fn data_dir(app: &AppHandle) -> save::Result<PathBuf> {
    #[cfg(debug_assertions)]
    if std::env::var_os("MDV_SELFTEST").is_some() {
        if let Some(dir) = std::env::var_os("MDV_SELFTEST_DATA") { return Ok(dir.into()); }
    }
    app.path().app_data_dir().map_err(|e| CmdError::new("IoError", e.to_string()))
}

pub fn recoveries(app: &AppHandle) -> Vec<save::RecoveryItem> {
    data_dir(app).map(|d| save::recovery_list(&d)).unwrap_or_default()
}

fn recover_error(app: &AppHandle, doc: &DocSession, id: u64, text: &str, mut err: CmdError) -> CmdError {
    let detail = match data_dir(app).and_then(|d| save::recovery(&d, &doc.path, id, text)) {
        Ok(item) => format!("복구 사본 저장됨: {} ({})", item.name, item.date),
        Err(e) => format!("복구 사본 생성 실패: {}", e.message),
    };
    err.message = format!("{}\n{detail}", err.message);
    err
}

#[tauri::command]
pub async fn recover_doc(app: AppHandle, doc_id: u64, text: String) -> save::Result<save::RecoveryItem> {
    blocking(move || {
        let (_, doc) = session(&app, doc_id)?;
        save::recovery(&data_dir(&app)?, &doc.path, doc_id, &text)
    }).await
}

/// 선택한 복구 사본을 시스템 파일 탐색기에서 연다 (WebView에 전체 경로를 노출하지 않음, SPEC §6.1.2).
#[tauri::command]
pub async fn reveal_recovery(app: AppHandle, id: String) -> save::Result<()> {
    blocking(move || {
        let dir = data_dir(&app)?;
        let path = save::resolve_recovery_path(&dir, &id)?;
        app.opener()
            .reveal_item_in_dir(&path)
            .map_err(|_| CmdError::new("IoError", "복구 사본 폴더를 열 수 없습니다"))
    }).await
}

type SaveReply = tokio::sync::oneshot::Sender<save::Result<Saved>>;

struct SaveJob {
    rev: u64,
    text: String,
    base_hash: String,
    options: save::Options,
    generation: u64,
    matched_base: bool,
    reply: SaveReply,
}

#[derive(Default)]
pub struct SaveQueue {
    running: bool,
    latest_rev: u64,
    pending: Option<SaveJob>,
}

impl SaveQueue {
    pub(crate) fn is_running(&self) -> bool { self.running }

    /// 이미 쓰기 중이면 최신 스냅샷 하나만 대기시킨다.
    fn submit(&mut self, job: SaveJob) -> save::Result<Option<SaveJob>> {
        if job.rev < self.latest_rev {
            return Err(superseded());
        }
        self.latest_rev = job.rev;
        if self.running {
            if let Some(old) = self.pending.replace(job) {
                let _ = old.reply.send(Err(superseded()));
            }
            return Ok(None);
        }
        self.running = true;
        Ok(Some(job))
    }

    fn next(&mut self) -> Option<SaveJob> {
        let next = self.pending.take();
        self.running = next.is_some();
        next
    }
}

#[tauri::command]
pub async fn save_doc(
    app: AppHandle, doc_id: u64, rev: u64, text: String, base_hash: String,
    options: Option<save::Options>,
) -> save::Result<Saved> {
    let (reply, response) = tokio::sync::oneshot::channel();
    let (queue, first) = {
        let state = app.state::<AppState>();
        let mut inner = state.0.lock().unwrap();
        let doc = inner.docs.get_mut(&doc_id).ok_or_else(closed)?;
        let job = SaveJob {
            rev, text, matched_base: base_hash == doc.disk_hash, base_hash,
            generation: doc.save_gen, options: options.unwrap_or_default(), reply,
        };
        let queue = doc.saves.clone();
        let first = queue.lock().unwrap().submit(job)?;
        doc.edited_rev = doc.edited_rev.max(rev);
        (queue, first)
    };
    if let Some(mut job) = first {
        tauri::async_runtime::spawn_blocking(move || loop {
            let result = save_one(&app, doc_id, &job);
            let _ = job.reply.send(result);
            let Some(next) = queue.lock().unwrap().next() else { break };
            job = next;
        });
    }
    response.await.map_err(|_| CmdError::new("IoError", "저장 작업이 중단되었습니다"))?
}

fn save_one(app: &AppHandle, doc_id: u64, job: &SaveJob) -> save::Result<Saved> {
    let gate = doc_gate(app, doc_id)?;
    let _guard = gate.lock().unwrap();
    let (root, doc) = session(app, doc_id)?;
    if job.rev < doc.saved_rev {
        return Err(superseded());
    }
    let base = if job.generation < doc.save_gen && job.matched_base && doc.last_change_by_self {
        &doc.disk_hash
    } else {
        &job.base_hash
    };
    let (disk_hash, info, bytes_written) = save::persist(&root, &doc, base, &job.text, &job.options, checkpoint)
        .map_err(|e| {
            if e.code == "ConflictDisk" {
                if let Ok(bytes) = save::disk_bytes(&root, &doc.path) {
                    let hash = blake3::hash(&bytes).to_hex().to_string();
                    let disk = fileio::decode(&bytes);
                    record_external(app, doc_id, &doc, &hash, Arc::from(disk.text), bytes.len());
                }
            }
            match e.code {
                "EncodingUnrepresentable" | "MixedEol" => e,
                _ => recover_error(app, &doc, doc_id, &job.text, e),
            }
        })?;
    let changed = bytes_written.is_some();
    let saved_text: Arc<str> = Arc::from(job.text.as_str());
    let modified_at = crate::commands::file_mtime_secs(&doc.path);
    let state = app.state::<AppState>();
    let (saved, idx_update) = {
        let mut inner = state.0.lock().unwrap();
        let root_gen = inner.root_gen;
        let show_hidden = inner.show_hidden;
        let doc = inner.docs.get_mut(&doc_id).ok_or_else(closed)?;
        if changed {
            doc.save_gen += 1;
            doc.last_change_by_self = true;
        }
        doc.version += 1;
        doc.text = saved_text.clone();
        doc.disk_hash.clone_from(&disk_hash);
        doc.info = info.clone();
        doc.disk_info = info.clone();
        doc.must_write = false;
        doc.saved_rev = job.rev;
        let doc_path = doc.path.clone();
        (
            Saved { doc_id, rev: job.rev, disk_hash, text_info: info, version: doc.version, modified_at },
            changed.then_some((root_gen, show_hidden, doc_path)),
        )
    };
    if let Some(bytes) = bytes_written {
        let event = doc.timeline.lock().unwrap().record(
            doc_id, crate::timeline::Source::Saved, &saved.disk_hash, saved_text, bytes, Instant::now(), false,
        );
        crate::timeline::emit(app, event);
    }
    if let Some((root_gen, show_hidden, doc_path)) = idx_update {
        update_links(app, &root, root_gen, show_hidden, doc_path);
    }
    Ok(saved)
}

pub(crate) fn update_links(app: &AppHandle, root: &std::path::Path, root_gen: u64, show_hidden: bool, path: PathBuf) {
    if app.state::<crate::search::SearchState>().on_saved_path(root, root_gen, show_hidden, &path) {
        let _ = tauri::Emitter::emit_to(app, "main", "workspace://links-updated", serde_json::json!({}));
    }
}

fn record_external(app: &AppHandle, doc_id: u64, doc: &DocSession, hash: &str, text: Arc<str>, bytes: usize) {
    let event = doc.timeline.lock().unwrap().record(
        doc_id, crate::timeline::Source::External, hash, text, bytes, Instant::now(), doc.writing.active,
    );
    crate::timeline::emit(app, event);
}

// 자체 시험 실행에서만 외부 쓰기와 저장 검사 시점을 동기화한다.
pub(crate) fn checkpoint(_step: u8) {
    #[cfg(debug_assertions)]
    if let (Ok(report), Ok(stage)) = (std::env::var("MDV_SELFTEST"), std::env::var("MDV_SAVE_STEP")) {
        if stage.parse::<u8>().ok() == Some(_step) {
            let marker = PathBuf::from(report).with_extension("checkpoint");
            if std::fs::write(&marker, []).is_ok() {
                for _ in 0..500 {
                    if !marker.exists() { break; }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
            }
        }
    }
}

#[tauri::command]
pub async fn save_doc_as(
    app: AppHandle, state: State<'_, AppState>, doc_id: u64, rev: u64,
    text: String, options: Option<save::Options>,
) -> save::Result<Option<Opened>> {
    let (root, doc) = session(&app, doc_id)?;
    let name = doc.path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let options = options.unwrap_or_default();
    let app2 = app.clone();
    let path = blocking(move || {
        // 형식 선택을 먼저 끝내 같은 저장 대화상자가 반복되지 않게 한다.
        let bytes = if !doc.must_write
            && text == &*doc.text
            && doc.info == doc.disk_info
            && !options.utf8
            && options.eol.is_none()
            && doc.path.exists()
        {
            save::check_hash(&root, &doc.path, &doc.disk_hash)
                .map_err(|e| recover_error(&app2, &doc, doc_id, &text, e))?
        } else {
            save::encode(&text, &doc.info, &options)?
        };
        if bytes.len() as u64 > fileio::MAX_DOC_BYTES {
            let e = CmdError::new("TooLarge", "문서가 32MB를 넘습니다");
            return Err(recover_error(&app2, &doc, doc_id, &text, e));
        }
        let dest = app2.dialog().file()
            .add_filter("Markdown", &["md", "markdown"])
            .set_file_name(name)
            .blocking_save_file()
            .and_then(|p| p.into_path().ok())
            .ok_or_else(|| CmdError::new("Cancelled", "저장을 취소했습니다"))?;
        if !crate::paths::is_markdown(&dest) {
            return Err(CmdError::new("PathDenied", "Markdown 확장자를 선택하세요"));
        }
        let _guard = doc.gate.lock().unwrap();
        let (_, current) = session(&app2, doc_id)?;
        if rev < current.saved_rev {
            return Err(superseded());
        }
        save::write_new(&dest, &bytes).map_err(|e| {
            let err = if e.kind() == std::io::ErrorKind::AlreadyExists {
                CmdError::new("AlreadyExists", "이미 있는 파일입니다. 새 이름을 선택하세요")
            } else {
                e.into()
            };
            recover_error(&app2, &doc, doc_id, &text, err)
        })?;
        Ok(dest.canonicalize()?)
    }).await?;
    let in_active_root = state.0.lock().unwrap().root.as_deref()
        .is_some_and(|root| crate::paths::is_within(root, &path));
    if !in_active_root { return Ok(None); }
    crate::commands::load(&app, path, TabSlot::SaveAs(doc_id), &state).await.map(Some)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Disk {
    doc_id: u64,
    disk_hash: String,
    text: String,
    text_info: fileio::TextInfo,
    diff: Option<String>,
    version: u64,
}

#[tauri::command]
pub async fn resolve_conflict(
    app: AppHandle, doc_id: u64, rev: u64, choice: String, text: String, expected: Option<String>,
) -> save::Result<Disk> {
    blocking(move || {
        let gate = doc_gate(&app, doc_id)?;
        let _guard = gate.lock().unwrap();
        let (root, doc) = session(&app, doc_id)?;
        let bytes = save::disk_bytes(&root, &doc.path)?;
        let hash = blake3::hash(&bytes).to_hex().to_string();
        let disk = fileio::decode(&bytes);
        let shared_text: Arc<str> = Arc::from(disk.text.as_str());
        if hash != doc.disk_hash {
            record_external(&app, doc_id, &doc, &hash, shared_text.clone(), bytes.len());
        }
        let diff = match choice.as_str() {
            "showDiff" => Some(unified_diff(&disk.text, &text, "디스크본", "편집본")),
            "inspect" => None,
            "takeDisk" | "keepMine" if expected.as_ref() == Some(&hash) => None,
            "takeDisk" | "keepMine" => return Err(CmdError::new("ConflictDisk", "선택하는 동안 파일이 다시 바뀌었습니다")),
            _ => return Err(CmdError::new("InvalidChoice", "알 수 없는 충돌 해결 방법")),
        };
        let state = app.state::<AppState>();
        let mut inner = state.0.lock().unwrap();
        let d = inner.docs.get_mut(&doc_id).ok_or_else(closed)?;
        // takeDisk: 디스크본과 그 저장 형식을 채택. keepMine: 디스크 해시만 새 기준으로 삼고
        // 편집본의 저장 형식(인코딩·BOM·개행)은 유지한다 (외부 파일 형식으로 조용히 바뀌지 않게).
        let mut text_info = disk.info.clone();
        if matches!(choice.as_str(), "takeDisk" | "keepMine") {
            let policy = if choice == "takeDisk" { InfoPolicy::AdoptDisk } else { InfoPolicy::KeepSession };
            d.observe_disk(hash.clone(), shared_text, disk.info, policy);
            if choice == "takeDisk" {
                d.saved_rev = rev;
                d.must_write = false;
            } else {
                d.must_write = true;
            }
            text_info = d.info.clone();
        }
        Ok(Disk { doc_id, disk_hash: hash, text: disk.text, text_info, diff, version: d.version })
    }).await
}

pub(crate) fn unified_diff(before: &str, after: &str, from: &str, to: &str) -> String {
    similar::TextDiff::configure()
        .timeout(std::time::Duration::from_millis(300))
        .diff_lines(before, after)
        .unified_diff().header(from, to).to_string()
}

pub(crate) fn line_changes(before: &str, after: &str) -> (usize, usize) {
    similar::TextDiff::configure()
        .timeout(std::time::Duration::from_millis(300))
        .diff_lines(before, after)
        .ops().iter()
        .fold((0, 0), |(added, removed), op| match *op {
            similar::DiffOp::Equal { .. } => (added, removed),
            similar::DiffOp::Insert { new_len, .. } => (added + new_len, removed),
            similar::DiffOp::Delete { old_len, .. } => (added, removed + old_len),
            similar::DiffOp::Replace { old_len, new_len, .. } => (added + new_len, removed + old_len),
        })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pasted {
    doc_id: u64,
    rev: u64,
    insert_at: usize,
    markdown: String,
}

#[tauri::command]
pub async fn paste_image(app:AppHandle, doc_id:u64, rev:u64, insert_at:usize) -> save::Result<Pasted> {
    blocking(move || {
        let (root, doc) = session(&app,doc_id)?;
        if doc.info.read_only.is_some() { return Err(CmdError::new("ReadOnly","읽기 전용 문서입니다")); }
        let image = clipboard_image()?;
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
        let markdown = paste::store(&root,&doc.path,image,&stamp)?;
        Ok(Pasted {doc_id,rev,insert_at,markdown})
    }).await
}

fn clipboard_image() -> save::Result<arboard::ImageData<'static>> {
    #[cfg(debug_assertions)]
    if std::env::var_os("MDV_SELFTEST").is_some() && std::env::var("MDV_P2_CASE").as_deref() == Ok("paste") {
        return Ok(arboard::ImageData { width:1,height:1,bytes:vec![23,45,67,255].into() });
    }
    arboard::Clipboard::new().and_then(|mut c| c.get_image()).map_err(|e| CmdError::new("ClipboardUnavailable",format!("클립보드 이미지를 읽지 못했습니다: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn running_save_keeps_only_newest_pending_revision() {
        let job = |rev| {
            let (reply, response) = tokio::sync::oneshot::channel();
            let job = SaveJob {
                rev, text: String::new(), base_hash: String::new(),
                options: Default::default(), generation: 0, matched_base: true, reply,
            };
            (job, response)
        };
        let mut queue = SaveQueue::default();
        assert_eq!(queue.submit(job(1).0).unwrap().unwrap().rev, 1);
        let (second, mut response) = job(2);
        assert!(queue.submit(second).unwrap().is_none());
        assert!(queue.submit(job(4).0).unwrap().is_none());
        assert!(matches!(response.try_recv(), Ok(Err(e)) if e.code == "Superseded"));
        assert!(matches!(queue.submit(job(3).0), Err(e) if e.code == "Superseded"));
        assert_eq!(queue.next().unwrap().rev, 4);
        assert!(queue.next().is_none());
        assert_eq!(queue.submit(job(5).0).unwrap().unwrap().rev, 5);
    }
}
