// Windows 릴리스 빌드에서 콘솔 창을 띄우지 않는다.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod edit;
mod erd;
mod export;
mod paste;
mod save;
mod anchor;
mod commands;
mod fileio;
mod frontmatter;
mod open_queue;
mod paths;
mod protocol;
mod render;
mod state;
mod tree;
mod watcher;

use state::AppState;
use tauri::{DragDropEvent, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

fn main() {
    let builder = tauri::Builder::default();

    // Windows: 두 번째 실행의 인수를 기존 프로세스로 넘긴다 (SPEC §8.1). 반드시 첫 플러그인으로 등록.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        open_queue::push_args(app, argv, Some(std::path::Path::new(&cwd)));
        open_queue::focus_main(app);
    }));

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .manage(watcher::WatchState::default())
        .register_uri_scheme_protocol("mdlocal", protocol::handle)
        .invoke_handler(tauri::generate_handler![
            commands::app_ready,
            commands::open_doc,
            edit::render_preview,
            edit::mark_edited,
            edit::save_doc,
            edit::save_doc_as,
            edit::recover_doc,
            edit::resolve_conflict,
            edit::paste_image,
            export::copy_png,
            export::export_file,
            erd::ddl_to_erd,
            commands::open_link,
            commands::open_folder,
            commands::open_in_root,
            commands::set_show_hidden,
            commands::pick_folder,
            commands::pick_open,
            commands::open_external,
            commands::print_doc,
            commands::debug_report,
            commands::debug_unpermitted,
        ])
        .setup(|app| {
            // 창을 코드로 만들어 탐색 제한을 건다 (SPEC §2.6.4): UI 진입점 origin 외에는 이동 금지.
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("md-viewer")
                .inner_size(1200.0, 800.0)
                .min_inner_size(640.0, 400.0)
                .on_navigation(|url| is_app_origin(url))
                // 새 창(window.open, target=_blank)은 모두 차단 (SPEC §2.6.4)
                .on_new_window(|_url, _features| tauri::webview::NewWindowResponse::Deny)
                .build()?;
            open_queue::push_args(app.handle(), std::env::args(), None);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                // 폴더면 루트 전환, 아니면 첫 번째 Markdown 파일만 연다 (나머지 대기 목록은 P4)
                if let Some(p) = paths.iter().find(|p| p.is_dir() || paths::is_markdown(p)) {
                    open_queue::push(window.app_handle(), p.clone());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("앱 초기화 실패");

    app.run(|_handle, _event| {
        // macOS: Finder 더블클릭·"다음으로 열기"는 argv가 아니라 이 이벤트로 온다 (SPEC §8.1).
        #[cfg(target_os = "macos")]
        if let RunEvent::Opened { urls } = &_event {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    open_queue::push(_handle, path);
                }
            }
        }
    });
}

/// 앱 UI origin인지 (SPEC §2.4). 번들: macOS `tauri://localhost/`, Windows `http://tauri.localhost/`.
/// `cargo tauri dev`는 정적 frontendDist를 내장 개발 서버(127.0.0.1/localhost)로 제공하므로 개발 실행에서만 허용한다.
/// 경로는 보지 않는다 (진입 URL은 `/`로 정규화될 수 있음). `mdlocal` 등 다른 스킴으로의 최상위 탐색은 거부.
fn is_app_origin(url: &tauri::Url) -> bool {
    match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) => true,
        ("http" | "https", Some("tauri.localhost")) => true,
        ("http", Some("127.0.0.1" | "localhost")) => tauri::is_dev(),
        _ => false,
    }
}
