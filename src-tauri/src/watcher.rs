//! 워크스페이스 감시와 문서 재검사 (SPEC §5.2, §6.2).
//!
//! - 감시 이벤트는 "다시 읽어 확인하라"는 신호로만 쓴다. 최종 경로를 다시 열어 바이트를 비교한다.
//! - 읽는 중 크기가 변하거나 파일이 잠시 없으면 짧게 재시도하고, 끝까지 불안정하면 마지막 정상본을 유지한다.
//! - 3초 안에 2회를 넘는 변경이면 "작성 중", 2초 조용하면 해제.
//! - 감시자 오류(이벤트 유실 등) 시 트리를 다시 스캔하고 열린 문서를 다시 확인한다.

use crate::fileio::{self, TextEncoding};
use crate::state::{AppState, InfoPolicy};
use notify::{EventKind, RecursiveMode};
use notify_debouncer_full::{new_debouncer, DebounceEventResult, Debouncer, RecommendedCache};
use serde::Serialize;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

type FsDebouncer = Debouncer<notify::RecommendedWatcher, RecommendedCache>;

#[derive(Default)]
pub struct WatchState {
    debouncer: Mutex<Option<FsDebouncer>>,
    writing: Mutex<WritingTracker>,
    tree_pending: Arc<AtomicBool>,
}

#[derive(Default)]
struct WritingTracker {
    recent: VecDeque<Instant>,
    active: bool,
    last: Option<Instant>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ExternalChange {
    doc_id: u64,
    disk_hash: String,
    text: String,
    version: u64,
    html: String,
    frontmatter: Option<crate::frontmatter::FrontMatter>,
    line_map: crate::anchor::LineMap,
    text_info: fileio::TextInfo,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DocStatus {
    doc_id: u64,
    message: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Writing {
    doc_id: u64,
    active: bool,
}

/// 루트가 바뀌었을 때: 트리를 스캔해 보내고 감시자를 새 루트로 교체한다.
pub fn activate(app: &AppHandle, root: PathBuf) {
    let app = app.clone();
    std::thread::spawn(move || {
        emit_tree(&app, &root);
        let watch = app.state::<WatchState>();
        let mut slot = watch.debouncer.lock().unwrap();
        *slot = None; // 이전 루트 감시 종료
        match start(&app, &root) {
            Ok(d) => *slot = Some(d),
            Err(e) => {
                let _ = app.emit_to("main", "workspace://status", format!("파일 감시를 시작하지 못했습니다: {e}"));
            }
        }
    });
}

pub fn emit_tree(app: &AppHandle, root: &Path) {
    let tree = crate::tree::scan(root);
    let _ = app.emit_to("main", "workspace://tree", tree);
}

fn start(app: &AppHandle, root: &Path) -> notify::Result<FsDebouncer> {
    let app2 = app.clone();
    let root2 = root.to_path_buf();
    let mut debouncer = new_debouncer(Duration::from_millis(250), None, move |res: DebounceEventResult| {
        on_events(&app2, &root2, res);
    })?;
    debouncer.watch(root, RecursiveMode::Recursive)?;
    Ok(debouncer)
}

fn on_events(app: &AppHandle, root: &Path, res: DebounceEventResult) {
    // 이 콜백이 오래된 루트의 것이면 무시
    if app.state::<AppState>().0.lock().unwrap().root.as_deref() != Some(root) {
        return;
    }
    let events = match res {
        Ok(ev) => ev,
        Err(errors) => {
            log::warn(&format!("감시 오류 {}건 → 재스캔", errors.len()));
            schedule_tree(app, root);
            recheck_doc(app);
            return;
        }
    };
    let doc_path = current_doc(app).map(|(_, p)| p);
    let mut doc_touched = false;
    let mut tree_touched = false;
    for ev in &events {
        for p in &ev.event.paths {
            if crate::tree::is_excluded(root, p) {
                continue;
            }
            if doc_path.as_deref() == Some(p.as_path()) {
                doc_touched = true;
            }
            let structural = matches!(ev.event.kind, EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(notify::event::ModifyKind::Name(_)));
            if structural && (crate::paths::is_markdown(p) || p.extension().is_none()) {
                tree_touched = true;
            }
        }
    }
    if tree_touched {
        schedule_tree(app, root);
    }
    if doc_touched {
        note_write(app);
        recheck_doc(app);
    }
}

fn schedule_tree(app: &AppHandle, root: &Path) {
    let flag = app.state::<WatchState>().tree_pending.clone();
    if flag.swap(true, Ordering::SeqCst) {
        return; // 이미 예약됨
    }
    let app = app.clone();
    let root = root.to_path_buf();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        flag.store(false, Ordering::SeqCst);
        emit_tree(&app, &root);
    });
}

fn current_doc(app: &AppHandle) -> Option<(u64, PathBuf)> {
    let inner = app.state::<AppState>();
    let inner = inner.0.lock().unwrap();
    inner.docs.iter().next().map(|(id, d)| (*id, d.path.clone()))
}

/// 열린 문서를 다시 읽어, 실제로 바뀌었으면 렌더링 결과와 줄 대응표를 보낸다.
pub fn recheck_doc(app: &AppHandle) {
    let Some((doc_id, path)) = current_doc(app) else { return };
    let state = app.state::<AppState>();
    let gate = {
        let inner = state.0.lock().unwrap();
        let Some(d) = inner.docs.get(&doc_id) else { return };
        d.gate.clone()
    };
    let _guard = gate.lock().unwrap();
    let (old_hash, old_encoding, last_save, root) = {
        let inner = state.0.lock().unwrap();
        let Some(d) = inner.docs.get(&doc_id) else { return };
        (d.disk_hash.clone(), d.info.encoding, d.last_save.clone(), inner.root.clone().unwrap())
    };
    // 최대 3회: 읽기가 불안정하거나, UTF-8이던 문서가 갑자기 다른 인코딩으로 보이면(멀티바이트 중간 절단) 재시도
    let mut decoded = None;
    let mut bytes_hash = String::new();
    for attempt in 0..3 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(100));
        }
        match crate::paths::session_file(&root, &path).and_then(|p| fileio::read_stable(&p, 1)) {
            Ok(Some(bytes)) => {
                let h = blake3::hash(&bytes).to_hex().to_string();
                if h == old_hash && last_save.as_ref().map_or(true, |(t, saved)| saved == &h && t.elapsed() <= Duration::from_secs(2)) {
                    return; // 내용 변화 없음
                }
                let d = fileio::decode(&bytes);
                let suspicious = old_encoding == TextEncoding::Utf8 && d.info.encoding != TextEncoding::Utf8;
                bytes_hash = h;
                decoded = Some(d);
                if !suspicious {
                    break;
                }
            }
            Ok(None) => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && attempt < 2 => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let _ = app.emit_to("main", "doc://missing", DocStatus { doc_id, message: "파일이 삭제되었거나 이름이 바뀌었습니다".into() });
                return;
            }
            Err(e) => {
                status(app, doc_id, format!("다시 읽기 실패: {e} (마지막 정상본 표시 중)"));
                return;
            }
        }
    }
    let Some(d) = decoded else {
        status(app, doc_id, "파일이 계속 바뀌는 중입니다 (마지막 정상본 표시 중)".into());
        return;
    };
    if old_encoding == TextEncoding::Utf8 && d.info.encoding != TextEncoding::Utf8 {
        let dirty = state.0.lock().unwrap().docs.get(&doc_id)
            .is_some_and(|doc| doc.edited_rev > doc.saved_rev);
        if !dirty {
            status(app, doc_id, "작성 중인 파일을 읽는 중입니다 (마지막 정상본 표시 중)".into());
            return;
        }
    }

    let rendered = crate::render::render(&d.text);
    let (line_map, dirty, version) = {
        let s = app.state::<AppState>();
        let mut inner = s.0.lock().unwrap();
        let Some(sess) = inner.docs.get_mut(&doc_id) else { return };
        let m = crate::anchor::line_map(&sess.text, &d.text);
        let dirty = sess.is_dirty();
        // 편집 중이면 충돌: 저장 형식(info)은 편집본 기준 유지, 디스크 기준 해시·텍스트만 갱신
        let policy = if dirty { InfoPolicy::KeepSession } else { InfoPolicy::AdoptDisk };
        sess.observe_disk(bytes_hash.clone(), d.text.clone(), d.info.clone(), policy);
        (m, dirty, sess.version)
    };
    let _ = app.emit_to(
        "main",
        if dirty { "doc://conflict" } else { "doc://external-change" },
        ExternalChange {
            doc_id,
            disk_hash: bytes_hash,
            text: d.text,
            version,
            html: rendered.html,
            frontmatter: rendered.frontmatter,
            line_map,
            text_info: d.info,
        },
    );
}

