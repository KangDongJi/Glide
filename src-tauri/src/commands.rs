//! JS에서 invoke로 부르는 명령 (SPEC §2.5). 얇게 유지하고 실제 처리는 다른 모듈에 둔다.

use crate::open_queue::{self, OpenRequest};
use crate::paths::{self, PathDenied};
use crate::state::{local_base, AppState};
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadyInfo {
    local_base: &'static str,
    platform: &'static str,
    /// UI 준비 전에 들어온 열기 요청. 준비 이후 요청은 `open://request` 이벤트로만 온다 (정확히 한 번 전달).
    pending: Vec<OpenRequest>,
    /// 디버그 빌드 + MDV_SELFTEST 환경 변수가 있을 때만 true
    selftest: bool,
    p2_case: Option<String>,
    p11_case: Option<String>,
    recoveries: Vec<crate::save::RecoveryItem>,
}

/// 새 문서 채택 결과. JS는 자신이 보낸 마지막 열기 요청의 응답만 채택한다.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocLoaded {
    doc_id: u64,
    /// 문서를 다시 열 때 표시 설정을 복원하는 불투명 ID
    view_key: String,
    root_gen: u64,
    replaced_doc_id: Option<u64>,
    /// 표시용 파일 이름
    name: String,
    /// 루트 기준 문서 상대 경로 ('/' 구분). 트리 강조·링크 표시에 사용
    rel: String,
    /// 루트 기준 문서 폴더 상대 경로 ('/' 구분). 이미지 URL 계산에 사용
    dir_rel: String,
    grant: String,
    html: Option<String>,
    frontmatter: Option<crate::frontmatter::FrontMatter>,
    disk_hash: String,
    text: String,
    text_info: crate::fileio::TextInfo,
    line_count: usize,
    modified_at: Option<u64>,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Opened {
    New(DocLoaded),
    #[serde(rename_all = "camelCase")]
    Existing { doc_id: u64, already_open: bool },
}

#[derive(Clone, Copy)]
pub(crate) enum TabSlot {
    New,
    ReplaceClean(u64),
    SaveAs(u64),
}

impl TabSlot {
    fn replaced(self, inner: &crate::state::Inner) -> Option<u64> {
        match self {
            Self::New => None,
            Self::SaveAs(id) => inner.docs.contains_key(&id).then_some(id),
            Self::ReplaceClean(id) => inner.docs.get(&id).filter(|doc|
                !doc.is_dirty() && !doc.must_write && !doc.saves.lock().unwrap().is_running()
            ).map(|_| id),
        }
    }
}

