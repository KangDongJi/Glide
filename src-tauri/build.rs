fn main() {
    // Windows 아이콘이 바뀌면 실행 파일에 포함된 리소스를 다시 만든다.
    println!("cargo:rerun-if-changed=icons/icon.ico");

    // 앱 자체 명령은 여기 등록된 것만 capability로 허용할 수 있다 (SPEC §2.6.1).
    // 각 명령마다 `allow-<명령>` / `deny-<명령>` 권한이 생성된다.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "app_ready",
            "open_doc",
            "allow_remote_images",
            "render_preview",
            "mark_edited",
            "save_doc",
            "save_doc_as",
            "recover_doc",
            "reveal_recovery",
            "resolve_conflict",
            "paste_image",
            "copy_png",
            "export_file",
            "ddl_to_erd",
            "open_link",
            "open_folder",
            "open_in_root",
            "set_show_hidden",
            "reveal_path",
            "copy_tree_item",
            "create_doc",
            "pick_folder",
            "pick_open",
            "open_external",
            "font_install",
            "check_app_update",
            "download_app_update",
            "install_app_update",
            "open_in_editor",
            "timeline_list",
            "timeline_diff",
            "timeline_text",
            "toggle_task",
            "close_doc",
            "activate_doc",
            "print_doc",
            "set_native_menu_state",
            "search_workspace",
            "cancel_search",
            "session_load",
            "session_save",
            "session_open_recent",
            "session_remove_recent_folder",
            "get_backlinks",
            "check_broken_links",
            "cancel_link_check",
            "git_doc_diff",
            "prepare_export_html",
            "debug_report",
            // 등록하되 capability에서 허용하지 않는다: 거부되는지 시험 (SPEC §10 P1a)
            "debug_unpermitted",
        ])),
    )
    .expect("tauri-build 실패");
}
