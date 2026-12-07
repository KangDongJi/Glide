use crate::commands::CmdError;
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{io::Read, time::Duration};

const RELEASES_API: &str = "https://api.github.com/repos/KangDongJi/Glide/releases?per_page=20";
const RELEASE_TAG: &str = "https://github.com/KangDongJi/Glide/releases/tag/";
const MAX_RESPONSE_BYTES: usize = 1024 * 1024;

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    draft: bool,
    prerelease: bool,
}

#[derive(Serialize)]
pub struct LatestRelease {
    version: String,
    prerelease: bool,
    newer: bool,
    url: String,
}

fn fetch_latest_release(installed: Version) -> Result<Option<LatestRelease>, CmdError> {
    let failed = || CmdError::new("ReleaseLookup", "최신 버전을 확인할 수 없습니다.");
    let response = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(5))
        .redirects(0)
        .user_agent("Glide")
        .build()
        .get(RELEASES_API)
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|_| failed())?;
    if response.status() != 200 {
        return Err(failed());
    }

    let mut body = Vec::new();
    response
        .into_reader()
        .take((MAX_RESPONSE_BYTES + 1) as u64)
        .read_to_end(&mut body)
        .map_err(|_| failed())?;
    if body.len() > MAX_RESPONSE_BYTES {
        return Err(failed());
    }
    let releases: Vec<GitHubRelease> = serde_json::from_slice(&body).map_err(|_| failed())?;
    let latest = releases
        .into_iter()
        .filter(|release| !release.draft)
        .filter_map(|release| {
            let tag = release.tag_name.strip_prefix('v').unwrap_or(&release.tag_name);
            Version::parse(tag).ok().map(|version| (version, release))
        })
        .max_by(|(left, _), (right, _)| left.cmp_precedence(right));
    Ok(latest.map(|(version, release)| LatestRelease {
        newer: version.cmp_precedence(&installed).is_gt(),
        prerelease: release.prerelease || !version.pre.is_empty(),
        url: format!("{RELEASE_TAG}{}", release.tag_name),
        version: version.to_string(),
    }))
}

#[tauri::command]
pub async fn check_latest_release(app: tauri::AppHandle) -> Result<Option<LatestRelease>, CmdError> {
    let installed = app.package_info().version.clone();
    tauri::async_runtime::spawn_blocking(move || fetch_latest_release(installed))
        .await
        .map_err(|_| CmdError::new("ReleaseLookup", "최신 버전을 확인할 수 없습니다."))?
}