fn status(app: &AppHandle, doc_id: u64, message: String) {
    let _ = app.emit_to("main", "doc://status", DocStatus { doc_id, message });
}

fn note_write(app: &AppHandle) {
    let Some((doc_id, _)) = current_doc(app) else { return };
    let ws = app.state::<WatchState>();
    let now = Instant::now();
    let became_active = {
        let mut w = ws.writing.lock().unwrap();
        w.recent.push_back(now);
        while w.recent.front().is_some_and(|t| now.duration_since(*t) > Duration::from_secs(3)) {
            w.recent.pop_front();
        }
        w.last = Some(now);
        let activate = !w.active && w.recent.len() > 2;
        if activate {
            w.active = true;
        }
        activate
    };
    if became_active {
        let _ = app.emit_to("main", "doc://writing", Writing { doc_id, active: true });
        let app = app.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(500));
            let ws = app.state::<WatchState>();
            let mut w = ws.writing.lock().unwrap();
            if w.last.is_some_and(|t| t.elapsed() >= Duration::from_secs(2)) {
                w.active = false;
                w.recent.clear();
                drop(w);
                let _ = app.emit_to("main", "doc://writing", Writing { doc_id, active: false });
                break;
            }
        });
    }
}

mod log {
    pub fn warn(msg: &str) {
        eprintln!("[md-viewer] {msg}");
    }
}
