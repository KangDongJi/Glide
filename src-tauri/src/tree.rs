//! 워크스페이스 문서 트리 (SPEC §3.2).
//!
//! `.gitignore` + 기본 제외 목록, 최대 깊이 8, 최대 항목 20,000. 링크는 따라가지 않는다(순환 방지).
//! Markdown 파일과 그것을 포함하는 폴더만 남긴다. 제목은 frontmatter `title` 또는 첫 H1.

use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

pub const MAX_DEPTH: usize = 8;
pub const MAX_ENTRIES: usize = 20_000;
/// 제목·상태를 읽기 위해 앞부분만 읽는 크기와, 제목을 읽을 최대 파일 수
const HEAD_BYTES: usize = 4096;
const MAX_TITLE_READS: usize = 3000;
const MAX_META_CACHE: usize = 8192;

#[derive(Clone)]
struct CachedMeta {
    len: u64,
    mtime: Option<SystemTime>,
    title: Option<String>,
    status: Option<String>,
}

fn meta_cache() -> &'static Mutex<HashMap<PathBuf, CachedMeta>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedMeta>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub const DEFAULT_EXCLUDES: &[&str] =
    &["node_modules", ".git", "target", "dist", "build", ".venv", "__pycache__", ".idea", ".vscode"];

/// 기본 상태(숨김 폴더 숨김)에서도 트리에 표시하는 숨김 폴더 (SPEC §3.2, §10 P3a+)
pub const VISIBLE_HIDDEN_DIRS: &[&str] = &[".claude", ".github", ".cursor"];

#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    pub name: String,
    /// 루트 기준 상대 경로 ('/' 구분)
    pub rel: String,
    pub dir: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<TreeNode>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Tree {
    pub root_name: String,
    pub nodes: Vec<TreeNode>,
    /// 항목 한도를 넘어 일부만 표시함
    pub truncated: bool,
}

/// 경로가 `.git/` 내부인지 확인한다 (`.git/`은 어떤 설정에서도 항상 제외, SPEC §3.2, §10 P3a+).
pub fn is_in_git_dir(root: &Path, path: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(root) else { return false };
    rel.components().any(|c| matches!(c, Component::Normal(n) if n == ".git"))
}

/// 감시·트리 이벤트 경로가 제외 대상인지 (감시자에는 .gitignore가 자동 적용되지 않음).
/// `show_hidden`이 false여도 `.claude`·`.github`·`.cursor`는 허용하며, `.git`은 항상 제외한다.
pub fn is_excluded_with_hidden(root: &Path, path: &Path, show_hidden: bool) -> bool {
    let Ok(rel) = path.strip_prefix(root) else { return true };
    rel.components().any(|c| match c {
        Component::Normal(n) => {
            let n = n.to_string_lossy();
            if DEFAULT_EXCLUDES.contains(&n.as_ref()) {
                return true;
            }
            if n.starts_with('.') && n != "." && n != ".." {
                return !show_hidden && !VISIBLE_HIDDEN_DIRS.contains(&n.as_ref());
            }
            false
        }
        _ => false,
    })
}

/// 기본 숨김 정책 기준 제외 여부 (`show_hidden = false`).
#[cfg(test)]
pub fn is_excluded(root: &Path, path: &Path) -> bool {
    is_excluded_with_hidden(root, path, false)
}

#[derive(Default)]
struct DirBuild {
    dirs: BTreeMap<String, DirBuild>,
    files: Vec<TreeNode>,
}

#[cfg(test)]
pub fn scan(root: &Path) -> Tree {
    scan_with_options(root, false)
}

