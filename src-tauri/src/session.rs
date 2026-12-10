//! 세션 저장·복원: 최근 파일과 작업 폴더, 창 위치·크기, 패널 상태, 문서별 스크롤 앵커, 테마 (SPEC §8.2).
//!
//! - 전체 파일 경로는 Rust의 `session.json`에만 보관하고, WebView에는 표시 이름과 불투명 ID만 전달한다.
//! - 루트별 열린 탭은 루트가 확인된 뒤 복원한다 (§8.1, §14.5).

use crate::commands::CmdError;
use crate::open_queue::{self, OpenRequest};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Window};

const MAX_RECENT_FILES: usize = 20;
const MAX_RECENT_FOLDERS: usize = 8;
const MAX_SAVED_ANCHORS: usize = 100;
// 창 이벤트와 IPC가 같은 세션 파일을 부분 갱신할 때 서로의 필드를 덮어쓰지 않게 한다.
static SESSION_WRITE: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScrollAnchor {
    pub line: u32,
    pub ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

impl WindowBounds {
    fn valid_size(&self) -> bool {
        (640..=8000).contains(&self.width) && (400..=6000).contains(&self.height)
    }
}

pub struct WindowSession(Mutex<Option<WindowBounds>>);

impl WindowSession {
    pub fn new(bounds: Option<WindowBounds>) -> Self {
        Self(Mutex::new(bounds))
    }

    pub fn capture(&self, window: &Window) {
        // 최소화·전체화면으로 전환하기 직전의 창 배치를 유지한다.
        if !matches!(window.is_minimized(), Ok(false)) || !matches!(window.is_fullscreen(), Ok(false)) {
            return;
        }
        #[cfg(windows)]
        let Ok(maximized) = window.hwnd().map(|hwnd| {
            // 이동 이벤트가 먼저 오면 Tauri의 최대화 상태는 아직 이전 값일 수 있다.
            unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsZoomed(hwnd.0) != 0 }
        }) else { return };
        #[cfg(not(windows))]
        let Ok(maximized) = window.is_maximized() else { return };
        let mut saved = self.0.lock().unwrap();
        if maximized {
            // 최대화 상태에서도 복원 버튼이 사용할 일반 창 크기는 보존한다.
            if let Some(bounds) = saved.as_mut() {
                bounds.maximized = true;
            }
        } else if let (Ok(position), Ok(size), Ok(scale)) =
            (window.outer_position(), window.inner_size(), window.scale_factor())
        {
            let position = position.to_logical::<i32>(scale);
            let size = size.to_logical::<u32>(scale);
            let bounds = WindowBounds {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
                maximized: false,
            };
            if bounds.valid_size() {
                *saved = Some(bounds);
            }
        }
    }

    pub fn save(&self, window: &Window) {
        self.capture(window);
        if let Some(bounds) = self.0.lock().unwrap().clone() {
            save_window_bounds(window.app_handle(), bounds);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecentEntry {
    id: String,
    path: String,
    name: String,
    folder: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTabs {
    pub active: Option<String>,
    pub items: Vec<SavedTab>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedTab {
    pub rel: String,
    pub anchor: Option<ScrollAnchor>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SessionDisk {
    #[serde(default)]
    recent: Vec<RecentEntry>,
    last_doc_path: Option<String>,
    last_root_path: Option<String>,
    window: Option<WindowBounds>,
    sidebar_hidden: Option<bool>,
    right_hidden: Option<bool>,
    right_width: Option<u16>,
    side_width: Option<String>,
    doc_width: Option<String>,
    doc_font: Option<String>,
    doc_font_size: Option<String>,
    doc_line_height: Option<String>,
    auto_fold_code: Option<bool>,
    edit_split: Option<bool>,
    sync_scroll: Option<bool>,
    inline_edit: Option<bool>,
    theme: Option<String>,
    editor: Option<crate::external_editor::Editor>,
    show_hidden: Option<bool>,
    /// 문서 식별 키(해시 또는 상대경로) → 스크롤 앵커
    #[serde(default)]
    anchors: HashMap<String, ScrollAnchor>,
    #[serde(default)]
    tabs_by_root: HashMap<String, WorkspaceTabs>,
    auto_open_tabs: Option<bool>,
}

/// WebView에 전달하는 세션 스냅샷 (전체 파일 경로 미포함).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentItem {
    pub id: String,
    pub name: String,
    pub folder: bool,
    pub parent_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub recent: Vec<RecentItem>,
    pub active_folder_id: Option<String>,
    pub has_last_doc: bool,
    pub has_last_root: bool,
    pub sidebar_hidden: Option<bool>,
    pub right_hidden: Option<bool>,
    pub right_width: Option<u16>,
    pub side_width: Option<String>,
    pub doc_width: Option<String>,
    pub doc_font: Option<String>,
    pub doc_font_size: Option<String>,
    pub doc_line_height: Option<String>,
    pub auto_fold_code: Option<bool>,
    pub edit_split: Option<bool>,
    pub sync_scroll: Option<bool>,
    pub inline_edit: Option<bool>,
    pub theme: Option<String>,
    pub editor: Option<crate::external_editor::Editor>,
    pub show_hidden: Option<bool>,
    pub anchors: HashMap<String, ScrollAnchor>,
    pub tabs: Option<WorkspaceTabs>,
    pub auto_open_tabs: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionPatch {
    pub sidebar_hidden: Option<bool>,
    pub right_hidden: Option<bool>,
    pub right_width: Option<u16>,
    pub side_width: Option<String>,
    pub doc_width: Option<String>,
    pub doc_font: Option<String>,
    pub doc_font_size: Option<String>,
    pub doc_line_height: Option<String>,
    pub auto_fold_code: Option<bool>,
    pub edit_split: Option<bool>,
    pub sync_scroll: Option<bool>,
    pub inline_edit: Option<bool>,
    pub theme: Option<String>,
    pub editor: Option<crate::external_editor::Editor>,
    pub show_hidden: Option<bool>,
    pub anchor_key: Option<String>,
    pub anchor: Option<ScrollAnchor>,
    pub tab_root_gen: Option<u64>,
    pub tabs: Option<WorkspaceTabs>,
    pub auto_open_tabs: Option<bool>,
}

pub(crate) fn last_root(app: &AppHandle) -> Option<PathBuf> {
    let disk = load_disk(&data_dir(app)?);
    let root = PathBuf::from(disk.last_root_path?).canonicalize().ok()?;
    root.is_dir().then_some(root)
}

pub(crate) fn data_dir(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if std::env::var_os("MDV_SELFTEST").is_some() {
        // 자체 시험에서는 명시적 MDV_SELFTEST_DATA가 있을 때만 세션을 기록해 사용자 세션을 오염시키지 않는다.
        return std::env::var_os("MDV_SELFTEST_DATA").map(PathBuf::from);
    }
    app.path().app_data_dir().ok()
}

fn session_file(dir: &Path) -> PathBuf {
    dir.join("session.json")
}

fn load_disk(dir: &Path) -> SessionDisk {
    let p = session_file(dir);
    let Ok(bytes) = fs::read(&p) else { return SessionDisk::default() };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn save_disk(dir: &Path, data: &SessionDisk) -> Result<(), CmdError> {
    fs::create_dir_all(dir).map_err(|_| CmdError::new("IoError", "세션 폴더를 만들지 못했습니다"))?;
    let bytes = serde_json::to_vec_pretty(data).map_err(|_| CmdError::new("IoError", "세션 직렬화 실패"))?;
    let dest = session_file(dir);
    let tmp = dir.join(format!(".session-{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&tmp, &bytes).map_err(|_| CmdError::new("IoError", "세션 저장 실패"))?;
    if fs::rename(&tmp, &dest).is_err() {
        let _ = fs::remove_file(&tmp);
        fs::write(&dest, &bytes).map_err(|_| CmdError::new("IoError", "세션 저장 실패"))?;
    }
    Ok(())
}

pub(crate) fn id_for_path(path: &Path) -> String {
    blake3::hash(path.to_string_lossy().as_bytes()).to_hex()[..16].to_string()
}

/// 앱 시작 시 저장된 창 크기·위치를 읽는다.
pub fn load_window_bounds(app: &AppHandle) -> Option<WindowBounds> {
    let dir = data_dir(app)?;
    load_disk(&dir).window.filter(WindowBounds::valid_size)
}

/// 창 크기·위치를 세션에 기록한다.
fn save_window_bounds(app: &AppHandle, bounds: WindowBounds) {
    let Some(dir) = data_dir(app) else { return };
    let _guard = SESSION_WRITE.lock().unwrap();
    let mut disk = load_disk(&dir);
    disk.window = Some(bounds);
    let _ = save_disk(&dir, &disk);
}

/// 문서 또는 폴더가 열렸을 때 최근 목록과 마지막 세션을 기록한다.
pub fn record_opened(app: &AppHandle, path: &Path, root: Option<&Path>, folder: bool) {
    let Some(dir) = data_dir(app) else { return };
    let _guard = SESSION_WRITE.lock().unwrap();
    let mut disk = load_disk(&dir);
    record_opened_in(&mut disk, path, root, folder);
    let _ = save_disk(&dir, &disk);
}

fn record_opened_in(disk: &mut SessionDisk, path: &Path, root: Option<&Path>, folder: bool) {
    let path_str = path.to_string_lossy().into_owned();
    if folder {
        disk.last_root_path = Some(path_str);
        disk.last_doc_path = None;
    } else {
        disk.last_doc_path = Some(path_str);
        if let Some(r) = root {
            disk.last_root_path = Some(r.to_string_lossy().into_owned());
            remember_recent(&mut disk.recent, r, true);
        }
    }
    remember_recent(&mut disk.recent, path, folder);
}

fn remember_recent(recent: &mut Vec<RecentEntry>, path: &Path, folder: bool) {
    let id = id_for_path(path);
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| if folder { "최상위 폴더".into() } else { "문서".into() });
    let path = path.to_string_lossy().into_owned();
    recent.retain(|entry| entry.path != path);
    recent.insert(0, RecentEntry { id, path, name, folder });
    let limit = if folder { MAX_RECENT_FOLDERS } else { MAX_RECENT_FILES };
    let mut count = 0;
    recent.retain(|entry| {
        if entry.folder != folder {
            return true;
        }
        count += 1;
        count <= limit
    });
}

/// 세션 상태 조회 (JS → Rust). 전체 경로는 반환하지 않는다.
#[tauri::command]
pub fn session_load(app: AppHandle) -> SessionView {
    let active_folder_id = app.state::<crate::state::AppState>().0.lock().unwrap()
        .root.as_deref().map(id_for_path);
    let Some(dir) = data_dir(&app) else {
        return SessionView {
            recent: Vec::new(),
            active_folder_id,
            has_last_doc: false,
            has_last_root: false,
            sidebar_hidden: None,
            right_hidden: None,
            right_width: None,
            side_width: None,
            doc_width: None,
            doc_font: None,
            doc_font_size: None,
            doc_line_height: None,
            auto_fold_code: None,
            edit_split: None,
            sync_scroll: None,
            inline_edit: None,
            theme: None,
            editor: None,
            show_hidden: None,
            anchors: HashMap::new(),
            tabs: None,
            auto_open_tabs: None,
        };
    };
    let disk = load_disk(&dir);
    let current_root = app.state::<crate::state::AppState>().0.lock().unwrap().root.clone();
    let root_key = current_root.as_deref().map(Path::to_string_lossy)
        .or_else(|| disk.last_root_path.as_deref().map(std::borrow::Cow::Borrowed));
    let tabs = root_key.and_then(|root| disk.tabs_by_root.get(root.as_ref())).cloned();
    let has_last_doc = disk.last_doc_path.as_deref().is_some_and(|p| Path::new(p).is_file());
    let has_last_root = disk.last_root_path.as_deref().is_some_and(|p| Path::new(p).is_dir());
    let recent = disk
        .recent
        .into_iter()
        .filter(|e| recent_path_available(Path::new(&e.path), e.folder))
        .map(recent_item)
        .collect();
    SessionView {
        recent,
        active_folder_id,
        has_last_doc,
        has_last_root,
        sidebar_hidden: disk.sidebar_hidden,
        right_hidden: disk.right_hidden,
        right_width: disk.right_width.map(|n| n.clamp(80, 240)),
        side_width: disk.side_width,
        doc_width: disk.doc_width,
        doc_font: disk.doc_font,
        doc_font_size: disk.doc_font_size,
        doc_line_height: disk.doc_line_height,
        auto_fold_code: disk.auto_fold_code,
        edit_split: disk.edit_split,
        sync_scroll: disk.sync_scroll,
        inline_edit: disk.inline_edit,
        theme: disk.theme,
        editor: disk.editor,
        show_hidden: disk.show_hidden,
        anchors: disk.anchors,
        tabs,
        auto_open_tabs: disk.auto_open_tabs,
    }
}

/// 최근 항목을 WebView용으로 바꾼다. 파일·폴더 모두 상위 폴더 이름만 붙이고 전체 경로는 넘기지 않는다(§8.2).
fn recent_item(e: RecentEntry) -> RecentItem {
    let path = Path::new(&e.path);
    let parent_name = path.parent().and_then(Path::file_name).map(|n| n.to_string_lossy().into_owned());
    let name = if e.folder {
        path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "최상위 폴더".into())
    } else {
        e.name
    };
    RecentItem { id: e.id, name, folder: e.folder, parent_name }
}

fn recent_path_available(path: &Path, folder: bool) -> bool {
    if folder { path.is_dir() } else { path.is_file() }
}

/// UI 패널·테마·스크롤 앵커를 세션 파일에 반영한다 (SPEC §2.5, §8.2).
#[tauri::command]
pub fn session_save(app: AppHandle, mut patch: SessionPatch) -> Result<(), CmdError> {
    let Some(dir) = data_dir(&app) else { return Ok(()) };
    let _guard = SESSION_WRITE.lock().unwrap();
    let mut disk = load_disk(&dir);
    if let Some(tabs) = patch.tabs.take() {
        let state = app.state::<crate::state::AppState>();
        let inner = state.0.lock().unwrap();
        if patch.tab_root_gen == Some(inner.root_gen) {
            if let Some(root) = inner.root.as_deref() {
                save_tabs(&mut disk, root, tabs);
            }
        }
    }
    apply_patch(&mut disk, patch);
    save_disk(&dir, &disk)
}

fn save_tabs(disk: &mut SessionDisk, root: &Path, mut tabs: WorkspaceTabs) {
    let mut seen = std::collections::HashSet::new();
    tabs.items.retain(|tab| {
        let rel = Path::new(&tab.rel);
        !tab.rel.is_empty() && tab.rel.len() <= 4096 && crate::paths::is_markdown(rel)
            && rel.components().all(|pair| matches!(pair, std::path::Component::Normal(_)))
            && seen.insert(tab.rel.clone())
    });
    tabs.items.truncate(crate::tabs::MAX_TABS);
    tabs.active = tabs.active.filter(|active| tabs.items.iter().any(|tab| &tab.rel == active));
    let key = root.to_string_lossy().into_owned();
    disk.last_root_path = Some(key.clone());
    disk.last_doc_path = tabs.active.as_ref().map(|rel| root.join(rel).to_string_lossy().into_owned());
    if disk.tabs_by_root.len() >= MAX_RECENT_FILES && !disk.tabs_by_root.contains_key(&key) {
        // 최근 작업 폴더 목록에 없거나 가장 오래된 루트의 탭 기록부터 제거한다.
        let evict = disk
            .tabs_by_root
            .keys()
            .filter(|k| *k != &key)
            .max_by_key(|k| {
                let rank = disk.recent.iter().position(|e| e.folder && &e.path == *k).unwrap_or(usize::MAX);
                (rank, (*k).clone())
            })
            .cloned();
        if let Some(old) = evict {
            disk.tabs_by_root.remove(&old);
        }
    }
    disk.tabs_by_root.insert(key, tabs);
}

fn valid_side_width(raw: &str) -> Option<String> {
    let px: u16 = raw.trim().strip_suffix("px")?.parse().ok()?;
    Some(format!("{}px", px.clamp(160, 340)))
}

fn apply_patch(disk: &mut SessionDisk, patch: SessionPatch) {
    if let Some(v) = patch.sidebar_hidden { disk.sidebar_hidden = Some(v); }
    if let Some(v) = patch.right_hidden { disk.right_hidden = Some(v); }
    if let Some(v) = patch.right_width.filter(|n| (80..=240).contains(n)) { disk.right_width = Some(v); }
    if let Some(v) = patch.side_width.as_deref().and_then(valid_side_width) { disk.side_width = Some(v); }
    if let Some(v) = patch.doc_width.filter(|s| matches!(s.as_str(), "narrow" | "normal" | "wide" | "xwide")) {
        disk.doc_width = Some(v);
    }
    if let Some(v) = patch.doc_font.filter(|font| {
        matches!(
            font.as_str(),
            "system" | "nanum-gothic" | "nanum-square" | "roboto" | "noto-sans"
                | "system-serif" | "nanum-myeongjo" | "d2coding"
        )
    }) {
        disk.doc_font = Some(v);
    }
    if let Some(v) = patch.doc_font_size.filter(|s| matches!(s.as_str(), "small" | "normal" | "large")) {
        disk.doc_font_size = Some(v);
    }
    if let Some(v) = patch.doc_line_height.filter(|s| matches!(s.as_str(), "compact" | "normal" | "relaxed")) {
        disk.doc_line_height = Some(v);
    }
    if let Some(v) = patch.auto_fold_code { disk.auto_fold_code = Some(v); }
    if let Some(v) = patch.edit_split { disk.edit_split = Some(v); }
    if let Some(v) = patch.sync_scroll { disk.sync_scroll = Some(v); }
    if let Some(v) = patch.inline_edit { disk.inline_edit = Some(v); }
    if let Some(v) = patch.theme.filter(|s| matches!(s.as_str(), "system" | "light" | "dark")) {
        disk.theme = Some(v);
    }
    if let Some(v) = patch.editor { disk.editor = Some(v); }
    if let Some(v) = patch.auto_open_tabs { disk.auto_open_tabs = Some(v); }
    if let Some(v) = patch.show_hidden { disk.show_hidden = Some(v); }
    if let (Some(key), Some(anchor)) = (patch.anchor_key, patch.anchor) {
        if !key.is_empty() && key.len() <= 256 {
            if disk.anchors.len() >= MAX_SAVED_ANCHORS && !disk.anchors.contains_key(&key) {
                let evict = disk.anchors.keys().min().cloned();
                if let Some(first_key) = evict {
                    disk.anchors.remove(&first_key);
                }
            }
            disk.anchors.insert(key, anchor);
        }
    }
}

/// 최근 항목 ID 또는 마지막 세션("last")을 일회성 `OpenRequest`로 발급한다 (JS에 경로 비노출, SPEC §8.1).
#[tauri::command]
pub fn session_open_recent(app: AppHandle, id: String) -> Result<OpenRequest, CmdError> {
    let dir = data_dir(&app).ok_or_else(|| CmdError::new("NotFound", "세션 저장소를 사용할 수 없습니다"))?;
    let disk = load_disk(&dir);
    let (target_path, explicit_root) = if id == "last" {
        if let Some(doc) = disk.last_doc_path.filter(|p| Path::new(p).is_file()) {
            let root = disk.last_root_path.map(PathBuf::from).filter(|r| r.is_dir());
            (PathBuf::from(doc), root)
        } else if let Some(root) = disk.last_root_path.filter(|p| Path::new(p).is_dir()) {
            (PathBuf::from(root), None)
        } else {
            return Err(CmdError::new("NotFound", "복원할 마지막 문서가 없습니다"));
        }
    } else {
        let entry = disk
            .recent
            .into_iter()
            .find(|e| e.id == id)
            .ok_or_else(|| CmdError::new("NotFound", "최근 목록에서 항목을 찾을 수 없습니다"))?;
        let p = PathBuf::from(&entry.path);
        if !recent_path_available(&p, entry.folder) {
            return Err(CmdError::new("NotFound", "파일이나 폴더가 삭제되었거나 이동되었습니다"));
        }
        (p, None)
    };

    let req = {
        let state = app.state::<crate::state::AppState>();
        let mut inner = state.0.lock().unwrap();
        inner.grant_open_with_root(target_path, explicit_root)
    };
    let _ = open_queue::focus_main(&app);
    Ok(req)
}

/// 활성 폴더를 제외하고 최근 폴더 기록만 제거한다 (SPEC §8.2).
#[tauri::command]
pub fn session_remove_recent_folder(app: AppHandle, id: String) -> Result<(), CmdError> {
    let dir = data_dir(&app).ok_or_else(|| CmdError::new("NotFound", "세션 저장소를 사용할 수 없습니다"))?;
    let _guard = SESSION_WRITE.lock().unwrap();
    let active_root = app.state::<crate::state::AppState>().0.lock().unwrap().root.clone();
    remove_recent_folder(&dir, &id, active_root.as_deref())
}

fn remove_recent_folder(dir: &Path, id: &str, active_root: Option<&Path>) -> Result<(), CmdError> {
    let mut disk = load_disk(dir);
    let Some(index) = disk.recent.iter().position(|entry| entry.folder && entry.id == id) else {
        return Ok(());
    };
    if Some(Path::new(&disk.recent[index].path)) == active_root {
        return Err(CmdError::new("InvalidChoice", "현재 작업 폴더는 최근 목록에서 제거할 수 없습니다"));
    }
    disk.recent.remove(index);
    save_disk(dir, &disk)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_files_deduplicate_without_evicting_folders() {
        let mut disk = SessionDisk::default();
        for i in 0..25 {
            let p = PathBuf::from(format!("/ws/doc_{i}.md"));
            record_opened_in(&mut disk, &p, Some(Path::new("/ws")), false);
        }
        assert_eq!(disk.recent.iter().filter(|e| !e.folder).count(), MAX_RECENT_FILES);
        assert_eq!(disk.recent.iter().filter(|e| e.folder).count(), 1);
        assert_eq!(disk.recent.iter().find(|e| e.folder).unwrap().name, "ws");
        assert_eq!(disk.recent[0].name, "doc_24.md");
        // 이미 있는 문서를 다시 열면 맨 앞으로 이동
        record_opened_in(&mut disk, Path::new("/ws/doc_10.md"), Some(Path::new("/ws")), false);
        assert_eq!(disk.recent.iter().filter(|e| !e.folder).count(), MAX_RECENT_FILES);
        assert_eq!(disk.recent[0].name, "doc_10.md");
    }

    #[test]
    fn recent_items_expose_only_parent_folder_name() {
        let file = recent_item(RecentEntry { id: "a".into(), path: "/ws/docs/README.md".into(), name: "README.md".into(), folder: false });
        assert_eq!(file.name, "README.md");
        assert_eq!(file.parent_name.as_deref(), Some("docs"));
        let folder = recent_item(RecentEntry { id: "b".into(), path: "/ws/docs".into(), name: "docs".into(), folder: true });
        assert_eq!(folder.name, "docs");
        assert_eq!(folder.parent_name.as_deref(), Some("ws"));
        let root = recent_item(RecentEntry { id: "c".into(), path: "/".into(), name: "/".into(), folder: true });
        assert_eq!(root.name, "최상위 폴더");
        assert_eq!(root.parent_name, None);
        let json = serde_json::to_string(&file).unwrap();
        assert!(!json.contains("/ws"), "전체 경로가 WebView로 나가면 안 된다: {json}");
    }

    #[test]
    fn recent_folders_keep_order_and_separate_limit() {
        let mut disk = SessionDisk::default();
        record_opened_in(&mut disk, Path::new("/ws/doc.md"), Some(Path::new("/ws")), false);
        for i in 0..10 {
            record_opened_in(&mut disk, Path::new(&format!("/root_{i}")), None, true);
        }
        assert_eq!(disk.recent.iter().filter(|e| e.folder).count(), MAX_RECENT_FOLDERS);
        assert_eq!(disk.recent.iter().filter(|e| !e.folder).count(), 1);
        assert_eq!(disk.recent[0].name, "root_9");
        record_opened_in(&mut disk, Path::new("/root_4"), None, true);
        assert_eq!(disk.recent[0].name, "root_4");
        assert_eq!(disk.recent.iter().filter(|e| e.name == "root_4").count(), 1);
        assert_eq!(disk.last_root_path.as_deref(), Some("/root_4"));
        assert!(disk.last_doc_path.is_none());
    }

    #[test]
    fn removing_a_recent_folder_persists_only_the_history_change() {
        let dir = std::env::temp_dir().join(format!("mdv-sess-{}", uuid::Uuid::new_v4()));
        let folder = Path::new("/old/workspace");
        let active = Path::new("/new/workspace");
        let document = active.join("doc.md");
        let mut disk = SessionDisk::default();
        record_opened_in(&mut disk, folder, None, true);
        record_opened_in(&mut disk, &document, Some(active), false);
        disk.tabs_by_root.insert(folder.to_string_lossy().into_owned(), WorkspaceTabs::default());
        save_disk(&dir, &disk).unwrap();

        let id = id_for_path(folder);
        assert!(remove_recent_folder(&dir, &id_for_path(active), Some(active)).is_err());
        remove_recent_folder(&dir, &id_for_path(&document), Some(active)).unwrap();
        remove_recent_folder(&dir, &id, Some(active)).unwrap();
        remove_recent_folder(&dir, &id, Some(active)).unwrap();
        let mut updated = load_disk(&dir);
        assert_eq!(updated.recent.iter().map(|entry| entry.id.clone()).collect::<Vec<_>>(),
            vec![id_for_path(&document), id_for_path(active)]);
        assert_eq!(updated.last_doc_path, disk.last_doc_path);
        assert_eq!(updated.last_root_path, disk.last_root_path);
        assert!(updated.tabs_by_root.contains_key(folder.to_string_lossy().as_ref()));

        record_opened_in(&mut updated, folder, None, true);
        assert_eq!(updated.recent[0].id, id);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn doc_font_patch_roundtrip_accepts_all_supported_values() {
        let dir = tempfile::tempdir().unwrap();
        let mut disk = SessionDisk::default();
        for font in [
            "system", "nanum-gothic", "nanum-square", "roboto", "noto-sans",
            "system-serif", "nanum-myeongjo", "d2coding",
        ] {
            let patch = SessionPatch { doc_font: Some(font.into()), ..Default::default() };
            apply_patch(&mut disk, patch);
            save_disk(dir.path(), &disk).unwrap();
            assert_eq!(load_disk(dir.path()).doc_font.as_deref(), Some(font));
        }
    }

    #[test]
    fn patch_and_disk_roundtrip_preserves_anchors_and_panel_state() {
        let dir = std::env::temp_dir().join(format!("mdv-sess-{}", uuid::Uuid::new_v4()));
        let mut disk = SessionDisk::default();
        apply_patch(&mut disk, SessionPatch {
            sidebar_hidden: Some(true),
            right_hidden: Some(false),
            right_width: Some(210),
            side_width: Some("280px".into()),
            doc_width: Some("xwide".into()),
            doc_font: Some("nanum-square".into()),
            doc_font_size: Some("large".into()),
            doc_line_height: Some("relaxed".into()),
            auto_fold_code: Some(false),
            edit_split: Some(true),
            sync_scroll: Some(false),
            inline_edit: Some(false),
            theme: Some("dark".into()),
            editor: Some(crate::external_editor::Editor::Vscode),
            show_hidden: Some(true),
            anchor_key: Some("docs/a.md".into()),
            anchor: Some(ScrollAnchor { line: 42, ratio: 0.35 }),
            ..Default::default()
        });
        let invalid = serde_json::from_str(r#"{"docFont":"unknown"}"#).unwrap();
        apply_patch(&mut disk, invalid);
        save_disk(&dir, &disk).unwrap();
        let loaded = load_disk(&dir);
        assert_eq!(loaded.sidebar_hidden, Some(true));
        assert_eq!(loaded.right_width, Some(210));
        assert_eq!(loaded.side_width.as_deref(), Some("280px"));
        assert_eq!(loaded.doc_width.as_deref(), Some("xwide"));
        assert_eq!(loaded.doc_font.as_deref(), Some("nanum-square"));
        assert_eq!(loaded.doc_font_size.as_deref(), Some("large"));
        assert_eq!(loaded.doc_line_height.as_deref(), Some("relaxed"));
        assert_eq!(loaded.auto_fold_code, Some(false));
        assert_eq!(loaded.edit_split, Some(true));
        assert_eq!(loaded.sync_scroll, Some(false));
        assert_eq!(loaded.inline_edit, Some(false));
        assert!(matches!(loaded.editor, Some(crate::external_editor::Editor::Vscode)));
        assert_eq!(loaded.anchors.get("docs/a.md"), Some(&ScrollAnchor { line: 42, ratio: 0.35 }));
        let _ = fs::remove_dir_all(&dir);
    }
}
