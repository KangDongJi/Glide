//! 워크스페이스 문서 트리 (SPEC §3.2).
//!
//! `.gitignore` + 기본 제외 목록, 최대 깊이 8, 최대 항목 20,000. 링크는 따라가지 않는다(순환 방지).
//! Markdown 파일과 그것을 포함하는 폴더만 남긴다. 제목은 frontmatter `title` 또는 첫 H1.

use serde::Serialize;
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Component, Path};

pub const MAX_DEPTH: usize = 8;
pub const MAX_ENTRIES: usize = 20_000;
/// 제목·상태를 읽기 위해 앞부분만 읽는 크기와, 제목을 읽을 최대 파일 수
const HEAD_BYTES: usize = 4096;
const MAX_TITLE_READS: usize = 3000;

pub const DEFAULT_EXCLUDES: &[&str] =
    &["node_modules", ".git", "target", "dist", "build", ".venv", "__pycache__", ".idea", ".vscode"];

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

/// 감시 이벤트 경로가 제외 대상인지 (감시자에는 .gitignore가 자동 적용되지 않음)
pub fn is_excluded(root: &Path, path: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(root) else { return true };
    rel.components().any(|c| match c {
        Component::Normal(n) => {
            let n = n.to_string_lossy();
            DEFAULT_EXCLUDES.contains(&n.as_ref()) || (n.starts_with('.') && n != "." && n != "..")
        }
        _ => false,
    })
}

#[derive(Default)]
struct DirBuild {
    dirs: BTreeMap<String, DirBuild>,
    files: Vec<TreeNode>,
}

pub fn scan(root: &Path) -> Tree {
    let mut top = DirBuild::default();
    let mut entries = 0usize;
    let mut truncated = false;
    let mut title_reads = 0usize;

    let walker = ignore::WalkBuilder::new(root)
        .max_depth(Some(MAX_DEPTH))
        .follow_links(false)
        .hidden(true)
        .git_ignore(true)
        .git_exclude(true)
        .require_git(false)
        .filter_entry(|e| !DEFAULT_EXCLUDES.contains(&e.file_name().to_string_lossy().as_ref()))
        .build();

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
            read_head_meta(path)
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

/// 파일 앞부분에서 제목(frontmatter title → 첫 H1)과 frontmatter status를 읽는다.
fn read_head_meta(path: &Path) -> (Option<String>, Option<String>) {
    let mut buf = Vec::with_capacity(HEAD_BYTES);
    if std::fs::File::open(path).and_then(|f| f.take(HEAD_BYTES as u64).read_to_end(&mut buf)).is_err() {
        return (None, None);
    }
    let text = crate::fileio::decode(&buf).text;
    head_meta(&text)
}

fn head_meta(text: &str) -> (Option<String>, Option<String>) {
    let mut lines = text.lines();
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
        title = text
            .lines()
            .skip(rest_start)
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
}