/// 워크스페이스 트리·검색이 공유하는 순회기 (`.gitignore`·기본 제외·숨김 폴더 정책 일괄 적용).
pub(crate) fn walk_workspace(root: &Path, show_hidden: bool) -> ignore::Walk {
    ignore::WalkBuilder::new(root)
        .max_depth(Some(MAX_DEPTH))
        .follow_links(false)
        .hidden(false)
        .git_ignore(true)
        .git_exclude(true)
        .require_git(false)
        .filter_entry(move |e| {
            if e.depth() == 0 {
                return true;
            }
            let name = e.file_name().to_string_lossy();
            if DEFAULT_EXCLUDES.contains(&name.as_ref()) {
                return false;
            }
            if name.starts_with('.') && name != "." && name != ".." {
                if show_hidden {
                    return true;
                }
                return e.file_type().is_some_and(|t| t.is_dir())
                    && VISIBLE_HIDDEN_DIRS.contains(&name.as_ref());
            }
            true
        })
        .build()
}

pub fn scan_with_options(root: &Path, show_hidden: bool) -> Tree {
    let mut top = DirBuild::default();
    let mut entries = 0usize;
    let mut truncated = false;
    let mut title_reads = 0usize;

    let walker = walk_workspace(root, show_hidden);

    for entry in walker.flatten() {
        if entry.depth() == 0 {
            continue;
        }
        entries += 1;
        if entries > MAX_ENTRIES {
            truncated = true;
            break;
        }
        let path = entry.path();
        if !entry.file_type().is_some_and(|t| t.is_file()) || !crate::paths::is_markdown(path) {
            continue;
        }
        let Ok(rel) = path.strip_prefix(root) else { continue };
        let parts: Vec<String> = rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
        let (file_name, dirs) = parts.split_last().expect("depth>0이므로 비어 있지 않음");

        let (title, status) = if title_reads < MAX_TITLE_READS {
            title_reads += 1;
            let meta_key = entry.metadata().ok().map(|m| (m.len(), m.modified().ok()));
            read_head_meta_cached(path, meta_key)
        } else {
            (None, None)
        };
        let mut cur = &mut top;
        for d in dirs {
            cur = cur.dirs.entry(d.clone()).or_default();
        }
        cur.files.push(TreeNode {
            name: file_name.clone(),
            rel: parts.join("/"),
            dir: false,
            title,
            status,
            children: Vec::new(),
        });
    }

    Tree {
        root_name: root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        nodes: finish(top, ""),
        truncated,
    }
}

fn finish(b: DirBuild, prefix: &str) -> Vec<TreeNode> {
    let mut dirs: Vec<TreeNode> = b
        .dirs
        .into_iter()
        .map(|(name, sub)| {
            let rel = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            let children = finish(sub, &rel);
            TreeNode { name, rel, dir: true, title: None, status: None, children }
        })
        .filter(|d| !d.children.is_empty())
        .collect();
    let mut files = b.files;
    dirs.sort_by_key(|d| d.name.to_lowercase());
    files.sort_by_key(|f| f.name.to_lowercase());
    dirs.extend(files);
    dirs
}

/// `(파일 크기, 수정 시각)`이 같으면 이전 제목·상태 캐시를 재사용한다.
fn read_head_meta_cached(
    path: &Path,
    meta_key: Option<(u64, Option<SystemTime>)>,
) -> (Option<String>, Option<String>) {
    if let Some((len, mtime)) = meta_key {
        let cache = meta_cache().lock().unwrap();
        if let Some(hit) = cache.get(path) {
            if hit.len == len && hit.mtime == mtime {
                return (hit.title.clone(), hit.status.clone());
            }
        }
    }
    let (title, status) = read_head_meta(path);
    if let Some((len, mtime)) = meta_key {
        let mut cache = meta_cache().lock().unwrap();
        if cache.len() >= MAX_META_CACHE && !cache.contains_key(path) {
            cache.clear();
        }
        cache.insert(
            path.to_path_buf(),
            CachedMeta { len, mtime, title: title.clone(), status: status.clone() },
        );
    }
    (title, status)
}

