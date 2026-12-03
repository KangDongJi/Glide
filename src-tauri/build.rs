fn main() {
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
            "create_doc",
            "pick_folder",
            "pick_open",
            "open_external",
            "print_doc",
            "set_native_menu_state",
            "search_workspace",
            "cancel_search",
            "session_load",
            "session_save",
            "session_open_recent",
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
