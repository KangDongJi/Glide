//! 공개 릴리스의 설치 파일을 내려받는 경로(스펙 §9.4).

use super::{is_enabled, now_secs, remaining, save_json, CheckMode, UpdateStatus};
use crate::{commands::CmdError, paths::installer_download_dir};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, io::{self, Read, Write}, path::Path, time::Duration};
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;
use url::Url;

const REPOSITORY: &str = "KangDongJi/Glide";
const RECORD_FILE: &str = "installer-download.json";
const MAX_INSTALLER_SIZE: u64 = 256 * 1024 * 1024;

#[derive(Clone, Deserialize, Serialize)]
struct Asset {
    name: String,
    state: String,
    size: u64,
    digest: Option<String>,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    assets: Vec<Asset>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Installer {
    version: String,
    asset: Asset,
}

#[derive(Default, Deserialize, Serialize)]
struct Record {
    last_checked: Option<u64>,
    installer: Option<Installer>,
}

#[derive(Default)]
pub struct InstallerState(Mutex<Option<Record>>);

impl InstallerState {
    pub(super) async fn check(&self, dir: &Path, installed: &Version, mode: CheckMode) -> Result<UpdateStatus, CmdError> {
        if installer_names(std::env::consts::OS, std::env::consts::ARCH, installed).is_empty() {
            return Ok(UpdateStatus::default());
        }
        let mut state = self.0.lock().await;
        let record = state.get_or_insert_with(|| {
            fs::read(dir.join(RECORD_FILE)).ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
        });
        if matches!(mode, CheckMode::Manual) || matches!(mode, CheckMode::Scheduled) && remaining(record.last_checked, now_secs()) == 0 {
            let installed = installed.clone();
            record.installer = tauri::async_runtime::spawn_blocking(move || fetch_installer(&installed))
                .await.map_err(|_| lookup_error())??;
            record.last_checked = Some(now_secs());
            let _ = save_json(dir, RECORD_FILE, record);
        }
        let version = record.installer.as_ref().filter(|entry| entry.is_newer(installed)).map(|entry| entry.version.clone());
        Ok(UpdateStatus { enabled: true, download_only: true, version, completed: None,
            next_check_in: remaining(record.last_checked, now_secs()) })
    }
}

fn installer_names(os: &str, arch: &str, version: &Version) -> Vec<String> {
    match (os, arch) {
        ("windows", "x86_64") => vec![format!("Glide-{version}.exe"), format!("Glide_{version}_x64-setup.exe")],
        ("windows", "aarch64") => vec![format!("Glide_{version}_arm64-setup.exe")],
        ("macos", "aarch64") => vec![format!("Glide-{version}.dmg"), format!("Glide_{version}_aarch64.dmg")],
        ("macos", "x86_64") => vec![format!("Glide_{version}_x64.dmg")],
        _ => Vec::new(),
    }
}

impl Asset {
    fn sha256(&self) -> Option<&str> {
        self.digest.as_deref()?.strip_prefix("sha256:")
            .filter(|digest| digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit()))
    }

    fn is_downloadable(&self) -> bool {
        self.state == "uploaded" && (1..=MAX_INSTALLER_SIZE).contains(&self.size) && self.sha256().is_some()
    }
}

impl Installer {
    fn is_newer(&self, installed: &Version) -> bool {
        Version::parse(&self.version).is_ok_and(|version| {
            version.cmp_precedence(installed).is_gt()
                && installer_names(std::env::consts::OS, std::env::consts::ARCH, &version).contains(&self.asset.name)
                && self.asset.is_downloadable()
        })
    }

    fn url(&self) -> String {
        format!("https://github.com/{REPOSITORY}/releases/download/v{}/{}", self.version, self.asset.name)
    }
}

fn select_installer(releases: Vec<Release>, installed: &Version, os: &str, arch: &str) -> Option<Installer> {
    releases.into_iter().filter_map(|mut release| {
        let version = Version::parse(release.tag_name.strip_prefix('v')?).ok()?;
        if release.draft || !version.cmp_precedence(installed).is_gt() {
            return None;
        }
        let index = installer_names(os, arch, &version).iter().find_map(|name| {
            release.assets.iter().position(|asset| &asset.name == name && asset.is_downloadable())
        })?;
        Some((version, release.assets.swap_remove(index)))
    }).max_by(|(left, _), (right, _)| left.cmp_precedence(right))
        .map(|(version, asset)| Installer { version: version.to_string(), asset })
}

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::AgentBuilder::new().redirects(0).timeout(timeout).user_agent("Glide").build()
}

fn lookup_error() -> CmdError {
    CmdError::new("UpdateLookup", "새 버전을 확인하지 못했습니다.")
}

fn download_error() -> CmdError {
    CmdError::new("UpdateDownload", "설치 파일을 내려받거나 확인하지 못했습니다.")
}

