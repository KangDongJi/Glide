use crate::commands::CmdError;
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::Path,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tokio::sync::Mutex;

pub mod installer;

const UPDATE_MANIFEST: &str = "https://github.com/KangDongJi/Glide/releases/latest/download/latest.json";
const CHECK_INTERVAL: u64 = 7 * 24 * 60 * 60;

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct UpdateRecord {
    last_checked: Option<u64>,
    available: Option<String>,
    installing: Option<String>,
}

impl UpdateRecord {
    fn remaining(&self, now: u64) -> u64 {
        remaining(self.last_checked, now)
    }

    fn take_completed(&mut self, installed: &Version) -> Option<String> {
        self.installing.take().filter(|target| target == &installed.to_string())
    }
}

struct DownloadedUpdate {
    update: Update,
    bytes: Arc<Vec<u8>>,
}

#[derive(Default)]
struct Updates {
    record: Option<UpdateRecord>,
    offer: Option<Update>,
    downloaded: Option<DownloadedUpdate>,
}

#[derive(Default)]
pub struct UpdateState(Mutex<Updates>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckMode {
    Status,
    Scheduled,
    Manual,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    enabled: bool,
    download_only: bool,
    version: Option<String>,
    completed: Option<String>,
    next_check_in: u64,
}

fn remaining(last_checked: Option<u64>, now: u64) -> u64 {
    last_checked.and_then(|last| now.checked_sub(last))
        .map_or(0, |elapsed| CHECK_INTERVAL.saturating_sub(elapsed))
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

fn is_enabled(app: &AppHandle) -> bool {
    cfg!(any(windows, target_os = "macos"))
        && app.config().plugins.0.get("updater")
            .and_then(|config| config.get("pubkey"))
            .and_then(|key| key.as_str())
            .is_some_and(|key| !key.trim().is_empty())
}

fn load_record(dir: &Path) -> UpdateRecord {
    fs::read(dir.join("app-update.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save_record(dir: &Path, record: &UpdateRecord) -> io::Result<()> {
    save_json(dir, "app-update.json", record)
}

fn save_json(dir: &Path, name: &str, value: &impl Serialize) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(file.as_file_mut(), value)?;
    file.flush()?;
    file.as_file().sync_all()?;
    file.persist(dir.join(name))?;
    Ok(())
}

async fn fetch_update(app: &AppHandle) -> Result<Option<Update>, CmdError> {
    let failed = |_| CmdError::new("UpdateLookup", "업데이트를 확인하지 못했습니다.");
    let endpoint = UPDATE_MANIFEST.parse().expect("Glide 업데이트 매니페스트 주소");
    let updater = app.updater_builder()
        .endpoints(vec![endpoint]).map_err(failed)?
        .timeout(Duration::from_secs(15))
        .version_comparator(|installed, release| release.version.cmp_precedence(&installed).is_gt())
        .build().map_err(failed)?;
    match updater.check().await {
        Ok(update) => Ok(update),
        Err(Error::TargetNotFound(_) | Error::TargetsNotFound(_)) => Ok(None),
        Err(error) => Err(failed(error)),
    }
}

#[tauri::command]
pub async fn check_app_update(
    app: AppHandle,
    state: State<'_, UpdateState>,
    installer_state: State<'_, installer::InstallerState>,
    mode: CheckMode,
) -> Result<UpdateStatus, CmdError> {
    let Some(dir) = crate::session::data_dir(&app) else {
        return Ok(UpdateStatus::default());
    };
    let installed = &app.package_info().version;
    if !is_enabled(&app) {
        return installer_state.check(&dir, installed, mode).await;
    }
    let mut state = state.0.lock().await;
    let record = state.record.get_or_insert_with(|| load_record(&dir));
    let mut completed = None;
    if matches!(mode, CheckMode::Status) {
        if record.installing.is_some() {
            completed = record.take_completed(installed);
            record.available = record.available.take().filter(|version| {
                Version::parse(version).is_ok_and(|version| version.cmp_precedence(installed).is_gt())
            });
            if save_record(&dir, record).is_err() {
                completed = None;
            }
        }
    } else if matches!(mode, CheckMode::Manual) || record.remaining(now_secs()) == 0 {
        let offer = fetch_update(&app).await?;
        record.last_checked = Some(now_secs());
        record.available = offer.as_ref().map(|update| update.version.clone());
        let _ = save_record(&dir, record);
        let keep_download = state.downloaded.as_ref().is_some_and(|downloaded| {
            offer.as_ref().is_some_and(|update| {
                update.version == downloaded.update.version && update.signature == downloaded.update.signature
            })
        });
        if !keep_download {
            state.downloaded = None;
        }
        state.offer = offer;
    }
    let record = state.record.as_ref().expect("갱신 상태 초기화");
    let version = record.available.as_ref().filter(|version| {
        Version::parse(version).is_ok_and(|version| version.cmp_precedence(installed).is_gt())
    });
    Ok(UpdateStatus {
        enabled: true,
        download_only: false,
        version: version.cloned(),
        completed,
        next_check_in: record.remaining(now_secs()),
    })
}

fn unavailable() -> CmdError {
    CmdError::new("UpdateUnavailable", "설치할 업데이트가 바뀌었습니다. 업데이트를 다시 확인해 주세요.")
}

#[tauri::command]
pub async fn download_app_update(
    app: AppHandle,
    state: State<'_, UpdateState>,
    version: String,
    progress: Channel<u8>,
) -> Result<(), CmdError> {
    let mut state = state.0.lock().await;
    if state.record.as_ref().and_then(|record| record.available.as_deref()) != Some(version.as_str()) {
        return Err(unavailable());
    }
    if state.downloaded.as_ref().is_some_and(|downloaded| downloaded.update.version == version) {
        return Ok(());
    }
    if state.offer.is_none() {
        let offer = fetch_update(&app).await?;
        let record = state.record.as_mut().ok_or_else(unavailable)?;
        record.last_checked = Some(now_secs());
        record.available = offer.as_ref().map(|update| update.version.clone());
        if let Some(dir) = crate::session::data_dir(&app) {
            let _ = save_record(&dir, record);
        }
        state.offer = offer;
    }
    let Some(mut update) = state.offer.as_ref().filter(|offer| offer.version == version).cloned() else {
        return Err(unavailable());
    };
    update.timeout = Some(Duration::from_secs(300));
    let mut received = 0_u64;
    let mut last_percent = None;
    let bytes = update.download(|chunk, total| {
        received = received.saturating_add(chunk as u64);
        if let Some(total) = total.filter(|total| *total > 0) {
            let percent = (received.saturating_mul(100) / total).min(100) as u8;
            if last_percent != Some(percent) {
                let _ = progress.send(percent);
                last_percent = Some(percent);
            }
        }
    }, || {}).await.map_err(|_| {
        CmdError::new("UpdateDownload", "다운로드 또는 업데이트 파일 확인에 실패했습니다.")
    })?;
    state.downloaded = Some(DownloadedUpdate { update, bytes: Arc::new(bytes) });
    Ok(())
}

#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    state: State<'_, UpdateState>,
    version: String,
) -> Result<(), CmdError> {
    let mut state = state.0.lock().await;
    let downloaded = state.downloaded.as_ref().filter(|downloaded| downloaded.update.version == version)
        .ok_or_else(unavailable)?;
    let update = downloaded.update.clone();
    let bytes = Arc::clone(&downloaded.bytes);
    let dir = crate::session::data_dir(&app).ok_or_else(unavailable)?;
    let record = state.record.as_mut().ok_or_else(unavailable)?;
    record.installing = Some(version);
    save_record(&dir, record).map_err(|_| {
        CmdError::new("UpdateState", "업데이트 설치 정보를 저장하지 못했습니다.")
    })?;

    // Windows 설치기는 앱 종료를 직접 처리하고, macOS는 설치 뒤 앱을 다시 연다.
    let installed = tauri::async_runtime::spawn_blocking(move || update.install(bytes.as_slice())).await;
    if matches!(installed, Ok(Ok(()))) {
        app.restart();
    }
    record.installing = None;
    let _ = save_record(&dir, record);
    Err(CmdError::new("UpdateInstall", "업데이트를 설치하지 못했습니다."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_is_due_after_seven_days_or_when_clock_moves_back() {
        let record = UpdateRecord { last_checked: Some(100), ..Default::default() };
        assert_eq!(UpdateRecord::default().remaining(100), 0);
        assert_eq!(record.remaining(100), CHECK_INTERVAL);
        assert_eq!(record.remaining(100 + CHECK_INTERVAL - 1), 1);
        assert_eq!(record.remaining(100 + CHECK_INTERVAL), 0);
        assert_eq!(record.remaining(99), 0);
    }

    #[test]
    fn persisted_install_claims_completion_once_for_the_target_version() {
        let dir = tempfile::tempdir().unwrap();
        let version = Version::new(1, 0, 1);
        let record = UpdateRecord { last_checked: Some(100), available: Some(version.to_string()), installing: Some(version.to_string()) };
        save_record(dir.path(), &record).unwrap();
        assert_eq!(load_record(dir.path()).take_completed(&Version::new(1, 0, 0)), None);
        let mut restarted = load_record(dir.path());
        assert_eq!(restarted.take_completed(&version).as_deref(), Some("1.0.1"));
        save_record(dir.path(), &restarted).unwrap();
        assert_eq!(load_record(dir.path()).take_completed(&version), None);
        assert_eq!(load_record(dir.path()).last_checked, Some(100));
    }
}
