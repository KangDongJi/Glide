//! 경로 정책 (SPEC §2.6.3).
//!
//! - 기존 파일 읽기: 결합 → canonicalize → 활성 루트 안인지 "경로 구성요소" 단위로 비교
//! - 심볼릭 링크/junction: 따라가되 최종 정규 경로가 루트 안일 때만 허용 (canonicalize가 링크를 해석함)

use std::path::{Component, Path, PathBuf};
use tauri::Manager;

/// 설치 파일은 운영체제가 지정한 다운로드 폴더만 사용한다(§9.4).
pub fn installer_download_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    let dir = app.path().download_dir().ok()?;
    if !dir.is_absolute() {
        return None;
    }
    std::fs::create_dir_all(&dir).ok()?;
    dunce::canonicalize(dir).ok()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathDenied {
    /// 상대 경로에 허용되지 않는 구성요소(절대 경로, 드라이브 접두사 등)가 있음
    BadComponent,
    /// 파일이 없거나 접근할 수 없음
    NotFound,
    /// 최종 경로가 루트 밖
    OutsideRoot,
}

/// `root`는 이미 canonicalize된 경로여야 한다.
pub fn is_within(root: &Path, candidate: &Path) -> bool {
    // Path::starts_with는 문자열이 아니라 구성요소 단위로 비교한다 (`/a/bc`는 `/a/b` 안이 아님).
    candidate.starts_with(root)
}

/// 트리의 루트 기준 경로를 파일 또는 폴더의 검증된 절대 경로로 바꾼다.
pub fn resolve_tree_item(root: &Path, rel: &str) -> Result<PathBuf, PathDenied> {
    let relative = Path::new(rel);
    if rel.is_empty() || relative.components().any(|part| !matches!(part, Component::Normal(_))) {
        return Err(PathDenied::BadComponent);
    }
    let target = root.join(relative).canonicalize().map_err(|_| PathDenied::NotFound)?;
    if !is_within(root, &target) {
        return Err(PathDenied::OutsideRoot);
    }
    Ok(target)
}

/// 문서 디렉터리 기준 상대 경로를 해석해 루트 안의 **기존 파일**로 확정한다.
/// `rel`은 퍼센트 디코딩이 이미 한 번 끝난 값이어야 한다.
pub fn resolve_existing(root: &Path, base_dir: &Path, rel: &str) -> Result<PathBuf, PathDenied> {
    let rel_path = Path::new(rel);
    for c in rel_path.components() {
        match c {
            Component::Normal(_) | Component::CurDir | Component::ParentDir => {}
            // 절대 경로, Windows 드라이브(C:)·UNC 접두사는 상대 참조로 허용하지 않음
            Component::RootDir | Component::Prefix(_) => return Err(PathDenied::BadComponent),
        }
    }
    let joined = base_dir.join(rel_path);
    let canon = joined.canonicalize().map_err(|_| PathDenied::NotFound)?;
    if !canon.is_file() {
        return Err(PathDenied::NotFound);
    }
    if !is_within(root, &canon) {
        return Err(PathDenied::OutsideRoot);
    }
    Ok(canon)
}

/// 문서 링크를 해석한다 (SPEC §5.4, §6.4).
/// - 선행 `/`가 하나 붙은 경로(`/docs/a.md`)는 워크스페이스 루트 기준으로 해석한다.
/// - 그 밖의 상대 경로(`a.md`, `../b.md`)는 현재 문서 폴더(`base_dir`) 기준으로 해석한다.
/// - 둘 다 `resolve_existing`을 거쳐 현재 루트 안의 기존 파일만 허용한다(`//`·`..` 탈출 거부).
pub fn resolve_markdown_link(root: &Path, base_dir: &Path, rel: &str) -> Result<PathBuf, PathDenied> {
    if let Some(stripped) = rel.strip_prefix('/') {
        if stripped.starts_with('/') || stripped.is_empty() {
            return Err(PathDenied::BadComponent);
        }
        resolve_existing(root, root, stripped)
    } else {
        resolve_existing(root, base_dir, rel)
    }
}

/// 이미지로 응답해도 되는 확장자와 MIME (SPEC §2.4).
pub fn image_mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => return None,
    })
}

pub fn is_markdown(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref(),
        Some("md" | "markdown")
    )
}