fn fetch_installer(installed: &Version) -> Result<Option<Installer>, CmdError> {
    const MAX_RESPONSE: u64 = 2 * 1024 * 1024;
    let url = format!("https://api.github.com/repos/{REPOSITORY}/releases?per_page=20");
    let response = agent(Duration::from_secs(15)).get(&url).set("Accept", "application/vnd.github+json")
        .call().map_err(|_| lookup_error())?;
    if response.status() != 200 {
        return Err(lookup_error());
    }
    let mut body = Vec::new();
    response.into_reader().take(MAX_RESPONSE + 1).read_to_end(&mut body).map_err(|_| lookup_error())?;
    if body.len() as u64 > MAX_RESPONSE {
        return Err(lookup_error());
    }
    let releases = serde_json::from_slice(&body).map_err(|_| lookup_error())?;
    Ok(select_installer(releases, installed, std::env::consts::OS, std::env::consts::ARCH))
}

fn asset_redirect(raw: &str) -> Option<Url> {
    let target = Url::parse(raw).ok()?;
    (target.scheme() == "https" && target.port().is_none() && target.username().is_empty()
        && target.password().is_none() && matches!(target.host_str(), Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")))
        .then_some(target)
}

fn download_response(url: &str) -> Result<ureq::Response, CmdError> {
    let agent = agent(Duration::from_secs(300));
    let first = agent.get(url).call().map_err(|_| download_error())?;
    let response = if matches!(first.status(), 301 | 302 | 303 | 307 | 308) {
        let target = first.header("Location").and_then(asset_redirect).ok_or_else(download_error)?;
        agent.get(target.as_str()).call().map_err(|_| download_error())?
    } else {
        first
    };
    if response.status() != 200 {
        return Err(download_error());
    }
    Ok(response)
}

fn sha256_hex(bytes: [u8; 32]) -> String {
    use std::fmt::Write as _;
    let mut hex = String::with_capacity(64);
    for byte in bytes {
        write!(hex, "{byte:02x}").expect("문자열에 SHA-256을 기록할 수 있어야 합니다");
    }
    hex
}

fn transfer_verified(mut reader: impl Read, mut writer: impl Write, asset: &Asset, mut progress: impl FnMut(u8)) -> io::Result<()> {
    let mut buffer = [0; 32 * 1024];
    let mut sha256 = Sha256::new();
    let mut received = 0;
    let mut last_percent = 0;
    loop {
        let count = reader.read(&mut buffer)?;
        if count == 0 { break; }
        received += count as u64;
        if received > asset.size {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "설치 파일 크기가 일치하지 않습니다."));
        }
        sha256.update(&buffer[..count]);
        writer.write_all(&buffer[..count])?;
        let percent = (received * 100 / asset.size).min(99) as u8;
        if percent != last_percent {
            progress(percent);
            last_percent = percent;
        }
    }
    let actual = sha256_hex(sha256.finalize().into());
    if received != asset.size || !asset.sha256().is_some_and(|expected| expected.eq_ignore_ascii_case(&actual)) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "설치 파일 검증에 실패했습니다."));
    }
    Ok(())
}

#[cfg(windows)]
fn mark_internet_download(path: &Path) -> io::Result<()> {
    let mut stream = path.as_os_str().to_os_string();
    stream.push(":Zone.Identifier");
    fs::write(stream, b"[ZoneTransfer]\r\nZoneId=3\r\n")
}

#[cfg(target_os = "macos")]
fn mark_internet_download(path: &Path) -> io::Result<()> {
    let status = std::process::Command::new("/usr/bin/xattr")
        .args(["-w", "com.apple.quarantine", &format!("0081;{:x};Glide;", now_secs())])
        .arg(path).status()?;
    if status.success() { Ok(()) } else { Err(io::Error::other("다운로드 표시를 기록하지 못했습니다.")) }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn mark_internet_download(_: &Path) -> io::Result<()> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "지원하지 않는 운영체제입니다."))
}

fn existing_installer(path: &Path, asset: &Asset) -> Result<bool, CmdError> {
    let info = match fs::symlink_metadata(path) {
        Ok(info) => info,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err(download_error()),
    };
    if info.file_type().is_file() && info.len() == asset.size && fs::File::open(path).is_ok_and(|file| {
        transfer_verified(file, io::sink(), asset, |_| {}).is_ok()
    }) {
        return Ok(true);
    }
    Err(CmdError::new("UpdateFileExists", "다운로드 폴더에 같은 이름의 다른 파일이 있습니다."))
}

fn save_installer(dir: &Path, installer: &Installer, progress: impl FnMut(u8)) -> Result<(), CmdError> {
    let target = dir.join(&installer.asset.name);
    if existing_installer(&target, &installer.asset)? {
        return Ok(());
    }
    let response = download_response(&installer.url())?;
    store_installer(response.into_reader(), &target, &installer.asset, progress)
}

fn store_installer(reader: impl Read, target: &Path, asset: &Asset, progress: impl FnMut(u8)) -> Result<(), CmdError> {
    let dir = target.parent().ok_or_else(download_error)?;
    let mut temporary = tempfile::NamedTempFile::new_in(dir).map_err(|_| download_error())?;
    transfer_verified(reader, temporary.as_file_mut(), asset, progress)
        .and_then(|()| temporary.as_file().sync_all())
        .and_then(|()| mark_internet_download(temporary.path())).map_err(|_| download_error())?;
    match temporary.persist_noclobber(target) {
        Ok(_) => Ok(()),
        Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists && existing_installer(target, asset)? => Ok(()),
        Err(_) => Err(download_error()),
    }
}

