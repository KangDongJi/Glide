// Windows 릴리스 빌드에서 콘솔 창을 띄우지 않는다.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod edit;
mod erd;
mod export;
mod external_editor;
mod gitdiff;
mod paste;
mod save;
mod anchor;
mod commands;
mod fileio;
mod fonts;
mod frontmatter;
mod native_menu;
mod open_queue;
mod paths;
mod protocol;
mod releases;
mod remote;
mod render;
mod search;
mod session;
mod state;
mod tabs;
mod task;
mod timeline;
mod tree;
mod watcher;

use state::AppState;
use tauri::{DragDropEvent, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

fn main() {
    let builder = tauri::Builder::default();

    // Windows: 두 번째 실행의 인수를 기존 프로세스로 넘긴다 (SPEC §8.1). 반드시 첫 플러그인으로 등록.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        open_queue::push_args(app, argv, Some(std::path::Path::new(&cwd)));
        // 시작 화면 준비 전에는 뒤이어 실행된 프로세스가 창을 먼저 띄우지 않는다.
        let ready = app.state::<AppState>().0.lock().unwrap().ui_ready;
        if ready {
            open_queue::focus_main(app);
        }
    }));

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState::default())
        .manage(releases::UpdateState::default())
        .manage(releases::installer::InstallerState::default())
        .manage(watcher::WatchState::default())
        .manage(search::SearchState::default())
        .on_menu_event(native_menu::on_event)
        // 원격 이미지 프록시(네트워크)가 화면을 막지 않도록 비동기 블로킹 풀에서 처리한다
        .register_asynchronous_uri_scheme_protocol("mdlocal", |ctx, req, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || responder.respond(protocol::handle(&app, req)));
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_ready,
            commands::open_doc,
            commands::allow_remote_images,
            edit::render_preview,
            edit::mark_edited,
            edit::save_doc,
            edit::save_doc_as,
            edit::recover_doc,
            edit::reveal_recovery,
            edit::resolve_conflict,
            edit::paste_image,
            export::copy_png,
            export::export_file,
            erd::ddl_to_erd,
            commands::open_link,
            commands::open_folder,
            commands::open_in_root,
            commands::set_show_hidden,
            commands::reveal_path,
            commands::copy_tree_item,
            commands::create_doc,
            commands::pick_folder,
            commands::pick_open,
            commands::open_external,
            fonts::font_install,
            releases::check_app_update,
            releases::download_app_update,
            releases::install_app_update,
            releases::installer::download_release_installer,
            releases::installer::open_release_download_folder,
            external_editor::open_in_editor,
            timeline::timeline_list,
            timeline::timeline_diff,
            timeline::timeline_text,
            task::toggle_task,
            task::set_code_language,
            tabs::close_doc,
            tabs::activate_doc,
            commands::print_doc,
            native_menu::set_native_menu_state,
            search::search_workspace,
            search::cancel_search,
            session::session_load,
            session::session_save,
            session::session_open_recent,
            session::session_remove_recent_folder,
            search::get_backlinks,
            search::check_broken_links,
            search::cancel_link_check,
            gitdiff::git_doc_diff,
            export::prepare_export_html,
            commands::debug_report,
            commands::debug_unpermitted,
        ])
        .setup(|app| {
            native_menu::install(app.handle())?;
            // 창을 코드로 만들어 탐색 제한을 건다 (SPEC §2.6.4): 실제 앱 진입 origin과 `/`·`/index.html`만 허용.
            let dev_url = app.config().build.dev_url.clone();
            let saved_bounds = session::load_window_bounds(app.handle());
            let mut wb = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title(app.package_info().name.as_str())
                .inner_size(
                    saved_bounds.as_ref().map_or(1200.0, |b| b.width as f64),
                    saved_bounds.as_ref().map_or(800.0, |b| b.height as f64),
                )
                .min_inner_size(640.0, 400.0)
                .on_navigation(move |url| is_app_origin(url, dev_url.as_ref(), tauri::is_dev()))
                // 새 창(window.open, target=_blank)은 모두 차단 (SPEC §2.6.4)
                .on_new_window(|_url, _features| tauri::webview::NewWindowResponse::Deny);
            if let Some(ref b) = saved_bounds {
                wb = wb.position(b.x as f64, b.y as f64).maximized(b.maximized);
            }
            app.manage(session::WindowSession::new(saved_bounds));
            #[cfg(windows)]
            let window = wb
                .decorations(false)
                .visible(false)
                .on_page_load(|window, payload| {
                    // 초기 표시 스크립트 실패 시에도 앱 창을 열 수 있게 한다.
                    if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
                        && matches!(window.is_visible(), Ok(false))
                    {
                        let _ = window.show();
                    }
                })
                .build()?;
            #[cfg(windows)]
            window.hide_menu()?;
            #[cfg(target_os = "macos")]
            wb.title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                // 44px 상단 툴바의 세로 중심(22px)과 좌상단 대칭 여백(15px)에 신호등 버튼 배치 (SPEC §3.1)
                .traffic_light_position(tauri::LogicalPosition::new(15.0, 24.0))
                .build()?;
            #[cfg(all(not(windows), not(target_os = "macos")))]
            wb.build()?;
            if let Some(window) = app.get_webview_window("main") {
                app.state::<session::WindowSession>().capture(&window.as_ref().window());
            }
            open_queue::push_args(app.handle(), std::env::args(), None);
            Ok(())
        })
        .on_window_event(|window, event| {
            match event {
                WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                    // 폴더가 있으면 첫 폴더로 루트 전환, 아니면 드롭된 모든 Markdown 파일을 열기 대기열에 등록 (SPEC §8.1)
                    if let Some(dir) = paths.iter().find(|p| p.is_dir()) {
                        open_queue::push(window.app_handle(), dir.clone());
                    } else {
                        for p in paths.iter().filter(|p| paths::is_markdown(p)) {
                            open_queue::push(window.app_handle(), p.clone());
                        }
                    }
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } =>
                    window.state::<session::WindowSession>().capture(window),
                WindowEvent::CloseRequested { .. } => window.state::<session::WindowSession>().save(window),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("앱 초기화 실패");

    app.run(|handle, event| {
        if matches!(event, tauri::RunEvent::ExitRequested { .. }) {
            if let Some(window) = handle.get_webview_window("main") {
                handle.state::<session::WindowSession>().save(&window.as_ref().window());
            }
        }
        // macOS: Finder 더블클릭·"다음으로 열기"는 argv가 아니라 이 이벤트로 온다 (SPEC §8.1).
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &event {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    open_queue::push(handle, path);
                }
            }
        }
    });
}

