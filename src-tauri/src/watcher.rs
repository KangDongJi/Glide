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
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

type FsDebouncer = Debouncer<notify::RecommendedWatcher, RecommendedCache>;

#[derive(Default)]
struct RecheckSlot {
    running: HashSet<u64>,
    pending: HashSet<u64>,
}

#[derive(Default)]
pub struct WatchState {
    debouncer: Mutex<Option<FsDebouncer>>,
    tree_emit: Mutex<()>,
    tree_pending_gen: Arc<AtomicU64>,
    recheck: Mutex<RecheckSlot>,
    /// 문서별로 재검사를 일으킨 가장 이른 원시 이벤트·감시 콜백 시각 (계측용, SPEC §10 P04 ③)
    triggers: Mutex<HashMap<u64, (f64, f64)>>,
}

/// 현재 시각(UNIX 초). Rust·JS·시험 스크립트가 같은 시계로 구간을 비교한다.
fn epoch_now() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn instant_to_epoch(t: Instant) -> f64 {
    epoch_now() - t.elapsed().as_secs_f64()
}

/// 외부 변경 한 건이 감시 이벤트부터 발행까지 거친 구간 시각 (UNIX 초, 디버그 빌드에서만 전달).
/// 원시 이벤트 → 감시 콜백 → 재검사 스레드 시작 → 문서 잠금 → 읽기 완료 → 타임라인·줄 대응 → 렌더링.
#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct RecheckTiming {
    raw_event_at: Option<f64>,
    callback_at: Option<f64>,
    worker_at: Option<f64>,
    gate_at: Option<f64>,
    read_done_at: Option<f64>,
    read_attempts: u32,
    byte_len: usize,
    timeline_done_at: Option<f64>,
    line_map_done_at: Option<f64>,
    render_done_at: Option<f64>,
    parse_ms: Option<f64>,
    format_ms: Option<f64>,
    sanitize_ms: Option<f64>,
}

#[derive(Clone, Default)]
pub struct WritingTracker {
    recent: VecDeque<Instant>,
    pub active: bool,
    last: Option<Instant>,
}