/// `root` 기준 상대 경로를 '/' 구분 문자열로 반환한다.
pub fn rel_slash(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    Some(
        rel.components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tmp_root(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("mdv-paths-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(p.join("docs/images")).unwrap();
        fs::write(p.join("docs/images/a.png"), b"x").unwrap();
        fs::write(p.join("secret.png"), b"x").unwrap();
        p.canonicalize().unwrap()
    }

    #[test]
    fn allows_file_inside_root() {
        let root = tmp_root("inside");
        let got = resolve_existing(&root, &root.join("docs"), "images/a.png").unwrap();
        assert!(got.ends_with("docs/images/a.png"));
    }

    #[test]
    fn allows_parent_dir_while_inside_root() {
        let root = tmp_root("parent");
        assert!(resolve_existing(&root, &root.join("docs/images"), "../images/a.png").is_ok());
    }

    #[test]
    fn denies_escape_and_absolute() {
        let root = tmp_root("escape");
        let docs_root = root.join("docs").canonicalize().unwrap();
        // 루트를 docs로 좁히면 상위의 secret.png는 루트 밖
        assert_eq!(
            resolve_existing(&docs_root, &docs_root, "../secret.png"),
            Err(PathDenied::OutsideRoot)
        );
        assert_eq!(
            resolve_existing(&root, &root, "/etc/hosts"),
            Err(PathDenied::BadComponent)
        );
        assert_eq!(resolve_existing(&root, &root, "nope.png"), Err(PathDenied::NotFound));
    }

    #[cfg(unix)]
    #[test]
    fn denies_symlink_pointing_outside() {
        let root = tmp_root("symlink");
        let docs_root = root.join("docs").canonicalize().unwrap();
        std::os::unix::fs::symlink(root.join("secret.png"), docs_root.join("link.png")).unwrap();
        assert_eq!(
            resolve_existing(&docs_root, &docs_root, "link.png"),
            Err(PathDenied::OutsideRoot)
        );
    }

    #[test]
    fn component_prefix_is_not_string_prefix() {
        assert!(!is_within(Path::new("/a/b"), Path::new("/a/bc/file")));
        assert!(is_within(Path::new("/a/b"), Path::new("/a/b/c/file")));
    }

    #[test]
    fn markdown_link_supports_root_relative_and_denies_escape() {
        let root = tmp_root("mdlink");
        fs::write(root.join("docs/a.md"), b"# a").unwrap();
        fs::write(root.join("docs/b.md"), b"# b").unwrap();
        let docs = root.join("docs");
        // 하위 폴더(docs/b.md)에서 루트 기준 복사 링크(/docs/a.md)와 문서 기준 링크(a.md) 모두 해석
        assert!(resolve_markdown_link(&root, &docs, "/docs/a.md").unwrap().ends_with("docs/a.md"));
        assert!(resolve_markdown_link(&root, &docs, "a.md").unwrap().ends_with("docs/a.md"));
        // 루트 밖 탈출·이중 슬래시·OS 절대 경로는 차단
        let docs_root = docs.canonicalize().unwrap();
        assert_eq!(resolve_markdown_link(&docs_root, &docs_root, "/../secret.png"), Err(PathDenied::OutsideRoot));
        assert_eq!(resolve_markdown_link(&root, &docs, "//server/share/a.md"), Err(PathDenied::BadComponent));
        assert_eq!(resolve_markdown_link(&root, &docs, "/etc/hosts"), Err(PathDenied::NotFound));
    }
}

/// 세션이 가리키는 기존 문서의 경로를 매번 다시 확인한다.
pub fn session_file(root: &Path, path: &Path) -> std::io::Result<PathBuf> {
    let resolved = path.canonicalize()?;
    if resolved != path || !is_within(root, &resolved) || !resolved.is_file() {
        return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "문서 경로가 변경되었습니다"));
    }
    Ok(resolved)
}

/// OS에 전달할 경로와 UNC 여부. Windows의 확장 접두사는 파일 접근 검증 후에만 제거한다.
#[cfg(windows)]
pub fn os_open_path(path: &Path) -> Option<(PathBuf, bool)> {
    use std::path::Prefix;

    let mut parts = path.components();
    let Component::Prefix(prefix) = parts.next()? else { return None };
    let (mut normalized, unc) = match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
            (PathBuf::from(format!("{}:\\", char::from(letter))), false)
        }
        Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
            let mut root = PathBuf::from(r"\\");
            root.push(server);
            root.push(share);
            (root, true)
        }
        _ => return None,
    };
    if parts.next() != Some(Component::RootDir) {
        return None;
    }
    normalized.push(parts.as_path());
    Some((normalized, unc))
}

#[cfg(not(windows))]
pub fn os_open_path(path: &Path) -> Option<(PathBuf, bool)> {
    path.is_absolute().then(|| (path.to_path_buf(), false))
}

#[cfg(all(test, windows))]
#[test]
fn os_open_path_normalizes_drive_and_unc_paths() {
    assert_eq!(
        os_open_path(Path::new(r"\\?\C:\문서\한국어.md")),
        Some((PathBuf::from(r"C:\문서\한국어.md"), false))
    );
    assert_eq!(
        os_open_path(Path::new(r"\\?\UNC\server\share\문서.md")),
        Some((PathBuf::from(r"\\server\share\문서.md"), true))
    );
    assert!(os_open_path(Path::new(r"\\.\C:\a.md")).is_none());
}

/// 새 자원은 정규화한 문서 폴더 안에서만 만든다. 기존 assets 링크도 확인한다.
pub fn assets_dir(root: &Path, doc: &Path) -> std::io::Result<PathBuf> {
    let doc = session_file(root, doc)?;
    let assets = doc.parent().unwrap().join("assets");
    match std::fs::create_dir(&assets) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e),
    }
    let assets = assets.canonicalize()?;
    if !is_within(root, &assets) || !assets.is_dir() {
        return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "이미지 폴더 접근 거부"));
    }
    Ok(assets)
}
