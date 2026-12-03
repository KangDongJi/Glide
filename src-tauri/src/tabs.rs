//! 열린 문서 탭의 닫기와 활성화 (SPEC §14.5).
use crate::{commands::CmdError, edit, state::AppState};
use serde::Serialize;
use tauri::{AppHandle, Manager};

pub const MAX_TABS: usize = 20;

#[tauri::command]
pub async fn close_doc(doc_id: u64, app: AppHandle) -> Result<(), CmdError> {
    edit::blocking(move || {
        let gate = edit::doc_gate(&app, doc_id)?;
        let _guard = gate.lock().unwrap();
        app.state::<AppState>().0.lock().unwrap().close_doc(doc_id);
        Ok(())
    }).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activated {
    doc_id: u64,
    version: u64,
    disk_hash: String,
    writing: bool,
    missing: bool,
    text: Option<String>,
    text_info: Option<crate::fileio::TextInfo>,
    html: Option<String>,
    frontmatter: Option<crate::frontmatter::FrontMatter>,
    line_map: Option<crate::anchor::LineMap>,
}

#[tauri::command]
pub async fn activate_doc(
    doc_id: u64, render: bool, from_text: Option<String>, app: AppHandle,
) -> Result<Activated, CmdError> {
    edit::blocking(move || {
        let state = app.state::<AppState>();
        let (version, disk_hash, writing, missing, text, text_info) = {
            let mut inner = state.0.lock().unwrap();
            let doc = inner.docs.get(&doc_id).ok_or_else(edit::closed)?;
            let data = (
                doc.version,
                doc.disk_hash.clone(),
                doc.writing.active,
                doc.missing,
                render.then(|| doc.text.clone()),
                render.then(|| doc.info.clone()),
            );
            inner.active_doc = Some(doc_id);
            data
        };
        let line_map = text.as_deref().zip(from_text.as_deref()).map(|(text, before)| crate::anchor::line_map(before, text));
        let (html, frontmatter) = text.as_deref().map_or((None, None), |text| {
            let result = crate::render::render(text);
            (Some(result.html), result.frontmatter)
        });
        let text = text.map(|s| s.to_string());
        Ok(Activated { doc_id, version, disk_hash, writing, missing, text, text_info, html, frontmatter, line_map })
    }).await
}