impl WritingTracker {
    /// 외부 변경 1건을 기록한다. 3초 안에 2회를 넘으면 작성 중 상태가 시작된다 (SPEC §5.2).
    fn record(&mut self, now: Instant) -> bool {
        self.recent.push_back(now);
        while self.recent.front().is_some_and(|t| now.saturating_duration_since(*t) > Duration::from_secs(3)) {
            self.recent.pop_front();
        }
        self.last = Some(now);
        let activate = !self.active && self.recent.len() > 2;
        if activate {
            self.active = true;
        }
        activate
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ExternalChange {
    doc_id: u64,
    disk_hash: String,
    text: Option<String>,
    version: u64,
    html: Option<String>,
    frontmatter: Option<crate::frontmatter::FrontMatter>,
    line_map: Option<crate::anchor::LineMap>,
    changed_ranges: Option<Vec<crate::anchor::ChangedRange>>,
    text_info: fileio::TextInfo,
    modified_at: Option<u64>,
    #[serde(skip)]
    timeline_event: Option<crate::timeline::TimelineEvent>,
    #[serde(skip)]
    writing_started: bool,
    #[cfg(debug_assertions)]
    emitted_at: f64,
    #[cfg(debug_assertions)]
    timing: RecheckTiming,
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

/// 루트가 바뀌었을 때: 감시자를 먼저 등록하고 열린 문서 해시를 재확인한 뒤 트리를 스캔한다 (SPEC §6.2).
/// 이렇게 해야 큰 루트를 초기 스캔하는 도중 발생한 1회 외부 변경이 유실되지 않는다.
pub fn activate(app: &AppHandle, root: PathBuf, root_gen: u64) {
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let watch = app.state::<WatchState>();
        match install_debouncer(&state, &watch.debouncer, &root, root_gen, |r| start(&app, r, root_gen)) {
            Ok(true) => {
                // 초기 파일 읽기와 감시자 등록 사이의 외부 변경을 놓치지 않도록 즉시 해시 재확인
                schedule_recheck(&app);
            }
            Ok(false) => return, // 이미 새 루트로 전환됨
            Err(e) => {
                let _ = app.emit_to("main", "workspace://status", format!("파일 감시를 시작하지 못했습니다: {e}"));
            }
        }
        emit_tree(&app, &root, root_gen);
    });
}

pub fn emit_tree(app: &AppHandle, root: &Path, root_gen: u64) {
    let state = app.state::<AppState>();
    let watch = app.state::<WatchState>();
    let show_hidden = state.0.lock().unwrap().show_hidden;
    apply_tree(&state, &watch, root, root_gen, |r| crate::tree::scan_with_options(r, show_hidden), |tree| {
        #[derive(Serialize, Clone)]
        #[serde(rename_all = "camelCase")]
        struct WorkspaceTree {
            root_gen: u64,
            #[serde(flatten)]
            tree: crate::tree::Tree,
        }
        let _ = app.emit_to("main", "workspace://tree", WorkspaceTree { root_gen, tree });
    });
}

fn apply_tree<F: FnOnce(crate::tree::Tree)>(
    state: &AppState,
    watch: &WatchState,
    root: &Path,
    root_gen: u64,
    scan: impl FnOnce(&Path) -> crate::tree::Tree,
    emit: F,
) -> bool {
    if !state.0.lock().unwrap().is_current_root(root, root_gen) {
        return false;
    }
    let tree = scan(root);
    let _guard = watch.tree_emit.lock().unwrap();
    if !state.0.lock().unwrap().is_current_root(root, root_gen) {
        return false;
    }
    emit(tree);
    true
}

fn install_debouncer<T, E>(
    state: &AppState,
    slot: &Mutex<Option<T>>,
    root: &Path,
    root_gen: u64,
    start: impl FnOnce(&Path) -> Result<T, E>,
) -> Result<bool, E> {
    let mut guard = slot.lock().unwrap();
    if !state.0.lock().unwrap().is_current_root(root, root_gen) {
        return Ok(false);
    }
    *guard = None; // 이전 루트 감시 종료
    match start(root) {
        Ok(debouncer) => {
            if !state.0.lock().unwrap().is_current_root(root, root_gen) {
                return Ok(false);
            }
            *guard = Some(debouncer);
            Ok(true)
        }
        Err(e) => {
            if !state.0.lock().unwrap().is_current_root(root, root_gen) {
                return Ok(false);
            }
            Err(e)
        }
    }
}

fn claim_tree_schedule(pending_gen: &AtomicU64, root_gen: u64) -> bool {
    let mut cur = pending_gen.load(Ordering::SeqCst);
    loop {
        if cur >= root_gen {
            return false;
        }
        match pending_gen.compare_exchange(cur, root_gen, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => return true,
            Err(next) => cur = next,
        }
    }
}

fn release_tree_schedule(pending_gen: &AtomicU64, root_gen: u64) {
    let _ = pending_gen.compare_exchange(root_gen, 0, Ordering::SeqCst, Ordering::SeqCst);
}

fn start(app: &AppHandle, root: &Path, root_gen: u64) -> notify::Result<FsDebouncer> {
    let app2 = app.clone();
    let root2 = root.to_path_buf();
    let mut debouncer = new_debouncer(Duration::from_millis(250), None, move |res: DebounceEventResult| {
        on_events(&app2, &root2, root_gen, res);
    })?;
    debouncer.watch(root, RecursiveMode::Recursive)?;
    Ok(debouncer)
}

/// 이벤트 경로 목록을 한 번 순회해 트리 갱신 여부, 관심 변경 경로, 새로 생성된 문서 후보를 분류한다.
fn collect_event_paths(
    root: &Path,
    show_hidden: bool,
    paths: &[PathBuf],
    kind: &EventKind,
    changed_paths: &mut Vec<PathBuf>,
    created: &mut HashSet<PathBuf>,
) -> bool {
    let mut tree_touched = false;
    let is_create = matches!(kind, EventKind::Create(_));
    let structural = matches!(
        kind,
        EventKind::Create(_)
            | EventKind::Remove(_)
            | EventKind::Modify(notify::event::ModifyKind::Name(_))
    );
    for p in paths {
        // .git/은 어떤 경우에도 항상 제외한다 (SPEC §3.2, §10 P3a+)
        if crate::tree::is_in_git_dir(root, p) {
            continue;
        }
        let is_md = crate::paths::is_markdown(p);
        let no_ext = p.extension().is_none();
        let excluded = crate::tree::is_excluded_with_hidden(root, p, show_hidden);
        // 열린 문서 경로 일치를 제외 규칙보다 먼저 검사할 수 있게 관심 경로는 수집하되,
        // 제외 경로의 일반 파일(target/*.o, node_modules/*.js 등)에는 불필요한 stat(is_dir)을 호출하지 않는다 (SPEC §6.2).
        if is_md || no_ext || (!excluded && p.is_dir()) {
            changed_paths.push(p.clone());
        }
        if excluded {
            continue;
        }
        if structural && (is_md || no_ext) {
            tree_touched = true;
        }
        if is_create && is_md {
            created.insert(p.clone());
        }
    }
    tree_touched
}

fn on_events(app: &AppHandle, root: &Path, root_gen: u64, res: DebounceEventResult) {
    // 이 콜백이 오래된 루트의 것이면 무시
    let show_hidden = {
        let state = app.state::<AppState>();
        let inner = state.0.lock().unwrap();
        if !inner.is_current_root(root, root_gen) {
            return;
        }
        inner.show_hidden
    };
    let events = match res {
        Ok(ev) => ev,
        Err(errors) => {
            log::warn(&format!("감시 오류 {}건 → 재스캔", errors.len()));
            app.state::<crate::search::SearchState>().invalidate();
            let _ = app.emit_to("main", "workspace://links-updated", serde_json::json!({}));
            schedule_tree(app, root, root_gen);
            schedule_recheck(app);
            return;
        }
    };
    let callback_at = epoch_now();
    let raw_event_at = events.iter().map(|ev| ev.time).min().map(instant_to_epoch).unwrap_or(callback_at);
    let mut touched_docs = HashSet::new();
    let mut tree_touched = false;
    let mut changed_paths: Vec<PathBuf> = Vec::new();
    let mut created = HashSet::new();
    for ev in &events {
        tree_touched |= collect_event_paths(
            root, show_hidden, &ev.event.paths, &ev.event.kind, &mut changed_paths, &mut created,
        );
    }
    {
        let state = app.state::<AppState>();
        let inner = state.0.lock().unwrap();
        if !inner.is_current_root(root, root_gen) { return; }
        for path in &changed_paths {
            if let Some(&id) = inner.doc_paths.get(path) {
                touched_docs.insert(id);
            } else if !crate::paths::is_markdown(path) {
                touched_docs.extend(inner.doc_paths.iter()
                    .filter_map(|(doc_path, &id)| doc_path.starts_with(path).then_some(id)));
            }
        }
    }
    {
        let watch = app.state::<WatchState>();
        let mut triggers = watch.triggers.lock().unwrap();
        for &id in &touched_docs {
            // 아직 처리되지 않은 이전 신호가 있으면 더 이른 시각을 유지한다
            triggers.entry(id).or_insert((raw_event_at, callback_at));
        }
    }
    enqueue_rechecks(app, touched_docs);
    if !created.is_empty() && created.len() <= 3 {
        let mut paths: Vec<_> = created.iter().filter_map(|path| crate::paths::rel_slash(root, path)).collect();
        paths.sort();
        let _ = app.emit_to("main", "workspace://new-documents", serde_json::json!({ "rootGen": root_gen, "paths": paths }));
    }
    if !changed_paths.is_empty() {
        let app2 = app.clone();
        let root2 = root.to_path_buf();
        tauri::async_runtime::spawn_blocking(move || {
            let updated = app2
                .state::<crate::search::SearchState>()
                .on_fs_paths(&root2, root_gen, show_hidden, &changed_paths);
            if updated {
                let _ = app2.emit_to("main", "workspace://links-updated", serde_json::json!({}));
            }
        });
    }
    if tree_touched {
        schedule_tree(app, root, root_gen);
    }
}

/// 감시 콜백 밖에서 문서별로 재검사를 합치고 활성 탭을 우선한다.
fn schedule_recheck(app: &AppHandle) {
    let ids: Vec<u64> = app.state::<AppState>().0.lock().unwrap().docs.keys().copied().collect();
    enqueue_rechecks(app, ids);
}

fn enqueue_rechecks(app: &AppHandle, ids: impl IntoIterator<Item = u64>) {
    let watch = app.state::<WatchState>();
    watch.recheck.lock().unwrap().pending.extend(ids);
    start_rechecks(app);
}

fn start_rechecks(app: &AppHandle) {
    let active = app.state::<AppState>().0.lock().unwrap().active_doc;
    let watch = app.state::<WatchState>();
    let mut slot = watch.recheck.lock().unwrap();
    while slot.running.len() < 4 {
        let next = active.filter(|id| slot.pending.contains(id) && !slot.running.contains(id))
            .or_else(|| slot.pending.iter().find(|id| !slot.running.contains(id)).copied());
        let Some(id) = next else { break };
        slot.pending.remove(&id);
        slot.running.insert(id);
        let app = app.clone();
        std::thread::spawn(move || {
            recheck_doc(&app, id);
            app.state::<WatchState>().recheck.lock().unwrap().running.remove(&id);
            start_rechecks(&app);
        });
    }
}

fn schedule_tree(app: &AppHandle, root: &Path, root_gen: u64) {
    let pending = app.state::<WatchState>().tree_pending_gen.clone();
    if !claim_tree_schedule(&pending, root_gen) {
        return; // 이미 예약됨
    }
    let app = app.clone();
    let root = root.to_path_buf();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        release_tree_schedule(&pending, root_gen);
        emit_tree(&app, &root, root_gen);
    });
}