/// 파일 앞부분에서 제목(frontmatter title → 첫 H1)과 frontmatter status를 읽는다.
/// 4KB 경계에서 잘린 UTF-8 다중 바이트 문자는 마지막 완전한 문자까지만 잘라 CP949 오판정을 막는다.
fn read_head_meta(path: &Path) -> (Option<String>, Option<String>) {
    let Ok(mut f) = std::fs::File::open(path) else {
        return (None, None);
    };
    let mut buf = [0u8; HEAD_BYTES];
    let mut n = 0usize;
    while n < HEAD_BYTES {
        match f.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return (None, None),
        }
    }
    let slice = &buf[..n];
    // UTF-8 빠른 경로 (BOM 포함): 복사·개행 치환 없이 바로 줄 단위로 파싱한다.
    let utf8_body = slice.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(slice);
    if !slice.starts_with(&[0xFF, 0xFE]) && !slice.starts_with(&[0xFE, 0xFF]) {
        match std::str::from_utf8(utf8_body) {
            Ok(s) => return head_meta(s),
            Err(e) if n == HEAD_BYTES && e.error_len().is_none() => {
                // 4KB 경계에서 다중 바이트 문자가 잘린 정상 UTF-8 파일
                if let Ok(s) = std::str::from_utf8(&utf8_body[..e.valid_up_to()]) {
                    return head_meta(s);
                }
            }
            Err(_) => {}
        }
    }
    let text = crate::fileio::decode(slice).text;
    head_meta(&text)
}

fn head_meta(text: &str) -> (Option<String>, Option<String>) {
    // UTF-8 빠른 경로의 원문에도 단독 CR이 올 수 있다. CRLF의 빈 조각은 파싱에 영향을 주지 않는다.
    let mut lines = text.split(['\r', '\n']);
    let full_lines = lines.clone();
    let (mut title, mut status) = (None, None);
    let mut rest_start = 0;
    if text.starts_with("---") {
        lines.next();
        for (i, line) in lines.by_ref().enumerate() {
            if line.trim_end() == "---" {
                rest_start = i + 2;
                break;
            }
            if let Some(v) = line.strip_prefix("title:") {
                title = Some(clean(v));
            } else if let Some(v) = line.strip_prefix("status:") {
                status = Some(clean(v));
            }
        }
    }
    if title.is_none() {
        title = full_lines.skip(rest_start)
            .find_map(|l| l.strip_prefix("# ").map(|t| t.trim().to_string()))
            .filter(|t| !t.is_empty());
    }
    (title.filter(|t| !t.is_empty()), status.filter(|s| !s.is_empty()))
}