pub(crate) fn file_mtime_secs(path: &std::path::Path) -> Option<u64> {
    std::fs::metadata(path)
        .ok()?
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderOpened {
    root_name: String,
    root_gen: u64,
    switched: bool,
}

#[derive(Debug, Serialize)]
pub struct CmdError {
    pub(crate) code: &'static str,
    pub(crate) message: String,
}

impl CmdError {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

fn selftest_path() -> Option<String> {
    if cfg!(debug_assertions) {
        std::env::var("MDV_SELFTEST").ok().filter(|p| !p.is_empty())
    } else {
        None
    }
}

#[tauri::command]
pub fn app_ready(app: AppHandle, state: State<'_, AppState>) -> ReadyInfo {
    // 준비 상태 전환과 초기 대기열 인출을 같은 임계 구역에서 처리하고, 디스크 조회 전 락을 해제한다.
    let pending = {
        let mut inner = state.0.lock().unwrap();
        inner.ui_ready = true;
        std::mem::take(&mut inner.pending_opens)
    };
    let selftest = selftest_path().is_some();
    ReadyInfo {
        local_base: local_base(),
        platform: if cfg!(windows) { "windows" } else if cfg!(target_os = "macos") { "macos" } else { "other" },
        pending,
        p2_case: selftest.then(|| std::env::var("MDV_P2_CASE").ok()).flatten(),
        p11_case: selftest.then(|| std::env::var("MDV_P11_CASE").ok()).flatten(),
        recoveries: crate::edit::recoveries(&app),
        selftest,
    }
}

/// OS·대화상자가 승인한 열기 요청을 처리한다. 루트 밖 파일이면 루트를 전환한다.
#[tauri::command]
pub async fn open_doc(
    request_id: u64, allow_root_switch: Option<bool>, replace_doc_id: Option<u64>,
    app: AppHandle, state: State<'_, AppState>,
) -> Result<Opened, CmdError> {
    let (path, mut explicit_root) = take_request(&state, request_id, allow_root_switch.unwrap_or(true), false)?;
    if explicit_root.is_none() && state.0.lock().unwrap().root.is_none() {
        explicit_root = crate::session::last_root(&app).filter(|root| paths::is_within(root, &path));
    }
    let slot = replace_doc_id.map_or(TabSlot::New, TabSlot::ReplaceClean);
    load_with_root(&app, path, explicit_root, true, slot, false, &state).await
}

/// 폴더 열기 요청: 그 폴더를 새 워크스페이스 루트로 삼는다 (이전 grant·감시 종료).
#[tauri::command]
pub fn open_folder(
    request_id: u64, allow_root_switch: Option<bool>, app: AppHandle, state: State<'_, AppState>,
) -> Result<FolderOpened, CmdError> {
    let (path, explicit_root) = take_request(&state, request_id, allow_root_switch.unwrap_or(true), true)?;
    let target = explicit_root.unwrap_or(path);
    if !target.is_dir() {
        return Err(CmdError::new("PathDenied", "폴더가 아닙니다"));
    }
    let (changed, root_gen) = {
        let mut inner = state.0.lock().unwrap();
        let changed = inner.set_root(target.clone());
        (changed, inner.root_gen)
    };
    if changed {
        app.state::<crate::search::SearchState>().invalidate();
        crate::watcher::activate(&app, target.clone(), root_gen);
    } else {
        crate::watcher::emit_tree(&app, &target, root_gen);
    }
    crate::session::record_opened(&app, &target, Some(&target), true);
    Ok(FolderOpened {
        root_name: target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        root_gen,
        switched: changed,
    })
}

/// 트리 숨김 폴더 표시 토글 (SPEC §3.2, §10 P3a+). `.git`은 항상 제외한다.
#[tauri::command]
pub fn set_show_hidden(show: bool, app: AppHandle, state: State<'_, AppState>) {
    let target = {
        let mut inner = state.0.lock().unwrap();
        if inner.show_hidden == show {
            return;
        }
        inner.show_hidden = show;
        inner.root.clone().map(|r| (r, inner.root_gen))
    };
    if let Some((root, root_gen)) = target {
        app.state::<crate::search::SearchState>().invalidate();
        let app2 = app.clone();
        std::thread::spawn(move || {
            crate::watcher::emit_tree(&app2, &root, root_gen);
            let _ = tauri::Emitter::emit_to(&app2, "main", "workspace://links-updated", serde_json::json!({}));
        });
    }
}

fn take_request(
    state: &State<'_, AppState>, request_id: u64, allow_switch: bool, folder: bool,
) -> Result<(PathBuf, Option<PathBuf>), CmdError> {
    let grant = {
        let mut inner = state.0.lock().unwrap();
        inner.take_open(request_id)
            .ok_or_else(|| CmdError::new("PathDenied", "알 수 없거나 이미 사용한 열기 요청"))?
    };
    // 파일 시스템 canonicalize는 AppState 락 밖에서 수행한다.
    let resolved = resolve_request(grant.clone());
    let mut inner = state.0.lock().unwrap();
    let (path, explicit_root) = match resolved {
        Ok(resolved) => resolved,
        Err(err) => {
            let outside = err.code == "NotFound" && grant.root.is_none() && inner.root.as_ref().is_some_and(|root|
                grant.path.parent().and_then(|parent| parent.canonicalize().ok())
                    .is_some_and(|parent| !paths::is_within(root, &parent))
            );
            if outside && !allow_switch {
                inner.open_grants.insert(request_id, grant);
                return Err(CmdError::new("RootSwitchRequired", "작업 폴더를 바꿔야 합니다"));
            }
            return Err(err);
        }
    };
    let target_root = if folder { Some(explicit_root.as_ref().unwrap_or(&path)) } else { explicit_root.as_ref() };
    if !folder && target_root.is_some_and(|root| !paths::is_within(root, &path)) {
        return Err(CmdError::new("PathDenied", "지정한 작업 폴더 밖의 문서입니다"));
    }
    let switches = inner.root.as_ref().is_some_and(|active| {
        target_root.map_or_else(|| !paths::is_within(active, &path), |target| target != active)
    });
    if switches && !allow_switch {
        inner.open_grants.insert(request_id, grant);
        return Err(CmdError::new("RootSwitchRequired", "작업 폴더를 바꿔야 합니다"));
    }
    Ok((path, explicit_root))
}

fn resolve_request(grant: crate::state::OpenGrant) -> Result<(PathBuf, Option<PathBuf>), CmdError> {
    let explicit_root = match grant.root {
        Some(r) => {
            let r = r.canonicalize().map_err(|_| CmdError::new("NotFound", "지정한 작업 폴더를 찾을 수 없습니다"))?;
            if !r.is_dir() {
                return Err(CmdError::new("PathDenied", "지정한 --root 경로가 폴더가 아닙니다"));
            }
            Some(r)
        }
        None => None,
    };
    let raw_path = if !grant.path.exists() && grant.path.is_relative() {
        if let Some(ref r) = explicit_root {
            let joined = r.join(&grant.path);
            if joined.exists() { joined } else { grant.path }
        } else {
            grant.path
        }
    } else {
        grant.path
    };
    let path = raw_path.canonicalize().map_err(|_| CmdError::new("NotFound", "대상 파일 또는 폴더를 찾을 수 없습니다"))?;
    Ok((path, explicit_root))
}

/// 왼쪽 트리에서 문서 열기: 루트 기준 상대 경로, 루트 안에서만.
#[tauri::command]
pub async fn open_in_root(rel: String, background: Option<bool>, replace_doc_id: Option<u64>, app: AppHandle, state: State<'_, AppState>) -> Result<Opened, CmdError> {
    let root = state.0.lock().unwrap().root.clone().ok_or_else(|| CmdError::new("PathDenied", "활성 루트 없음"))?;
    let path = paths::resolve_existing(&root, &root, &rel).map_err(|e| match e {
        PathDenied::NotFound => CmdError::new("NotFound", "문서가 없습니다 (삭제되었을 수 있음)"),
        _ => CmdError::new("PathDenied", "작업 폴더 밖의 문서"),
    })?;
    let slot = replace_doc_id.map_or(TabSlot::New, TabSlot::ReplaceClean);
    load_with_root(&app, path, None, false, slot, background.unwrap_or(false), &state).await
}

/// 문서 안의 상대 링크로 다른 문서를 연다. 현재 루트 밖으로는 나갈 수 없다 (루트 전환 권한 없음).
#[tauri::command]
pub async fn open_link(doc_id: u64, href: String, replace_doc_id: Option<u64>, app: AppHandle, state: State<'_, AppState>) -> Result<Opened, CmdError> {
    let (root, base_dir) = {
        let inner = state.0.lock().unwrap();
        let doc = inner.docs.get(&doc_id).ok_or_else(|| CmdError::new("NotFound", "닫힌 문서의 링크"))?;
        let root = inner.root.clone().ok_or_else(|| CmdError::new("PathDenied", "활성 루트 없음"))?;
        let base_dir = doc.path.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| root.clone());
        (root, base_dir)
    };
    let rel = percent_encoding::percent_decode_str(&href)
        .decode_utf8()
        .map_err(|_| CmdError::new("PathDenied", "잘못된 링크 인코딩"))?;
    let path = paths::resolve_markdown_link(&root, &base_dir, &rel).map_err(|e| match e {
        PathDenied::NotFound => CmdError::new("NotFound", "링크 대상 문서가 없습니다"),
        _ => CmdError::new("PathDenied", "작업 폴더 밖의 문서는 링크로 열 수 없습니다"),
    })?;
    load(&app, path, replace_doc_id.map_or(TabSlot::New, TabSlot::ReplaceClean), &state).await
}

pub(crate) async fn load(app: &AppHandle, path: PathBuf, slot: TabSlot, state: &State<'_, AppState>) -> Result<Opened, CmdError> {
    load_with_root(app, path, None, false, slot, false, state).await
}

async fn load_with_root(
    app: &AppHandle, path: PathBuf, explicit_root: Option<PathBuf>, may_switch_root: bool,
    slot: TabSlot, background: bool, state: &State<'_, AppState>,
) -> Result<Opened, CmdError> {
    if !paths::is_markdown(&path) {
        return Err(CmdError::new("PathDenied", "Markdown 파일(.md, .markdown)만 열 수 있습니다"));
    }
    {
        let inner = state.0.lock().unwrap();
        if explicit_root.as_ref().is_none_or(|root| Some(root) == inner.root.as_ref()) {
            if let Some(&doc_id) = inner.doc_paths.get(&path) {
                return Ok(Opened::Existing { doc_id, already_open: true });
            }
        }
    }
    let p = path.clone();
    let (disk_hash, byte_len, decoded, rendered, modified_at) = tauri::async_runtime::spawn_blocking(move || {
        let bytes = crate::fileio::read_stable(&p, 4)?
            .ok_or_else(|| std::io::Error::other("파일이 계속 바뀌는 중이라 읽지 못했습니다"))?;
        let modified_at = file_mtime_secs(&p);
        let byte_len = bytes.len();
        let disk_hash = blake3::hash(&bytes).to_hex().to_string();
        let decoded = crate::fileio::decode_owned(bytes);
        let rendered = (!background).then(|| crate::render::render(&decoded.text));
        Ok::<_, std::io::Error>((disk_hash, byte_len, decoded, rendered, modified_at))
    })
    .await
    .map_err(|e| CmdError::new("IoError", e.to_string()))?
    .map_err(|e| CmdError::new("IoError", e.to_string()))?;

    let shared_text = std::sync::Arc::<str>::from(decoded.text.as_str());
    let (html, frontmatter, line_count) = match rendered {
        Some(result) => (Some(result.html), result.frontmatter, result.line_count),
        None => (None, None, decoded.text.lines().count()),
    };
    let (loaded, activate_root, root_for_session, path_for_session) = {
        let mut inner = state.0.lock().unwrap();
        let switched = if let Some(explicit) = explicit_root {
            if !paths::is_within(&explicit, &path) {
                return Err(CmdError::new("PathDenied", "지정한 작업 폴더 밖의 문서입니다"));
            }
            inner.set_root(explicit)
        } else {
            may_switch_root && inner.ensure_root_for(&path)
        };
        let root = inner.root.clone().ok_or_else(|| CmdError::new("PathDenied", "활성 루트 없음"))?;
        if !paths::is_within(&root, &path) {
            return Err(CmdError::new("PathDenied", "작업 폴더 밖의 문서"));
        }
        if let Some(&doc_id) = inner.doc_paths.get(&path) {
            return Ok(Opened::Existing { doc_id, already_open: true });
        }
        let replaced_doc_id = slot.replaced(&inner);
        if inner.docs.len() >= crate::tabs::MAX_TABS && replaced_doc_id.is_none() {
            return Err(CmdError::new("TabLimit", "최대 20개까지 열 수 있습니다. 탭을 닫아 주세요"));
        }
        if let Some(id) = replaced_doc_id {
            inner.close_doc(id);
        }
        let rel = paths::rel_slash(&root, &path).unwrap_or_default();
        let dir_rel = path.parent().and_then(|p| paths::rel_slash(&root, p)).unwrap_or_default();
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let text_info = decoded.info.clone();
        let previous_active = inner.active_doc;
        let doc_id = inner.new_doc(path.clone(), disk_hash.clone(), shared_text, decoded.info, byte_len);
        if background { inner.active_doc = previous_active; }
        let loaded = DocLoaded {
            doc_id,
            view_key: crate::session::id_for_path(&path),
            root_gen: inner.root_gen,
            replaced_doc_id,
            name,
            rel,
            dir_rel,
            grant: inner.grant.clone(),
            html,
            frontmatter,
            disk_hash,
            text: decoded.text,
            text_info,
            line_count,
            modified_at,
        };
        (loaded, switched.then_some((root.clone(), inner.root_gen)), root, path)
    };
    if let Some((root, root_gen)) = activate_root {
        app.state::<crate::search::SearchState>().invalidate();
        crate::watcher::activate(app, root, root_gen);
    }
    crate::session::record_opened(app, &path_for_session, Some(&root_for_session), false);
    crate::timeline::trim_all(state);
    Ok(Opened::New(loaded))
}

/// 폴더 열기 대화상자. 고른 폴더는 열기 요청으로 등록되어 `open://request` 이벤트로 돌아온다.
#[tauri::command]
pub async fn pick_folder(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        if let Some(path) = app.dialog().file().blocking_pick_folder().and_then(|p| p.into_path().ok()) {
            open_queue::push(&app, path);
        }
    }).await;
}