#[cfg(test)]
fn current_doc_in(state: &AppState) -> Option<(u64, PathBuf)> {
    let inner = state.0.lock().unwrap();
    let id = inner.active_doc?;
    Some((id, inner.docs.get(&id)?.path.clone()))
}

enum RecheckOutcome {
    Ignored,
    Missing { doc_id: u64 },
    ReadError { doc_id: u64, message: String },
    WritingInProgress { doc_id: u64, message: String },
    Changed { conflict: bool, change: ExternalChange },
}

fn recheck_doc_core(state: &AppState, doc_id: u64, path: &Path, now: Instant, timing: &mut RecheckTiming) -> RecheckOutcome {
    let gate = {
        let inner = state.0.lock().unwrap();
        let Some(d) = inner.docs.get(&doc_id) else { return RecheckOutcome::Ignored };
        d.gate.clone()
    };
    let _guard = gate.lock().unwrap();
    timing.gate_at = Some(epoch_now());
    let (old_hash, old_encoding, was_missing, root) = {
        let inner = state.0.lock().unwrap();
        let Some(d) = inner.docs.get(&doc_id) else { return RecheckOutcome::Ignored };
        let Some(root) = inner.root.clone() else { return RecheckOutcome::Ignored };
        (d.disk_hash.clone(), d.info.encoding, d.missing, root)
    };
    // 최초 1회 + 100ms 간격 최대 3회 재시도(SPEC §6.2): 불안정 읽기, 잠시 없음(삭제 후 재생성), 멀티바이트 중간 절단
    let mut decoded = None;
    let mut bytes_hash = String::new();
    let mut byte_len = 0;
    let mut prev_cp949_hash: Option<String> = None;
    let mut stable_cp949 = false;
    for attempt in 0..4 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(100));
        }
        timing.read_attempts = attempt + 1;
        match crate::paths::session_file(&root, path).and_then(|p| fileio::read_stable(&p, 1)) {
            Ok(Some(bytes)) => {
                let h = blake3::hash(&bytes).to_hex().to_string();
                if !was_missing && h == old_hash
                {
                    return RecheckOutcome::Ignored; // 내용 변화 없음 또는 자기 저장
                }
                let blen = bytes.len();
                let d = fileio::decode_owned(bytes);
                let is_utf16_bom = matches!(d.info.encoding, TextEncoding::Utf16Le | TextEncoding::Utf16Be);
                let suspicious = if old_encoding != TextEncoding::Utf8 || d.info.encoding == TextEncoding::Utf8 || is_utf16_bom {
                    // UTF-16 BOM은 잘린 UTF-8이 될 수 없으므로 즉시 정상 인코딩 전환으로 수락한다 (SPEC §6.2).
                    false
                } else if d.info.encoding == TextEncoding::Cp949 {
                    // CP949는 1회 재읽기에서도 바이트가 동일하면 안정된 인코딩 전환으로 수락한다.
                    if prev_cp949_hash.as_deref() == Some(h.as_str()) {
                        stable_cp949 = true;
                        false
                    } else {
                        prev_cp949_hash = Some(h.clone());
                        true
                    }
                } else {
                    // TextEncoding::Unknown (멀티바이트 중간 절단 가능성)
                    true
                };
                bytes_hash = h;
                byte_len = blen;
                decoded = Some(d);
                if !suspicious {
                    break;
                }
            }
            Ok(None) => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && attempt < 3 => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let mut inner = state.0.lock().unwrap();
                let Some(sess) = inner.docs.get_mut(&doc_id) else {
                    return RecheckOutcome::Ignored;
                };
                if sess.missing {
                    return RecheckOutcome::Ignored;
                }
                sess.missing = true;
                return RecheckOutcome::Missing { doc_id };
            }
            Err(e) => {
                return RecheckOutcome::ReadError {
                    doc_id,
                    message: format!("다시 읽기 실패: {e} (마지막 정상본 표시 중)"),
                };
            }
        }
    }
    timing.read_done_at = Some(epoch_now());
    timing.byte_len = byte_len;
    let Some(d) = decoded else {
        return RecheckOutcome::WritingInProgress {
            doc_id,
            message: "파일이 계속 바뀌는 중입니다 (마지막 정상본 표시 중)".into(),
        };
    };
    let still_suspicious = old_encoding == TextEncoding::Utf8
        && matches!(d.info.encoding, TextEncoding::Unknown | TextEncoding::Cp949)
        && !(d.info.encoding == TextEncoding::Cp949 && stable_cp949);
    if still_suspicious {
        let dirty = state.0.lock().unwrap().docs.get(&doc_id)
            .is_some_and(|doc| doc.is_dirty() || doc.must_write || doc.saves.lock().unwrap().is_running());
        if !dirty {
            return RecheckOutcome::WritingInProgress {
                doc_id,
                message: "작성 중인 파일을 읽는 중입니다 (마지막 정상본 표시 중)".into(),
            };
        }
    }

    let shared_text: std::sync::Arc<str> = std::sync::Arc::from(d.text.as_str());
    let (old_text, dirty, version, timeline, writing_started, writing_active) = {
        let mut inner = state.0.lock().unwrap();
        let active = inner.active_doc == Some(doc_id);
        let Some(sess) = inner.docs.get_mut(&doc_id) else { return RecheckOutcome::Ignored };
        let dirty = sess.is_dirty() || sess.must_write || sess.saves.lock().unwrap().is_running();
        let old = active.then(|| sess.text.clone());
        // 편집 중이면 충돌: 저장 형식(info)은 편집본 기준 유지, 디스크 기준 해시·텍스트만 갱신
        let policy = if dirty { InfoPolicy::KeepSession } else { InfoPolicy::AdoptDisk };
        sess.observe_disk(bytes_hash.clone(), shared_text.clone(), d.info.clone(), policy);
        let started = sess.writing.record(now);
        (old, dirty, sess.version, sess.timeline.clone(), started, sess.writing.active)
    };
    // 줄 대응표와 타임라인 줄 증감을 단 한 번의 TextDiff로 함께 계산한다.
    let (line_map, precomputed) = match old_text.as_ref() {
        Some(old) => {
            let (map, added, removed) = crate::anchor::line_map_with_counts(old, &d.text);
            (Some(map), Some((old, added, removed)))
        }
        None => (None, None),
    };
    timing.line_map_done_at = Some(epoch_now());
    let timeline_event = timeline.lock().unwrap().record_with_precomputed(
        doc_id, crate::timeline::Source::External, &bytes_hash, shared_text, byte_len, now, writing_active, precomputed,
    );
    timing.timeline_done_at = Some(epoch_now());
    let modified_at = crate::commands::file_mtime_secs(path);
    // 디스크 기준본과 변경 기록을 함께 확정한 뒤 HTML 렌더링 전에 잠금을 놓는다.
    drop(_guard);
    let (html, frontmatter) = old_text.map_or((None, None), |_| {
        let (result, times) = crate::render::render_timed(&d.text);
        timing.parse_ms = Some(times.parse_ms);
        timing.format_ms = Some(times.format_ms);
        timing.sanitize_ms = Some(times.sanitize_ms);
        (Some(result.html), result.frontmatter)
    });
    timing.render_done_at = Some(epoch_now());
    RecheckOutcome::Changed {
        conflict: dirty,
        change: ExternalChange {
            doc_id,
            disk_hash: bytes_hash,
            text: html.is_some().then_some(d.text),
            version,
            html,
            frontmatter,
            changed_ranges: line_map.as_ref().map(|map| map.changed_ranges.clone()),
            line_map,
            text_info: d.info,
            modified_at,
            timeline_event,
            writing_started,
            #[cfg(debug_assertions)]
            emitted_at: epoch_now(),
            #[cfg(debug_assertions)]
            timing: timing.clone(),
        },
    }
}