/// 앱 UI 진입점인지 검사한다 (SPEC §2.4, §2.6.4).
/// - 번들: macOS `tauri://localhost` (포트 없음), Windows `http://tauri.localhost` (포트 없음, `useHttpsScheme=false`).
/// - 개발 모드(`is_dev == true`): `dev_url`의 스킴·호스트·포트가 정확히 일치할 때만 허용.
/// - 경로는 UI 진입점(`/` 또는 `/index.html`)만 허용한다. 같은 호스트의 다른 자원(`/app.js`), 다른 포트, `mdlocal` 등은 차단.
fn is_app_origin(url: &tauri::Url, dev_url: Option<&tauri::Url>, is_dev: bool) -> bool {
    if !matches!(url.path(), "/" | "/index.html") {
        return false;
    }
    let bundled_ok = match (url.scheme(), url.host_str(), url.port()) {
        ("tauri", Some("localhost"), None) => true,
        ("http", Some("tauri.localhost"), None) => true,
        _ => false,
    };
    if bundled_ok {
        return true;
    }
    if is_dev {
        if let Some(dev) = dev_url {
            return url.scheme() == dev.scheme()
                && url.host_str() == dev.host_str()
                && url.port_or_known_default() == dev.port_or_known_default();
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn navigation_allows_only_app_entry_origin_and_path() {
        let u = |s: &str| tauri::Url::parse(s).unwrap();
        let dev = u("http://127.0.0.1:1420");

        // 번들 진입점 허용
        assert!(is_app_origin(&u("tauri://localhost/"), None, false));
        assert!(is_app_origin(&u("tauri://localhost/index.html"), None, false));
        assert!(is_app_origin(&u("http://tauri.localhost/"), None, false));
        assert!(is_app_origin(&u("http://tauri.localhost/index.html"), None, false));

        // 같은 호스트의 다른 자원·https·포트·mdlocal·외부 URL 차단
        assert!(!is_app_origin(&u("tauri://localhost/app.js"), None, false));
        assert!(!is_app_origin(&u("tauri://localhost/vendor/katex/katex.min.js"), None, false));
        assert!(!is_app_origin(&u("http://tauri.localhost/app.js"), None, false));
        assert!(!is_app_origin(&u("https://tauri.localhost/"), None, false));
        assert!(!is_app_origin(&u("tauri://localhost:8080/"), None, false));
        assert!(!is_app_origin(&u("mdlocal://localhost/grant/a.png"), None, false));
        assert!(!is_app_origin(&u("http://127.0.0.1:1420/"), Some(&dev), false));
        assert!(!is_app_origin(&u("https://example.com/"), None, false));

        // 개발 모드: 설정된 dev_url의 스킴·호스트·포트 + 진입 경로만 허용
        assert!(is_app_origin(&u("http://127.0.0.1:1420/"), Some(&dev), true));
        assert!(is_app_origin(&u("http://127.0.0.1:1420/index.html"), Some(&dev), true));
        assert!(!is_app_origin(&u("http://127.0.0.1:1420/app.js"), Some(&dev), true));
        assert!(!is_app_origin(&u("http://127.0.0.1:9999/"), Some(&dev), true));
        assert!(!is_app_origin(&u("http://localhost:1420/"), Some(&dev), true));
    }
}
