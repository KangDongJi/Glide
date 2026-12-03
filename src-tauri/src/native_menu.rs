//! 운영체제 메뉴 바와 앱 동작 연결 (SPEC §3.1, §7).

use tauri::menu::{Menu, MenuEvent, MenuItem, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, State};

const PREFIX: &str = "mdv-menu-";

pub struct NativeMenu {
    document_items: [MenuItem<tauri::Wry>; 5],
    edit_mode: MenuItem<tauri::Wry>,
}

fn item(
    app: &AppHandle,
    id: &str,
    label: &str,
    enabled: bool,
    accelerator: &str,
) -> tauri::Result<MenuItem<tauri::Wry>> {
    MenuItem::with_id(app, format!("{PREFIX}{id}"), label, enabled, Some(accelerator))
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let open = item(app, "open", "파일 열기…", true, "CmdOrCtrl+O")?;
    let folder = item(app, "folder", "폴더 열기…", true, "CmdOrCtrl+Shift+O")?;
    let save = item(app, "save", "저장", false, "CmdOrCtrl+S")?;
    let save_as = item(app, "save-as", "다른 이름으로 저장…", false, "CmdOrCtrl+Shift+S")?;
    let print = item(app, "print", "인쇄 / PDF 저장…", false, "CmdOrCtrl+P")?;
    let close_tab = item(app, "close-tab", "탭 닫기", false, "CmdOrCtrl+W")?;
    let close = MenuItem::with_id(app, format!("{PREFIX}close"), "창 닫기", true, None::<&str>)?;
    let file = SubmenuBuilder::new(app, "파일")
        .items(&[&open, &folder])
        .separator()
        .items(&[&save, &save_as, &print])
        .separator()
        .items(&[&close_tab, &close])
        .build()?;

    let edit_mode = item(app, "edit-mode", "편집 모드로 전환", false, "CmdOrCtrl+E")?;
    let find = item(app, "find", "문서에서 찾기", false, "CmdOrCtrl+F")?;
    let search = item(app, "search", "워크스페이스 전체 검색", true, "CmdOrCtrl+Shift+F")?;
    let quick = item(app, "quick", "빠른 열기", true, "CmdOrCtrl+K")?;
    let edit = SubmenuBuilder::new(app, "편집");
    #[cfg(target_os = "macos")]
    let edit = edit
        .undo_with_text("실행 취소")
        .redo_with_text("다시 실행")
        .separator()
        .cut_with_text("잘라내기")
        .copy_with_text("복사")
        .paste_with_text("붙여넣기")
        .select_all_with_text("모두 선택")
        .separator();
    let edit = edit.item(&edit_mode).separator().items(&[&find, &search, &quick]).build()?;

    let sidebar = item(app, "sidebar", "사이드바 표시/숨기기", true, "CmdOrCtrl+Backslash")?;
    let right = item(app, "right", "우측 패널 표시/숨기기", true, "CmdOrCtrl+Shift+Backslash")?;
    let width = item(app, "width", "본문 폭 전환", true, "CmdOrCtrl+Shift+L")?;
    let theme = item(app, "theme", "테마 전환", true, "CmdOrCtrl+Shift+D")?;
    let view = SubmenuBuilder::new(app, "보기")
        .items(&[&sidebar, &right])
        .separator()
        .items(&[&width, &theme])
        .build()?;

    #[cfg(target_os = "macos")]
    let menu = {
        let name = app.package_info().name.as_str();
        let quit = item(app, "quit", &format!("{name} 종료"), true, "Cmd+Q")?;
        let application = SubmenuBuilder::new(app, name)
            .about_with_text(format!("{name} 정보"), None)
            .separator()
            .services_with_text("서비스")
            .separator()
            .hide_with_text(format!("{name} 숨기기"))
            .hide_others_with_text("다른 앱 숨기기")
            .separator()
            .item(&quit)
            .build()?;
        Menu::with_items(app, &[&application, &file, &edit, &view])?
    };
    #[cfg(not(target_os = "macos"))]
    let menu = Menu::with_items(app, &[&file, &edit, &view])?;

    app.set_menu(menu)?;
    app.manage(NativeMenu { document_items: [save, save_as, print, find, close_tab], edit_mode });
    Ok(())
}

pub fn on_event(app: &AppHandle, event: MenuEvent) {
    let Some(action) = event.id().as_ref().strip_prefix(PREFIX) else { return };
    if !app.state::<crate::state::AppState>().0.lock().unwrap().ui_ready {
        return;
    }
    if matches!(action, "close" | "quit") {
        // 시스템에서 닫을 때와 같이 CloseRequested를 발생시켜 기존 미저장 확인을 거친다.
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.close();
        }
        return;
    }
    let _ = app.emit_to("main", "menu://action", action);
}

#[tauri::command]
pub fn set_native_menu_state(
    menu: State<'_, NativeMenu>,
    has_doc: bool,
    edit_enabled: bool,
    editing: bool,
) -> Result<(), crate::commands::CmdError> {
    let apply = || -> tauri::Result<()> {
        for item in &menu.document_items {
            item.set_enabled(has_doc)?;
        }
        menu.edit_mode.set_enabled(has_doc && edit_enabled)?;
        menu.edit_mode.set_text(if editing { "읽기 모드로 전환" } else { "편집 모드로 전환" })
    };
    apply().map_err(|_| crate::commands::CmdError::new("MenuError", "네이티브 메뉴 상태 갱신에 실패했습니다"))
}