#[cfg(test)]
fn process_doc_event(state: &AppState, now: Instant) -> (RecheckOutcome, Option<u64>) {
    let Some((doc_id, path)) = current_doc_in(state) else {
        return (RecheckOutcome::Ignored, None);
    };
    process_doc(state, doc_id, &path, now)
}

#[cfg(test)]
fn process_doc(state: &AppState, doc_id: u64, path: &Path, now: Instant) -> (RecheckOutcome, Option<u64>) {
    process_doc_timed(state, doc_id, path, now, &mut RecheckTiming::default())
}

fn process_doc_timed(
    state: &AppState, doc_id: u64, path: &Path, now: Instant, timing: &mut RecheckTiming,
) -> (RecheckOutcome, Option<u64>) {
    let outcome = recheck_doc_core(state, doc_id, path, now, timing);
    // 실제 외부 변경(또는 외부 연속 쓰기 중)으로 확인된 뒤에만 작성 중 카운터에 기록한다.
    let started = match &outcome {
        RecheckOutcome::Changed { change, .. } => change.writing_started.then_some(doc_id),
        RecheckOutcome::WritingInProgress { .. } => {
            let mut inner = state.0.lock().unwrap();
            inner.docs.get_mut(&doc_id).is_some_and(|doc| doc.writing.record(now)).then_some(doc_id)
        }
        _ => None,
    };
    (outcome, started)
}

/// 열린 문서를 다시 읽어, 실제로 바뀌었으면 렌더링 결과와 줄 대응표를 보낸다.
fn recheck_doc(app: &AppHandle, doc_id: u64) {
    let trigger = app.state::<WatchState>().triggers.lock().unwrap().remove(&doc_id);
    let state = app.state::<AppState>();
    let path = state.0.lock().unwrap().docs.get(&doc_id).map(|doc| doc.path.clone());
    let Some(path) = path else { return };
    let mut timing = RecheckTiming {
        raw_event_at: trigger.map(|t| t.0),
        callback_at: trigger.map(|t| t.1),
        worker_at: Some(epoch_now()),
        ..Default::default()
    };
    let (outcome, writing_started) = process_doc_timed(&state, doc_id, &path, Instant::now(), &mut timing);
    if let Some(doc_id) = writing_started {
        spawn_writing_idle(app, doc_id);
    }
    match outcome {
        RecheckOutcome::Ignored => {}
        RecheckOutcome::Missing { doc_id } => {
            let _ = app.emit_to("main", "doc://missing", DocStatus { doc_id, message: "파일이 삭제되었거나 이름이 바뀌었습니다".into() });
        }
        RecheckOutcome::ReadError { doc_id, message } | RecheckOutcome::WritingInProgress { doc_id, message } => {
            status(app, doc_id, message);
        }
        RecheckOutcome::Changed { conflict, mut change } => {
            crate::timeline::emit(app, change.timeline_event.take());
            let _ = app.emit_to("main", if conflict { "doc://conflict" } else { "doc://external-change" }, change);
        }
    }
}

