//! JS에서 invoke로 부르는 명령 (SPEC §2.5). 얇게 유지하고 실제 처리는 다른 모듈에 둔다.

use crate::open_queue::{self, OpenRequest};
use crate::paths::{self, PathDenied};
use crate::state::{local_base, AppState};
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, State};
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
    recoveries: Vec<crate::save::RecoveryItem>,
}

/// 새 문서 채택 결과. JS는 자신이 보낸 마지막 열기 요청의 응답만 채택한다.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocLoaded {
    doc_id: u64,
    /// 표시용 파일 이름
    name: String,
    /// 루트 기준 문서 상대 경로 ('/' 구분). 트리 강조·링크 표시에 사용
    rel: String,
    /// 루트 기준 문서 폴더 상대 경로 ('/' 구분). 이미지 URL 계산에 사용
    dir_rel: String,
    grant: String,
    html: String,
    frontmatter: Option<crate::frontmatter::FrontMatter>,
    disk_hash: String,
    text: String,
    text_info: crate::fileio::TextInfo,
    line_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderOpened {
    root_name: String,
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
    // 준비 상태 전환과 초기 대기열 인출을 같은 임계 구역에서 (open_queue::push와 경합 없음)
    let mut inner = state.0.lock().unwrap();
    inner.ui_ready = true;
    let pending = std::mem::take(&mut inner.pending_opens);
    ReadyInfo {
        local_base: local_base(),
        platform: if cfg!(windows) { "windows" } else if cfg!(target_os = "macos") { "macos" } else { "other" },
        pending,
        p2_case: selftest_path().and_then(|_| std::env::var("MDV_P2_CASE").ok()),
        recoveries: crate::edit::recoveries(&app),
        selftest: selftest_path().is_some(),
    }
}

/// OS·대화상자가 승인한 열기 요청을 처리한다. 루트 밖 파일이면 루트를 전환한다.
#[tauri::command]
pub async fn open_doc(request_id: u64, app: AppHandle, state: State<'_, AppState>) -> Result<DocLoaded, CmdError> {
    let (path, explicit_root) = take_request(&state, request_id)?;
    load_with_root(&app, path, explicit_root, true, &state).await
}

/// 폴더 열기 요청: 그 폴더를 새 워크스페이스 루트로 삼는다 (이전 grant·감시 종료).
#[tauri::command]
pub fn open_folder(request_id: u64, app: AppHandle, state: State<'_, AppState>) -> Result<FolderOpened, CmdError> {
    let (path, explicit_root) = take_request(&state, request_id)?;
    let target = explicit_root.unwrap_or(path);
    if !target.is_dir() {
        return Err(CmdError::new("PathDenied", "폴더가 아닙니다"));
    }
    let (changed, root_gen) = {
        let mut inner = state.0.lock().unwrap();
        inner.docs.clear();
        let changed = inner.set_root(target.clone());
        (changed, inner.root_gen)
    };
    if changed {
        crate::watcher::activate(&app, target.clone(), root_gen);
    } else {
        crate::watcher::emit_tree(&app, &target, root_gen);
    }
    Ok(FolderOpened { root_name: target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default() })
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
        let app2 = app.clone();
        std::thread::spawn(move || {
            crate::watcher::emit_tree(&app2, &root, root_gen);
        });
    }
}