/// 열기 대화상자. 고른 경로는 열기 요청으로 등록되어 `open://request` 이벤트로 돌아온다.
#[tauri::command]
pub async fn pick_open(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let picked = app.dialog().file().add_filter("Markdown", &["md", "markdown"]).blocking_pick_file();
        if let Some(path) = picked.and_then(|p| p.into_path().ok()) {
            open_queue::push(&app, path);
        }
    }).await;
}

#[tauri::command]
pub fn open_external(url: String, app: AppHandle) -> Result<(), CmdError> {
    let parsed = url::Url::parse(&url).map_err(|e| CmdError::new("PathDenied", e.to_string()))?;
    if !matches!(parsed.scheme(), "http" | "https" | "mailto") {
        return Err(CmdError::new("PathDenied", "허용되지 않은 URL 스킴"));
    }
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| CmdError::new("IoError", e.to_string()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteImages {
    /// 이 문서의 원격 이미지 주소 접두사: `<mdlocal base>/r-<grant>/<docId>/` + 퍼센트 인코딩한 원격 URL
    base: String,
}

/// 사용자가 배너에서 "원격 이미지 보기"를 누른 문서 세션에서만 원격 이미지를 허용한다 (SPEC §2.4, §13 #8 안 A).
/// 문서를 다시 열면 새 세션이라 다시 차단된다.
#[tauri::command]
pub fn allow_remote_images(doc_id: u64, state: State<'_, AppState>) -> Result<RemoteImages, CmdError> {
    let mut inner = state.0.lock().unwrap();
    let grant = inner.grant.clone();
    let doc = inner.docs.get_mut(&doc_id).ok_or_else(|| CmdError::new("NotFound", "닫힌 문서입니다"))?;
    doc.allow_remote = true;
    Ok(RemoteImages { base: format!("{}/r-{}/{}/", local_base(), grant, doc_id) })
}

/// 워크스페이스 안의 파일·폴더를 Finder/탐색기에서 표시한다 (SPEC §2.5, §3.2, §6.4).
#[tauri::command]
pub fn reveal_path(rel: String, app: AppHandle, state: State<'_, AppState>) -> Result<(), CmdError> {
    let root = state.0.lock().unwrap().root.clone().ok_or_else(|| CmdError::new("PathDenied", "활성 루트 없음"))?;
    let trimmed = rel.trim();
    let target = if trimmed.is_empty() {
        root.clone()
    } else {
        let rel_path = std::path::Path::new(trimmed);
        for c in rel_path.components() {
            if matches!(c, std::path::Component::RootDir | std::path::Component::Prefix(_)) {
                return Err(CmdError::new("PathDenied", "작업 폴더 밖의 경로입니다"));
            }
        }
        let canon = root.join(rel_path).canonicalize().map_err(|_| CmdError::new("NotFound", "대상 경로가 없습니다"))?;
        if !paths::is_within(&root, &canon) {
            return Err(CmdError::new("PathDenied", "작업 폴더 밖의 경로입니다"));
        }
        canon
    };
    app.opener()
        .reveal_item_in_dir(&target)
        .map_err(|_| CmdError::new("IoError", "파일 탐색기에서 열 수 없습니다"))
}

/// 트리 항목을 OS 파일 목록 또는 절대 경로 텍스트로 복사한다 (SPEC §3.2).
#[tauri::command]
pub fn copy_tree_item(rel: String, root_gen: u64, as_file: bool, state: State<'_, AppState>) -> Result<(), CmdError> {
    let changed = || CmdError::new("PathDenied", "작업 폴더가 변경되었습니다");
    let root = {
        let inner = state.0.lock().unwrap();
        if inner.root_gen != root_gen {
            return Err(changed());
        }
        inner.root.clone().ok_or_else(|| CmdError::new("PathDenied", "활성 루트 없음"))?
    };
    let not_found = || CmdError::new("NotFound", "복사할 경로가 없습니다");
    let target = paths::resolve_tree_item(&root, &rel).map_err(|err| match err {
        PathDenied::NotFound => not_found(),
        _ => CmdError::new("PathDenied", "작업 폴더 밖의 경로입니다"),
    })?;
    let kind = target.metadata().map_err(|_| not_found())?.file_type();
    if as_file && !(kind.is_file() && paths::is_markdown(&target)) {
        return Err(CmdError::new("PathDenied", "Markdown 파일만 복사할 수 있습니다"));
    }
    if !kind.is_file() && !kind.is_dir() {
        return Err(CmdError::new("PathDenied", "파일 또는 폴더 경로만 복사할 수 있습니다"));
    }

    let target = dunce::simplified(&target);
    let clipboard_error = |err| CmdError::new("ClipboardUnavailable", format!("클립보드에 복사하지 못했습니다: {err}"));
    let mut clipboard = arboard::Clipboard::new().map_err(clipboard_error)?;
    let inner = state.0.lock().unwrap();
    if !inner.is_current_root(&root, root_gen) {
        return Err(changed());
    }
    if as_file {
        clipboard.set().file_list(&[target]).map_err(clipboard_error)
    } else {
        clipboard.set_text(target.to_string_lossy()).map_err(clipboard_error)
    }
}

/// 워크스페이스 안에 새 Markdown 문서를 배타 생성(`create_new`)하고 연다 (SPEC §2.6.3, §3.2).
#[tauri::command]
pub async fn create_doc(
    dir_rel: String,
    name: String,
    replace_doc_id: Option<u64>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Opened, CmdError> {
    let root = state.0.lock().unwrap().root.clone().ok_or_else(|| CmdError::new("PathDenied", "활성 루트 없음"))?;
    let clean = name.trim();
    if clean.is_empty()
        || clean == "."
        || clean == ".."
        || clean.contains('/')
        || clean.contains('\\')
        || clean.contains('\0')
        || clean.chars().any(|c| c.is_control())
    {
        return Err(CmdError::new("PathDenied", "올바르지 않은 파일 이름입니다"));
    }
    let upper_stem = clean.split('.').next().unwrap_or("").to_ascii_uppercase();
    if matches!(
        upper_stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    ) {
        return Err(CmdError::new("PathDenied", "예약된 파일 이름은 사용할 수 없습니다"));
    }
    let final_name = if paths::is_markdown(std::path::Path::new(clean)) {
        clean.to_string()
    } else {
        format!("{clean}.md")
    };
    let root_for_write = root.clone();
    let canon = crate::edit::blocking(move || {
        let parent = if dir_rel.trim().is_empty() {
            root_for_write.clone()
        } else {
            let p = std::path::Path::new(dir_rel.trim());
            for c in p.components() {
                if matches!(c, std::path::Component::RootDir | std::path::Component::Prefix(_)) {
                    return Err(CmdError::new("PathDenied", "작업 폴더 밖에는 만들 수 없습니다"));
                }
            }
            let canon = root_for_write.join(p).canonicalize().map_err(|_| CmdError::new("NotFound", "대상 폴더가 없습니다"))?;
            if !canon.is_dir() || !paths::is_within(&root_for_write, &canon) {
                return Err(CmdError::new("PathDenied", "작업 폴더 밖에는 만들 수 없습니다"));
            }
            canon
        };
        let target = parent.join(&final_name);
        let title = std::path::Path::new(&final_name).file_stem().and_then(|s| s.to_str()).unwrap_or("새 문서");
        let initial = format!("# {title}\n\n");
        crate::save::write_new(&target, initial.as_bytes()).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                CmdError::new("AlreadyExists", "같은 이름의 파일이 이미 있습니다")
            } else {
                CmdError::new("IoError", "새 문서를 만들지 못했습니다")
            }
        })?;
        target.canonicalize().map_err(|_| CmdError::new("IoError", "새 문서 경로 확인 실패"))
    }).await?;
    let (root_gen, show_hidden) = {
        let inner = state.0.lock().unwrap();
        (inner.root_gen, inner.show_hidden)
    };
    crate::edit::update_links(&app, &root, root_gen, show_hidden, canon.clone());
    load(&app, canon, replace_doc_id.map_or(TabSlot::New, TabSlot::ReplaceClean), &state).await
}