fn status(app: &AppHandle, doc_id: u64, message: String) {
    let _ = app.emit_to("main", "doc://status", DocStatus { doc_id, message });
}

fn spawn_writing_idle(app: &AppHandle, doc_id: u64) {
    let _ = app.emit_to("main", "doc://writing", Writing { doc_id, active: true });
    let app = app.clone();
    std::thread::spawn(move || {
        let mut last_checked_write: Option<Instant> = None;
        let mut last_meta: Option<(u64, Option<std::time::SystemTime>)> = None;
        loop {
            std::thread::sleep(Duration::from_millis(250));
            let (done, quiet_check) = {
                let state = app.state::<AppState>();
                let mut inner = state.0.lock().unwrap();
                let Some(doc) = inner.docs.get_mut(&doc_id) else { break };
                let path = doc.path.clone();
                let w = &mut doc.writing;
                if !w.active {
                    break;
                }
                if w.last.is_some_and(|t| t.elapsed() >= Duration::from_secs(2)) {
                    w.active = false;
                    w.recent.clear();
                    (true, None)
                } else {
                    // macOS FSEvents가 긴 연속 쓰기 도중 이벤트를 지연·병합해도
                    // 작성 중에는 250ms 이상 조용하면 한 번 재확인해 1초 안에 최종본으로 수렴한다 (SPEC §6.2).
                    let quiet = w.last.filter(|t| t.elapsed() >= Duration::from_millis(250));
                    (false, quiet.map(|t| (t, path)))
                }
            };
            if done {
                let _ = app.emit_to("main", "doc://writing", Writing { doc_id, active: false });
                break;
            }
            if let Some((write_at, path)) = quiet_check {
                // 직전 쓰기 이후 첫 조용한 구간이거나 파일 크기·수정 시각이 바뀌었을 때만 재읽기를 요청한다.
                let cur_meta = std::fs::metadata(&path).ok().map(|m| (m.len(), m.modified().ok()));
                if last_checked_write != Some(write_at) || cur_meta != last_meta {
                    last_checked_write = Some(write_at);
                    last_meta = cur_meta;
                    enqueue_rechecks(&app, [doc_id]);
                }
            }
        }
    });
}