fn take_request(state: &State<'_, AppState>, request_id: u64) -> Result<(PathBuf, Option<PathBuf>), CmdError> {
    let grant = state
        .0
        .lock()
        .unwrap()
        .take_open(request_id)
        .ok_or_else(|| CmdError::new("PathDenied", "알 수 없거나 이미 사용한 열기 요청"))?;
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
pub async fn open_in_root(rel: String, app: AppHandle, state: State<'_, AppState>) -> Result<DocLoaded, CmdError> {
    let root = state.0.lock().unwrap().root.clone().ok_or_else(|| CmdError::new("PathDenied", "활성 루트 없음"))?;
    let path = paths::resolve_existing(&root, &root, &rel).map_err(|e| match e {
        PathDenied::NotFound => CmdError::new("NotFound", "문서가 없습니다 (삭제되었을 수 있음)"),
        _ => CmdError::new("PathDenied", "작업 폴더 밖의 문서"),
    })?;
    load(&app, path, false, &state).await
}

/// 문서 안의 상대 링크로 다른 문서를 연다. 현재 루트 밖으로는 나갈 수 없다 (루트 전환 권한 없음).
#[tauri::command]
pub async fn open_link(doc_id: u64, href: String, app: AppHandle, state: State<'_, AppState>) -> Result<DocLoaded, CmdError> {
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
    load(&app, path, false, &state).await
}

pub(crate) async fn load(app: &AppHandle, path: PathBuf, may_switch_root: bool, state: &State<'_, AppState>) -> Result<DocLoaded, CmdError> {
    load_with_root(app, path, None, may_switch_root, state).await
}

pub(crate) async fn load_with_root(
    app: &AppHandle,
    path: PathBuf,
    explicit_root: Option<PathBuf>,
    may_switch_root: bool,
    state: &State<'_, AppState>,
) -> Result<DocLoaded, CmdError> {
    if !paths::is_markdown(&path) {
        return Err(CmdError::new("PathDenied", "Markdown 파일(.md, .markdown)만 열 수 있습니다"));
    }
    let p = path.clone();
    let (bytes, decoded, rendered) = tauri::async_runtime::spawn_blocking(move || {
        let bytes = crate::fileio::read_stable(&p, 4)?
            .ok_or_else(|| std::io::Error::other("파일이 계속 바뀌는 중이라 읽지 못했습니다"))?;
        let decoded = crate::fileio::decode(&bytes);
        let rendered = crate::render::render(&decoded.text);
        Ok::<_, std::io::Error>((bytes, decoded, rendered))
    })
    .await
    .map_err(|e| CmdError::new("IoError", e.to_string()))?
    .map_err(|e| CmdError::new("IoError", e.to_string()))?;

    let disk_hash = blake3::hash(&bytes).to_hex().to_string();
    let (loaded, activate_root) = {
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
        let rel_of = |p: &std::path::Path| {
            p.strip_prefix(&root)
                .map(|r| r.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/"))
                .unwrap_or_default()
        };
        let rel = rel_of(&path);
        let dir_rel = path.parent().map(rel_of).unwrap_or_default();
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let text_info = decoded.info.clone();
        let doc_id = inner.new_doc(path, disk_hash.clone(), decoded.text.clone(), decoded.info);
        let loaded = DocLoaded {
            doc_id,
            name,
            rel,
            dir_rel,
            grant: inner.grant.clone(),
            html: rendered.html,
            frontmatter: rendered.frontmatter,
            disk_hash,
            text: decoded.text,
            text_info,
            line_count: rendered.line_count,
        };
        (loaded, switched.then_some((root, inner.root_gen)))
    };
    if let Some((root, root_gen)) = activate_root {
        crate::watcher::activate(app, root, root_gen);
    }
    Ok(loaded)
}

/// 폴더 열기 대화상자. 고른 폴더는 열기 요청으로 등록되어 `open://request` 이벤트로 돌아온다.
#[tauri::command]
pub async fn pick_folder(app: AppHandle) {
    if let Some(path) = app.dialog().file().blocking_pick_folder().and_then(|p| p.into_path().ok()) {
        open_queue::push(&app, path);
    }
}

/// 열기 대화상자. 고른 경로는 열기 요청으로 등록되어 `open://request` 이벤트로 돌아온다.
#[tauri::command]
pub async fn pick_open(app: AppHandle) {
    let picked = app.dialog().file().add_filter("Markdown", &["md", "markdown"]).blocking_pick_file();
    if let Some(path) = picked.and_then(|p| p.into_path().ok()) {
        open_queue::push(&app, path);
    }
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