#[tauri::command]
pub async fn download_release_installer(app: AppHandle, state: State<'_, InstallerState>, version: String, progress: Channel<u8>) -> Result<(), CmdError> {
    let state = state.0.lock().await;
    let installer = state.as_ref().and_then(|record| record.installer.as_ref()).filter(|entry| {
        !is_enabled(&app) && entry.version == version && entry.is_newer(&app.package_info().version)
    }).cloned().ok_or_else(super::unavailable)?;
    let dir = installer_download_dir(&app).ok_or_else(folder_error)?;
    tauri::async_runtime::spawn_blocking(move || {
        save_installer(&dir, &installer, |value| { let _ = progress.send(value); })
    }).await.map_err(|_| download_error())?
}

fn folder_error() -> CmdError {
    CmdError::new("UpdateFolder", "다운로드 폴더를 열 수 없습니다.")
}

#[tauri::command]
pub fn open_release_download_folder(app: AppHandle) -> Result<(), CmdError> {
    let dir = installer_download_dir(&app).ok_or_else(folder_error)?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|_| folder_error())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(name: &str, bytes: &[u8]) -> Asset {
        Asset { name: name.into(), state: "uploaded".into(), size: bytes.len() as u64,
            digest: Some(format!("sha256:{}", sha256_hex(Sha256::digest(bytes).into()))) }
    }

    #[test]
    fn selects_only_newer_published_assets_for_this_platform() {
        let releases = ["0.1.2", "0.1.3-rc.1", "0.1.4", "0.1.5", "0.1.6", "0.1.7"].map(|tag| {
            let mut exe = asset(&format!("Glide_{tag}_x64-setup.exe"), b"installer");
            if tag == "0.1.4" { exe.digest = None; }
            if tag == "0.1.5" { exe.name = format!("Glide_{tag}_arm64-setup.exe"); }
            if tag == "0.1.6" { exe.state = "starter".into(); }
            Release { tag_name: format!("v{tag}"), draft: tag == "0.1.7", assets: vec![exe] }
        }).into_iter().collect();
        let result = select_installer(releases, &Version::new(0, 1, 2), "windows", "x86_64").unwrap();
        assert_eq!(result.version, "0.1.3-rc.1");
        let apple = vec![Release { tag_name: "v0.1.3".into(), draft: false,
            assets: vec![asset("Glide-0.1.3.dmg", b"apple")] }];
        assert!(select_installer(apple, &Version::new(0, 1, 2), "macos", "x86_64").is_none());
    }

    #[test]
    fn downloads_only_from_https_release_asset_hosts() {
        assert!(asset_redirect("https://release-assets.githubusercontent.com/a?key=b").is_some());
        assert!(asset_redirect("http://release-assets.githubusercontent.com/a").is_none());
        assert!(asset_redirect("https://release-assets.githubusercontent.com:9443/a").is_none());
        assert!(asset_redirect("https://example.com/a").is_none());
    }

    #[test]
    fn prefers_short_public_names_for_windows_x64_and_apple_silicon() {
        let installed = Version::new(0, 1, 2);
        let cases = [
            ("windows", "x86_64", "Glide-0.1.3.exe", "Glide_0.1.3_x64-setup.exe"),
            ("macos", "aarch64", "Glide-0.1.3.dmg", "Glide_0.1.3_aarch64.dmg"),
        ];
        for (os, arch, short, previous) in cases {
            let release = |assets| Release { tag_name: "v0.1.3".into(), draft: false, assets };
            let offered = select_installer(vec![release(vec![asset(previous, b"installer"), asset(short, b"installer")])], &installed, os, arch).unwrap();
            assert_eq!(offered.asset.name, short);
            let offered = select_installer(vec![release(vec![asset(previous, b"installer")])], &installed, os, arch).unwrap();
            assert_eq!(offered.asset.name, previous);
        }
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn stores_only_verified_files_and_preserves_the_internet_mark() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("Glide-test.bin");
        let asset = asset("Glide-test.bin", b"installer");
        assert!(store_installer(&b"truncated"[..3], &target, &asset, |_| {}).is_err());
        assert!(store_installer(&b"incorrect"[..], &target, &asset, |_| {}).is_err());
        assert!(store_installer(&b"oversized file"[..], &target, &asset, |_| {}).is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        store_installer(&b"installer"[..], &target, &asset, |_| {}).unwrap();
        assert!(existing_installer(&target, &asset).unwrap());
        #[cfg(windows)]
        assert!(fs::read_to_string(target.with_file_name("Glide-test.bin:Zone.Identifier")).unwrap().contains("ZoneId=3"));
        #[cfg(target_os = "macos")]
        assert!(std::process::Command::new("/usr/bin/xattr").args(["-p", "com.apple.quarantine"])
            .arg(&target).status().unwrap().success());
        fs::write(&target, b"user file").unwrap();
        assert!(store_installer(&b"installer"[..], &target, &asset, |_| {}).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"user file");
    }
}