mod log {
    pub fn warn(msg: &str) {
        eprintln!("[md-viewer] {msg}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct TempRoot(PathBuf);
    impl TempRoot {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("mdv-watch-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&dir).unwrap();
            Self(dir.canonicalize().unwrap())
        }
    }
    impl Drop for TempRoot {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }

    #[test]
    fn background_changes_skip_render_and_preserve_dirty_state() {
        let ws = TempRoot::new();
        let state = AppState::default();
        let background = ws.0.join("background.md");
        let foreground = ws.0.join("foreground.md");
        let bytes = b"# Opened\n";
        fs::write(&background, bytes).unwrap();
        fs::write(&foreground, bytes).unwrap();
        let bg = {
            let mut inner = state.0.lock().unwrap();
            inner.set_root(ws.0.clone());
            let hash = blake3::hash(bytes).to_hex().to_string();
            let decoded = fileio::decode(bytes);
            let id = inner.new_doc(background.clone(), hash.clone(), decoded.text.clone(), decoded.info.clone(), bytes.len());
            let active = inner.new_doc(foreground.clone(), hash, decoded.text, decoded.info, bytes.len());
            assert_eq!(inner.doc_paths[&background], id);
            assert_eq!(inner.active_doc, Some(active));
            id
        };
        fs::write(&background, "# Changed\n").unwrap();
        let (outcome, _) = process_doc(&state, bg, &background, Instant::now());
        let RecheckOutcome::Changed { conflict:false, change } = outcome else {
            panic!("배경 문서 변경을 반영해야 합니다");
        };
        assert!(change.text.is_none());
        assert!(change.html.is_none() && change.line_map.is_none());
        state.0.lock().unwrap().docs.get_mut(&bg).unwrap().edited_rev = 1;
        fs::write(&background, "# Conflict\n").unwrap();
        let (outcome, _) = process_doc(&state, bg, &background, Instant::now());
        assert!(matches!(outcome, RecheckOutcome::Changed { conflict:true, .. }));
        let mut inner = state.0.lock().unwrap();
        inner.close_doc(bg);
        assert!(!inner.doc_paths.contains_key(&background));
        assert_eq!(inner.docs.len(), 1);
    }

    #[test]
    fn external_change_holds_document_gate_until_timeline_is_recorded() {
        let ws = TempRoot::new();
        let path = ws.0.join("note.md");
        let state = AppState::default();
        let original = b"# Before\n";
        fs::write(&path, original).unwrap();
        let (doc_id, gate, timeline) = {
            let mut inner = state.0.lock().unwrap();
            inner.set_root(ws.0.clone());
            let hash = blake3::hash(original).to_hex().to_string();
            let decoded = fileio::decode(original);
            let id = inner.new_doc(path.clone(), hash, decoded.text, decoded.info, original.len());
            (id, inner.docs[&id].gate.clone(), inner.docs[&id].timeline.clone())
        };
        let changed = "# After\n";
        fs::write(&path, changed).unwrap();

        std::thread::scope(|scope| {
            let timeline_guard = timeline.lock().unwrap();
            let worker = scope.spawn(|| process_doc(&state, doc_id, &path, Instant::now()));
            let deadline = Instant::now() + Duration::from_secs(2);
            let observed = loop {
                if state.0.lock().unwrap().docs[&doc_id].text.as_ref() == changed {
                    break true;
                }
                if Instant::now() >= deadline {
                    break false;
                }
                std::thread::sleep(Duration::from_millis(1));
            };
            // 변경 기록이 밀린 동안에도 저장 요청이 같은 문서 잠금을 얻으면 안 된다.
            let gate_held = observed && (0..10).all(|_| {
                std::thread::sleep(Duration::from_millis(1));
                matches!(gate.try_lock(), Err(std::sync::TryLockError::WouldBlock))
            });
            drop(timeline_guard);
            let (outcome, _) = worker.join().unwrap();
            assert!(observed && gate_held);
            assert!(matches!(outcome, RecheckOutcome::Changed { conflict:false, .. }));
        });
    }

    #[test]
    fn rapid_self_saves_do_not_trigger_external_writing_badge() {
        let ws = TempRoot::new();
        let path = ws.0.join("note.md");
        fs::write(&path, b"# v0\n").unwrap();
        let bytes = fs::read(&path).unwrap();
        let hash = blake3::hash(&bytes).to_hex().to_string();
        let decoded = fileio::decode(&bytes);

        let state = AppState::default();
        let doc_id = {
            let mut inner = state.0.lock().unwrap();
            inner.set_root(ws.0.clone());
            inner.new_doc(path.clone(), hash, decoded.text, decoded.info, bytes.len())
        };

        // 사용자가 3초 안에 4번 빠르게 저장하고, 각 저장마다 감시 이벤트가 도착하는 상황
        let t0 = Instant::now();
        for i in 1..=4 {
            let body = format!("# v{i}\n");
            fs::write(&path, body.as_bytes()).unwrap();
            let h = blake3::hash(body.as_bytes()).to_hex().to_string();
            {
                let mut inner = state.0.lock().unwrap();
                let doc = inner.docs.get_mut(&doc_id).unwrap();
                doc.save_gen += 1;
                doc.disk_hash = h;
                doc.text = std::sync::Arc::from(body);
                doc.last_change_by_self = true;
            }
            let (outcome, started) = process_doc_event(&state, t0 + Duration::from_millis(i * 100));
            assert!(matches!(outcome, RecheckOutcome::Ignored), "자기 저장은 무시되어야 함");
            assert!(started.is_none(), "자기 저장 {i}회차에 '외부에서 작성 중'이 켜지면 안 됨");
        }
        let inner = state.0.lock().unwrap();
        let w = &inner.docs[&doc_id].writing;
        assert!(!w.active);
        assert!(w.recent.is_empty(), "자기 저장은 작성 중 이력에 쌓이면 안 됨");
    }

    #[test]
    fn rapid_external_writes_activate_writing_badge() {
        let ws = TempRoot::new();
        let path = ws.0.join("stream.md");
        fs::write(&path, b"# v0\n").unwrap();
        let bytes = fs::read(&path).unwrap();
        let hash = blake3::hash(&bytes).to_hex().to_string();
        let decoded = fileio::decode(&bytes);

        let state = AppState::default();
        let doc_id = {
            let mut inner = state.0.lock().unwrap();
            inner.set_root(ws.0.clone());
            inner.new_doc(path.clone(), hash, decoded.text, decoded.info, bytes.len())
        };

        let t0 = Instant::now();
        let mut activated = false;
        for i in 1..=3 {
            let body = format!("# ext {i}\n");
            fs::write(&path, body.as_bytes()).unwrap();
            let (outcome, started) = process_doc_event(&state, t0 + Duration::from_millis(i * 200));
            assert!(matches!(outcome, RecheckOutcome::Changed { conflict: false, .. }));
            if started == Some(doc_id) {
                activated = true;
            }
        }
        assert!(activated, "3초 안에 3회 외부 변경 시 '외부에서 작성 중'이 켜져야 함");
        assert!(state.0.lock().unwrap().docs[&doc_id].writing.active);
    }

    #[test]
    fn stale_root_thread_does_not_overwrite_newer_tree_or_watcher() {
        let ws_a = TempRoot::new();
        let ws_b = TempRoot::new();
        fs::write(ws_a.0.join("a.md"), b"# A\n").unwrap();
        fs::write(ws_b.0.join("b.md"), b"# B\n").unwrap();

        let state = AppState::default();
        let watch = WatchState::default();
        let gen_a = {
            let mut inner = state.0.lock().unwrap();
            inner.set_root(ws_a.0.clone());
            inner.root_gen
        };

        // 루트 A 스캔 도중에 사용자가 빠르게 루트 B로 전환한 상황
        let emitted = Mutex::new(Vec::<String>::new());
        let debouncer_slot = Mutex::new(Option::<PathBuf>::None);

        let gen_b = {
            let mut inner = state.0.lock().unwrap();
            inner.set_root(ws_b.0.clone());
            inner.root_gen
        };

        // B가 먼저 트리와 감시자를 반영함
        assert!(apply_tree(&state, &watch, &ws_b.0, gen_b, crate::tree::scan, |t| {
            emitted.lock().unwrap().push(t.root_name);
        }));
        assert!(install_debouncer::<_, ()>(&state, &debouncer_slot, &ws_b.0, gen_b, |r| Ok(r.to_path_buf())).unwrap());

        // 뒤늦게 끝난 A 스레드가 트리와 감시자 반영을 시도함 → 무시되어야 함
        assert!(!apply_tree(&state, &watch, &ws_a.0, gen_a, crate::tree::scan, |t| {
            emitted.lock().unwrap().push(t.root_name);
        }), "이전 루트 A의 트리가 최신 루트 B를 덮어쓰면 안 됨");
        assert!(!install_debouncer::<_, ()>(&state, &debouncer_slot, &ws_a.0, gen_a, |r| Ok(r.to_path_buf())).unwrap(),
            "이전 루트 A가 감시자를 되돌리면 안 됨");

        assert_eq!(emitted.lock().unwrap().len(), 1);
        assert_eq!(debouncer_slot.lock().unwrap().as_deref(), Some(ws_b.0.as_path()));

        // A → B → A로 다시 돌아온 경우에도 오래된 gen_a 스레드는 무시되어야 함
        let gen_a2 = {
            let mut inner = state.0.lock().unwrap();
            inner.set_root(ws_a.0.clone());
            inner.root_gen
        };
        assert_ne!(gen_a, gen_a2);
        assert!(!install_debouncer::<_, ()>(&state, &debouncer_slot, &ws_a.0, gen_a, |r| Ok(r.to_path_buf())).unwrap());
        assert!(install_debouncer::<_, ()>(&state, &debouncer_slot, &ws_a.0, gen_a2, |r| Ok(r.to_path_buf())).unwrap());

        // 스캔 도중에 루트가 바뀐 경우에도 스캔 완료 후 emit이 차단되어야 함
        let mut emitted_during_race = false;
        assert!(!apply_tree(&state, &watch, &ws_a.0, gen_a2, |r| {
            let tree = crate::tree::scan(r);
            state.0.lock().unwrap().set_root(ws_b.0.clone());
            tree
        }, |_| { emitted_during_race = true; }));
        assert!(!emitted_during_race);
    }

    #[test]
    fn tree_schedule_for_new_root_is_not_blocked_by_previous_root() {
        let pending = AtomicU64::new(0);
        // 루트 1이 트리 갱신을 예약한 직후 루트 2로 전환되어 갱신이 필요해진 상황
        assert!(claim_tree_schedule(&pending, 1));
        assert!(!claim_tree_schedule(&pending, 1), "같은 루트의 중복 예약은 합쳐야 함");
        assert!(claim_tree_schedule(&pending, 2), "새 루트 세대의 예약이 이전 루트 때문에 막히면 안 됨");
        // 이전 루트(1) 타이머가 뒤늦게 끝나도 루트 2의 예약 플래그를 지우면 안 됨
        release_tree_schedule(&pending, 1);
        assert!(!claim_tree_schedule(&pending, 2), "루트 2의 예약이 아직 유효해야 함");
        release_tree_schedule(&pending, 2);
        assert!(claim_tree_schedule(&pending, 2));
    }

    #[test]
    fn unlink_then_recreate_within_retry_window_avoids_missing() {
        let ws = TempRoot::new();
        let path = ws.0.join("recreate.md");
        fs::write(&path, b"# v0\n").unwrap();
        let bytes = fs::read(&path).unwrap();
        let hash = blake3::hash(&bytes).to_hex().to_string();
        let decoded = fileio::decode(&bytes);

        let state = AppState::default();
        {
            let mut inner = state.0.lock().unwrap();
            inner.set_root(ws.0.clone());
            inner.new_doc(path.clone(), hash, decoded.text, decoded.info, bytes.len());
        }
        // 파일 삭제 후 220ms 뒤 새 파일 생성 (SPEC §6.2: 100ms 간격 최대 3회 재시도 = 300ms 창 안)
        fs::remove_file(&path).unwrap();
        let path2 = path.clone();
        let writer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(220));
            fs::write(&path2, b"# v1 recreated\n").unwrap();
        });
        let (outcome, _) = process_doc_event(&state, Instant::now());
        writer.join().unwrap();
        match outcome {
            RecheckOutcome::Changed { conflict: false, change } => {
                assert_eq!(change.text.as_deref(), Some("# v1 recreated\n"));
            }
            RecheckOutcome::Missing { .. } => panic!("300ms 재시도 창 안의 재생성이 Missing으로 판정됨"),
            _ => panic!("예상하지 못한 재검사 결과"),
        }
    }

    #[test]
    fn rename_from_another_directory_updates_doc() {
        let ws = TempRoot::new();
        let other = TempRoot::new();
        let path = ws.0.join("moved.md");
        fs::write(&path, b"# before\n").unwrap();
        let bytes = fs::read(&path).unwrap();
        let hash = blake3::hash(&bytes).to_hex().to_string();
        let decoded = fileio::decode(&bytes);

        let state = AppState::default();
        {
            let mut inner = state.0.lock().unwrap();
            inner.set_root(ws.0.clone());
            inner.new_doc(path.clone(), hash, decoded.text, decoded.info, bytes.len());
        }
        let staged = other.0.join("staged.tmp");
        fs::write(&staged, b"# moved in\n").unwrap();
        fs::rename(&staged, &path).unwrap();

        let (outcome, _) = process_doc_event(&state, Instant::now());
        match outcome {
            RecheckOutcome::Changed { conflict: false, change } => {
                assert_eq!(change.text.as_deref(), Some("# moved in\n"));
            }
            _ => panic!("다른 디렉터리에서 rename으로 옮겨온 문서가 반영되지 않음"),
        }
    }

    #[test]
    fn recreate_with_same_bytes_after_missing_clears_missing() {
        let ws = TempRoot::new();
        let path = ws.0.join("same.md");
        fs::write(&path, b"# same\n").unwrap();
        let bytes = fs::read(&path).unwrap();
        let hash = blake3::hash(&bytes).to_hex().to_string();
        let decoded = fileio::decode(&bytes);

        let state = AppState::default();
        {
            let mut inner = state.0.lock().unwrap();
            inner.set_root(ws.0.clone());
            inner.new_doc(path.clone(), hash, decoded.text, decoded.info, bytes.len());
        }
        fs::remove_file(&path).unwrap();
        let (outcome1, _) = process_doc_event(&state, Instant::now());
        assert!(matches!(outcome1, RecheckOutcome::Missing { .. }));

        // 같은 바이트로 다시 만들어졌을 때도 Missing이 해제되어야 한다
        fs::write(&path, b"# same\n").unwrap();
        let (outcome2, _) = process_doc_event(&state, Instant::now());
        assert!(
            matches!(outcome2, RecheckOutcome::Changed { conflict: false, .. }),
            "삭제 후 같은 바이트로 재생성 시 Ignored가 아니라 Missing 해제 이벤트가 나와야 함"
        );
    }

    #[test]
    fn hidden_folder_open_doc_is_watched_and_git_is_always_excluded() {
        let root = Path::new("/ws");
        let modify = EventKind::Modify(notify::event::ModifyKind::Data(notify::event::DataChange::Content));
        let create = EventKind::Create(notify::event::CreateKind::File);

        let classify = |show_hidden: bool, path: &PathBuf, kind: &EventKind| {
            let mut changed = Vec::new();
            let mut created = HashSet::new();
            let tree_hit = collect_event_paths(root, show_hidden, std::slice::from_ref(path), kind, &mut changed, &mut created);
            (changed.contains(path), tree_hit, created.contains(path))
        };

        // 1. 숨김 폴더(.secret/) 안 열린 문서: show_hidden=false여도 관심 경로로 수집되어 열린 문서 감시가 동작해야 함
        let secret_doc = PathBuf::from("/ws/.secret/plan.md");
        let (doc_hit, tree_hit, _) = classify(false, &secret_doc, &modify);
        assert!(doc_hit, "숨김 폴더 안 열린 문서는 제외 규칙보다 먼저 일치 검사되어 감시되어야 함");
        assert!(!tree_hit);

        // 2. .claude/·.github/·.cursor/ 문서: 열린 문서 감시 + 트리 갱신 + 자동 열기 후보 모두 동작
        let claude_doc = PathBuf::from("/ws/.claude/plans/p.md");
        let (doc_hit, tree_hit, created_hit) = classify(false, &claude_doc, &create);
        assert!(doc_hit);
        assert!(tree_hit, ".claude 폴더는 기본 표시 대상이므로 트리 갱신도 동작해야 함");
        assert!(created_hit);

        // 3. .secret/ 새 파일 생성: show_hidden=false면 트리 미갱신, show_hidden=true면 트리 갱신
        let (_, tree_off, created_off) = classify(false, &secret_doc, &create);
        let (_, tree_on, created_on) = classify(true, &secret_doc, &create);
        assert!(!tree_off && !created_off);
        assert!(tree_on && created_on);

        // 4. .git/ 내부는 열린 문서라도, show_hidden=true여도 항상 제외
        let git_file = PathBuf::from("/ws/.git/hooks/note.md");
        let (doc_hit, tree_hit, created_hit) = classify(true, &git_file, &create);
        assert!(!doc_hit, ".git/은 열린 문서라도 항상 제외");
        assert!(!tree_hit, ".git/은 show_hidden=true여도 항상 제외");
        assert!(!created_hit);
    }

    #[test]
    fn clean_utf8_replaced_by_utf16_bom_or_stable_cp949_is_accepted() {
        let ws = TempRoot::new();
        let path = ws.0.join("enc.md");
        fs::write(&path, b"# utf8\n").unwrap();
        let bytes = fs::read(&path).unwrap();
        let hash = blake3::hash(&bytes).to_hex().to_string();
        let decoded = fileio::decode(&bytes);

        let state = AppState::default();
        {
            let mut inner = state.0.lock().unwrap();
            inner.set_root(ws.0.clone());
            inner.new_doc(path.clone(), hash, decoded.text, decoded.info, bytes.len());
        }
        // 1) 정상 UTF-16LE BOM 파일로 교체 → WritingInProgress가 아니라 즉시 Changed + readOnly 반영
        let mut utf16 = vec![0xFF, 0xFE];
        for u in "# UTF16\r\n".encode_utf16() { utf16.extend_from_slice(&u.to_le_bytes()); }
        fs::write(&path, &utf16).unwrap();
        let (outcome1, _) = process_doc_event(&state, Instant::now());
        match outcome1 {
            RecheckOutcome::Changed { conflict: false, change } => {
                assert_eq!(change.text_info.encoding, TextEncoding::Utf16Le);
                assert!(change.text_info.read_only.is_some());
            }
            other => panic!("UTF-16LE BOM 교체가 정상 반영되지 않음: {:?}", std::mem::discriminant(&other)),
        }

        // 2) 다시 UTF-8로 복원 후, 안정된 CP949 파일로 교체 → 1회 재확인 뒤 정상 반영
        fs::write(&path, b"# utf8 again\n").unwrap();
        let _ = process_doc_event(&state, Instant::now());
        let (cp, _, _) = encoding_rs::EUC_KR.encode("# 한글 CP949\r\n");
        fs::write(&path, cp.as_ref()).unwrap();
        let (outcome2, _) = process_doc_event(&state, Instant::now());
        match outcome2 {
            RecheckOutcome::Changed { conflict: false, change } => {
                assert_eq!(change.text_info.encoding, TextEncoding::Cp949);
                assert_eq!(change.text.as_deref(), Some("# 한글 CP949\n"));
            }
            other => panic!("안정된 CP949 교체가 정상 반영되지 않음: {:?}", std::mem::discriminant(&other)),
        }
    }

    #[test]
    fn dirty_doc_deleted_then_recreated_clears_missing_and_emits_conflict() {
        let ws = TempRoot::new();
        let path = ws.0.join("dirty.md");
        fs::write(&path, b"# orig\n").unwrap();
        let bytes = fs::read(&path).unwrap();
        let hash = blake3::hash(&bytes).to_hex().to_string();
        let decoded = fileio::decode(&bytes);

        let state = AppState::default();
        let doc_id = {
            let mut inner = state.0.lock().unwrap();
            inner.set_root(ws.0.clone());
            let id = inner.new_doc(path.clone(), hash, decoded.text, decoded.info, bytes.len());
            inner.docs.get_mut(&id).unwrap().edited_rev = 2;
            id
        };
        fs::remove_file(&path).unwrap();
        let (o1, _) = process_doc_event(&state, Instant::now());
        assert!(matches!(o1, RecheckOutcome::Missing { .. }));
        assert!(state.0.lock().unwrap().docs[&doc_id].missing);

        fs::write(&path, b"# recreated\n").unwrap();
        let (o2, _) = process_doc_event(&state, Instant::now());
        assert!(matches!(o2, RecheckOutcome::Changed { conflict: true, .. }));
        assert!(!state.0.lock().unwrap().docs[&doc_id].missing, "재생성 시 Rust 세션의 missing 플래그가 해제되어야 함");
    }
}