/// 인쇄 대화상자. macOS WKWebView는 `window.print()`를 무시하므로 네이티브 API를 쓴다 (SPEC §6.5).
#[tauri::command]
pub fn print_doc(window: tauri::WebviewWindow) -> Result<(), CmdError> {
    window.print().map_err(|e| CmdError::new("IoError", e.to_string()))
}

/// 디버그 빌드 전용: UI가 실제로 렌더링한 결과를 JSON으로 원자적 기록한다. 릴리스에서는 아무것도 하지 않는다.
#[tauri::command]
pub fn debug_report(report: serde_json::Value) {
    if let Some(p) = selftest_path() {
        let dest = PathBuf::from(&p);
        let bytes = serde_json::to_vec(&report).unwrap_or_default();
        let tmp = dest.with_extension(format!("tmp-{}", uuid::Uuid::new_v4()));
        if std::fs::write(&tmp, &bytes).is_ok() {
            if std::fs::rename(&tmp, &dest).is_err() {
                let _ = std::fs::remove_file(&tmp);
                let _ = std::fs::write(&dest, &bytes);
            }
        }
    }
}

/// 권한 시험용: 등록돼 있지만 capability에서 허용하지 않은 명령. 호출하면 거부되어야 한다 (SPEC §10 P1a).
#[tauri::command]
pub fn debug_unpermitted() -> &'static str {
    "이 응답이 보이면 권한 설정 오류"
}