fn clean(v: &str) -> String {
    v.trim().trim_matches(|c| c == '"' || c == '\'').chars().take(120).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn head_metadata_supports_single_cr_and_crlf() {
        for ending in ["\r", "\r\n", "\n"] {
            let text = ["---", "status: review", "---", "# 한글 제목", ""].join(ending);
            assert_eq!(head_meta(&text), (Some("한글 제목".into()), Some("review".into())));
        }
    }

    #[test]
    fn scans_markdown_only_and_prunes_empty_dirs() {
        let root = std::env::temp_dir().join(format!("mdv-tree-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for d in ["docs/api", "empty", "node_modules/pkg", ".hidden", "한글 폴더"] {
            fs::create_dir_all(root.join(d)).unwrap();
        }
        fs::write(root.join("README.md"), "# 프로젝트\n").unwrap();
        fs::write(root.join("docs/api/b.md"), "---\ntitle: \"API 설계\"\nstatus: review\n---\n# H\n").unwrap();
        fs::write(root.join("docs/a.markdown"), "본문만\n").unwrap();
        fs::write(root.join("docs/note.txt"), "x").unwrap();
        fs::write(root.join("node_modules/pkg/x.md"), "# x").unwrap();
        fs::write(root.join(".hidden/y.md"), "# y").unwrap();
        fs::write(root.join("한글 폴더/문서 1.md"), "# 한글\n").unwrap();
        fs::write(root.join(".gitignore"), "ignored.md\n").unwrap();
        fs::write(root.join("ignored.md"), "# ignored").unwrap();

        let t = scan(&root);
        let names: Vec<_> = t.nodes.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, ["docs", "한글 폴더", "README.md"], "빈 폴더·제외·숨김·gitignore 제거, 폴더 먼저");
        let docs = &t.nodes[0];
        assert_eq!(docs.children[0].name, "api");
        let b = &docs.children[0].children[0];
        assert_eq!((b.rel.as_str(), b.title.as_deref(), b.status.as_deref()), ("docs/api/b.md", Some("API 설계"), Some("review")));
        assert_eq!(docs.children[1].title, None);
        assert_eq!(t.nodes[2].title.as_deref(), Some("프로젝트"));
        assert!(!t.truncated);
    }

    #[test]
    fn excluded_event_paths() {
        let root = Path::new("/w");
        assert!(is_excluded(root, Path::new("/w/node_modules/a.md")));
        assert!(is_excluded(root, Path::new("/w/.git/index")));
        assert!(is_excluded(root, Path::new("/other/a.md")));
        assert!(!is_excluded(root, Path::new("/w/docs/a.md")));
    }

    #[test]
    fn visible_hidden_dirs_appear_by_default_and_git_is_always_excluded() {
        let root = std::env::temp_dir().join(format!("mdv-tree-hidden-{}", uuid::Uuid::new_v4()));
        let _ = fs::remove_dir_all(&root);
        for d in [".claude/plans", ".github", ".cursor/rules", ".secret", ".git/hooks"] {
            fs::create_dir_all(root.join(d)).unwrap();
        }
        fs::write(root.join(".claude/plans/p.md"), "# Plan\n").unwrap();
        fs::write(root.join(".github/CONTRIBUTING.md"), "# Contrib\n").unwrap();
        fs::write(root.join(".cursor/rules/r.md"), "# Rule\n").unwrap();
        fs::write(root.join(".secret/s.md"), "# Secret\n").unwrap();
        fs::write(root.join(".git/hooks/h.md"), "# Git\n").unwrap();

        let t = scan(&root);
        let names: Vec<_> = t.nodes.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, [".claude", ".cursor", ".github"]);

        let t_all = scan_with_options(&root, true);
        let names_all: Vec<_> = t_all.nodes.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names_all, [".claude", ".cursor", ".github", ".secret"], "숨김 폴더 표시를 켜도 .git은 항상 제외");

        assert!(is_in_git_dir(&root, &root.join(".git/hooks/h.md")));
        assert!(!is_in_git_dir(&root, &root.join(".github/CONTRIBUTING.md")));
        assert!(!is_excluded(&root, &root.join(".claude/plans/p.md")));
        assert!(!is_excluded(&root, &root.join(".github/CONTRIBUTING.md")));
        assert!(!is_excluded(&root, &root.join(".cursor/rules/r.md")));
        assert!(is_excluded(&root, &root.join(".secret/s.md")));
        assert!(!is_excluded_with_hidden(&root, &root.join(".secret/s.md"), true));
        assert!(is_excluded_with_hidden(&root, &root.join(".git/hooks/h.md"), true));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn gitignore_takes_precedence_over_visible_hidden_dirs_in_tree() {
        let root = std::env::temp_dir().join(format!("mdv-tree-gi-{}", uuid::Uuid::new_v4()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join(".github")).unwrap();
        fs::create_dir_all(root.join(".claude")).unwrap();
        fs::write(root.join(".gitignore"), ".github/\n").unwrap();
        fs::write(root.join(".github/ci.md"), "# CI\n").unwrap();
        fs::write(root.join(".claude/plan.md"), "# Plan\n").unwrap();

        let t = scan(&root);
        let names: Vec<_> = t.nodes.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, [".claude"], ".gitignore에 적힌 .github은 트리에서 제외되어야 함");
        let _ = fs::remove_dir_all(&root);
    }
}
