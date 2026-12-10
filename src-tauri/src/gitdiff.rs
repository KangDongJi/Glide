//! Git HEAD 대비 작업 트리 변경 표시 (SPEC §10 P5 ③ 기본안, §13 #13).
//!
//! - 시스템 Git으로 로컬 경로와 객체만 조회하고, 작업 트리와의 줄 비교는 Rust에서 수행한다.
//! - 저장소 설정의 외부 필터를 거치지 않으며 원격 객체 가져오기를 금지한다.
//! - 저장소가 아니거나 `git`이 없으면 `available: false`로 반환해 UI가 조용히 숨긴다.
//! - 2MB 초과 파일과 바이너리 파일은 `status: "skipped"`로 생략한다.

use crate::commands::CmdError;
use crate::state::AppState;
use serde::Serialize;
use similar::{Algorithm, DiffOp, TextDiff};
use std::{env, fs, io};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::State;

pub const MAX_GIT_DIFF_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_GIT_METADATA_BYTES: usize = 64 * 1024;
const GIT_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LineRange {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeletedAnchor {
    /// 삭제가 일어난 직전 1-based 줄 번호 (0이면 파일 맨 앞 삭제)
    pub after_line: u32,
    pub count: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffResult {
    pub available: bool,
    /// `"unavailable"` | `"untracked"` | `"clean"` | `"modified"` | `"skipped"`
    pub status: &'static str,
    pub added: Vec<LineRange>,
    pub modified: Vec<LineRange>,
    pub deleted: Vec<DeletedAnchor>,
}

impl GitDiffResult {
    fn unavailable() -> Self {
        Self {
            available: false,
            status: "unavailable",
            added: Vec::new(),
            modified: Vec::new(),
            deleted: Vec::new(),
        }
    }

    fn simple(status: &'static str) -> Self {
        Self {
            available: true,
            status,
            added: Vec::new(),
            modified: Vec::new(),
            deleted: Vec::new(),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum GitExecError {
    NotFound,
    Timeout,
    OutputTooLarge,
    Io,
}

struct GitOutput {
    success: bool,
    stdout: Vec<u8>,
}

/// 셸 없이 `git`을 고정 인자로 실행하고 시간·출력 크기를 엄격히 제한한다.
fn run_git_bounded(
    git_bin: &Path,
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    max_bytes: usize,
) -> Result<GitOutput, GitExecError> {
    let mut cmd = Command::new(git_bin);
    let exec_dir = git_bin.parent().ok_or(GitExecError::NotFound)?;
    // 인덱스 조회에서 파일 감시자를 차단하고, 부분 클론에서는 로컬 객체만 읽는다.
    // GIT_ALLOW_PROTOCOL은 GIT_NO_LAZY_FETCH를 모르는 Git에서도 모든 전송을 차단한다.
    cmd.current_dir(exec_dir)
        .arg("-C")
        .arg(cwd)
        .args([
            "--no-pager",
            "--literal-pathspecs",
            "-c", "core.fsmonitor=false",
            "-c", "core.untrackedCache=false",
        ])
        .args(args)
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            GitExecError::NotFound
        } else {
            GitExecError::Io
        }
    })?;

    let mut stdout = child.stdout.take().ok_or(GitExecError::Io)?;
    let overflow = Arc::new(AtomicBool::new(false));
    let overflow_flag = overflow.clone();

    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let limit = (max_bytes as u64).saturating_add(1);
        let _ = stdout.by_ref().take(limit).read_to_end(&mut buf);
        if buf.len() > max_bytes {
            overflow_flag.store(true, Ordering::SeqCst);
            buf.truncate(max_bytes);
        }
        buf
    });

    let deadline = Instant::now() + timeout;
    let mut poll_ms = 1u64;
    let status = loop {
        if overflow.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = reader.join();
            return Err(GitExecError::OutputTooLarge);
        }
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = reader.join();
                    return Err(GitExecError::Timeout);
                }
                std::thread::sleep(Duration::from_millis(poll_ms));
                poll_ms = (poll_ms * 2).min(10);
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return Err(GitExecError::Io);
            }
        }
    };

    let bytes = reader.join().unwrap_or_default();
    if overflow.load(Ordering::SeqCst) {
        return Err(GitExecError::OutputTooLarge);
    }
    Ok(GitOutput {
        success: status.success(),
        stdout: bytes,
    })
}

fn system_git() -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    let name = if cfg!(windows) { "git.exe" } else { "git" };
    env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(name))
        .find(|candidate| {
            let Ok(meta) = candidate.metadata() else { return false };
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                meta.is_file() && meta.permissions().mode() & 0o111 != 0
            }
            #[cfg(not(unix))]
            meta.is_file()
        })
}

fn resolve_toplevel(doc_dir: &Path, git_bin: &Path) -> Option<PathBuf> {
    if !doc_dir.ancestors().any(|dir| dir.join(".git").exists()) {
        return None;
    }
    let out = git_metadata(git_bin, doc_dir, &["rev-parse", "--show-toplevel"]).ok()?;
    if !out.success {
        return None;
    }
    // git이 결과 끝에 붙인 개행 한 개만 제거한다. 경로 공백은 보존한다.
    let raw = std::str::from_utf8(&out.stdout).ok()?.strip_suffix('\n')?;
    Path::new(raw.strip_suffix('\r').unwrap_or(raw)).canonicalize().ok()
}

fn git_metadata(git_bin: &Path, cwd: &Path, args: &[&str]) -> Result<GitOutput, GitExecError> {
    run_git_bounded(git_bin, cwd, args, GIT_TIMEOUT, MAX_GIT_METADATA_BYTES)
}

fn rel_slash(base: &Path, target: &Path) -> Option<String> {
    let parts: Vec<&str> = target.strip_prefix(base).ok()?
        .iter()
        .map(|part| part.to_str())
        .collect::<Option<_>>()?;
    Some(parts.join("/"))
}

fn read_worktree(path: &Path) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    fs::File::open(path)?.take(MAX_GIT_DIFF_FILE_BYTES + 1).read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn comparable_text(bytes: Vec<u8>) -> Option<String> {
    if bytes.len() as u64 > MAX_GIT_DIFF_FILE_BYTES || bytes.contains(&0) {
        return None;
    }
    let decoded = crate::fileio::decode_owned(bytes);
    (decoded.info.encoding != crate::fileio::TextEncoding::Unknown).then_some(decoded.text)
}

fn diff_lines(old: &str, new: &str) -> GitDiffResult {
    if old == new {
        return GitDiffResult::simple("clean");
    }
    let mut result = GitDiffResult::simple("modified");
    // 빈 줄이 반복되어도 고유한 문단 줄을 기준으로 정렬해 삽입과 삭제를 구분한다.
    let diff = TextDiff::configure()
        .algorithm(Algorithm::Patience)
        .timeout(Duration::from_millis(200))
        .diff_lines(old, new);
    for &op in diff.ops() {
        match op {
            DiffOp::Equal { .. } => {}
            DiffOp::Insert { new_index, new_len, .. } => result.added.push(LineRange {
                start: (new_index + 1) as u32,
                end: (new_index + new_len) as u32,
            }),
            DiffOp::Replace { new_index, new_len, .. } => result.modified.push(LineRange {
                start: (new_index + 1) as u32,
                end: (new_index + new_len) as u32,
            }),
            DiffOp::Delete { old_len, new_index, .. } => result.deleted.push(DeletedAnchor {
                after_line: new_index as u32,
                count: old_len as u32,
            }),
        }
    }
    result
}

/// HEAD에 없는 파일도 Git에서 무시하도록 지정한 경우 표시하지 않는다.
fn new_file_status(git_bin: &Path, toplevel: &Path, rel: &str) -> GitDiffResult {
    let args = ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", rel];
    match git_metadata(git_bin, toplevel, &args) {
        Ok(out) if out.success && out.stdout.is_empty() => GitDiffResult::simple("clean"),
        Ok(out) if out.success => GitDiffResult::simple("untracked"),
        _ => GitDiffResult::simple("skipped"),
    }
}

fn tree_blob_id<'a>(entry: &'a [u8], rel: &str) -> Option<&'a str> {
    let record = std::str::from_utf8(entry).ok()?.strip_suffix('\0')?;
    let (header, path) = record.split_once('\t')?;
    if path != rel {
        return None;
    }
    let (mode, oid) = header.split_once(" blob ")?;
    (matches!(mode, "100644" | "100755")
        && matches!(oid.len(), 40 | 64)
        && oid.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some(oid)
}

/// 활성 루트 안의 문서를 HEAD의 로컬 블롭과 비교한다.
pub fn compute_doc_diff(root: &Path, doc_path: &Path) -> GitDiffResult {
    let Some(git_bin) = system_git() else { return GitDiffResult::unavailable() };
    compute_doc_diff_with_git(root, doc_path, &git_bin)
}

fn compute_doc_diff_with_git(root: &Path, doc_path: &Path, git_bin: &Path) -> GitDiffResult {
    let Ok(canon_doc) = crate::paths::session_file(root, doc_path) else {
        return GitDiffResult::unavailable();
    };
    let Some(toplevel) = resolve_toplevel(canon_doc.parent().unwrap_or(root), git_bin) else {
        return GitDiffResult::unavailable();
    };
    let Some(rel) = rel_slash(&toplevel, &canon_doc) else {
        return GitDiffResult::unavailable();
    };
    let Some(current) = read_worktree(&canon_doc).ok().and_then(comparable_text) else {
        return GitDiffResult::simple("skipped");
    };

    let Ok(tree) = git_metadata(git_bin, &toplevel, &["ls-tree", "--full-tree", "-z", "HEAD", "--", &rel]) else {
        return GitDiffResult::simple("skipped");
    };
    if !tree.success {
        // 최초 커밋 전 HEAD가 없는 경우만 새 파일을 조회한다.
        return match git_metadata(git_bin, &toplevel, &["rev-parse", "--verify", "--quiet", "HEAD"]) {
            Ok(head) if !head.success => new_file_status(git_bin, &toplevel, &rel),
            _ => GitDiffResult::simple("skipped"),
        };
    }
    if tree.stdout.is_empty() {
        return new_file_status(git_bin, &toplevel, &rel);
    }
    let Some(oid) = tree_blob_id(&tree.stdout, &rel) else {
        return GitDiffResult::simple("skipped");
    };
    // 원본 객체만 읽는다. 작업 트리 내용 변환, 필터, 외부 diff는 Git에 맡기지 않는다.
    let Ok(blob) = run_git_bounded(
        git_bin, &toplevel, &["cat-file", "blob", oid], GIT_TIMEOUT, MAX_GIT_DIFF_FILE_BYTES as usize,
    ) else {
        return GitDiffResult::simple("skipped");
    };
    let Some(original) = blob.success.then_some(blob.stdout).and_then(comparable_text) else {
        return GitDiffResult::simple("skipped");
    };
    diff_lines(&original, &current)
}

/// 열린 문서(`doc_id`)의 작업 트리 파일 vs `HEAD` 변경 블록을 반환한다 (SPEC §2.5, §10 P5 ③).
#[tauri::command]
pub async fn git_doc_diff(doc_id: u64, state: State<'_, AppState>) -> Result<GitDiffResult, CmdError> {
    let target = {
        let inner = state.0.lock().unwrap();
        let Some(root) = inner.root.clone() else {
            return Ok(GitDiffResult::unavailable());
        };
        let Some(doc) = inner.docs.get(&doc_id) else {
            return Ok(GitDiffResult::unavailable());
        };
        (root, doc.path.clone())
    };
    tauri::async_runtime::spawn_blocking(move || compute_doc_diff(&target.0, &target.1))
        .await
        .map_err(|e| CmdError::new("IoError", e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let d = std::env::temp_dir().join(format!("mdv-gitdiff-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&d).unwrap();
            Self(d.canonicalize().unwrap())
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn git_ok(dir: &Path, args: &[&str]) {
        let st = Command::new("git")
            .current_dir(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "Tester")
            .env("GIT_AUTHOR_EMAIL", "tester@example.com")
            .env("GIT_COMMITTER_NAME", "Tester")
            .env("GIT_COMMITTER_EMAIL", "tester@example.com")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("git 실행");
        assert!(st.success(), "git {args:?} 실패");
    }

    /// 저장소 설정(`.git/config`)의 `core.fsmonitor`는 `git status` 때 임의 명령을 실행한다.
    /// 문서가 든 폴더가 조작된 저장소여도(압축 파일로 받은 `.git` 등) 앱이 명령을 실행하면 안 된다.
    #[cfg(unix)]
    #[test]
    fn repo_config_fsmonitor_command_is_never_executed() {
        use std::os::unix::fs::PermissionsExt;
        let repo = TempDir::new();
        git_ok(&repo.0, &["init", "-q"]);
        fs::write(repo.0.join("doc.md"), "# 원본\n").unwrap();
        git_ok(&repo.0, &["add", "doc.md"]);
        git_ok(&repo.0, &["commit", "-q", "-m", "init"]);
        let marker = repo.0.join("PWNED");
        let hook = repo.0.join("hook.sh");
        fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\nexit 1\n", marker.display())).unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        git_ok(&repo.0, &["config", "core.fsmonitor", hook.to_str().unwrap()]);
        fs::write(repo.0.join("doc.md"), "# 원본\n추가\n").unwrap();

        let _ = compute_doc_diff(&repo.0, &repo.0.join("doc.md"));
        assert!(!marker.exists(), "저장소 설정의 core.fsmonitor 명령이 실행됨");
    }

    #[test]
    fn compares_lines_with_distinct_insert_replace_and_delete_ranges() {
        let old = "삭제\n제목\n고정\n이전\n끝\n";
        let new = "제목\n삽입\n고정\n새 내용\n끝\n";
        let diff = diff_lines(old, new);
        assert_eq!(diff.added, vec![LineRange { start: 2, end: 2 }]);
        assert_eq!(diff.modified, vec![LineRange { start: 4, end: 4 }]);
        assert_eq!(diff.deleted, vec![DeletedAnchor { after_line: 0, count: 1 }]);
    }

    #[test]
    fn reads_blobs_without_worktree_filters_and_treats_paths_as_literal() {
        let repo = TempDir::new();
        git_ok(&repo.0, &["init", "-q"]);
        let doc = repo.0.join("guide[1].md");
        fs::write(&doc, "# 제목\n이전\n").unwrap();
        fs::write(repo.0.join("guide1.md"), "# 다른 파일\n").unwrap();
        git_ok(&repo.0, &["add", "--", "."]);
        git_ok(&repo.0, &["commit", "-q", "-m", "init"]);

        // 실행 명령을 지정하지 않은 필수 필터도 작업 트리의 변환 경로에 의존하면 조회를 막는다.
        fs::write(repo.0.join(".gitattributes"), "*.md filter=glide-test\n").unwrap();
        git_ok(&repo.0, &["config", "filter.glide-test.required", "true"]);
        fs::write(&doc, "# 제목\r\n새 내용\r\n").unwrap();
        assert_eq!(compute_doc_diff(&repo.0, &doc).modified, vec![LineRange { start: 2, end: 2 }]);
        fs::write(&doc, "# 제목\r\n이전\r\n").unwrap();
        assert_eq!(compute_doc_diff(&repo.0, &doc).status, "clean");

        let ignored = repo.0.join("ignored.md");
        fs::write(repo.0.join(".gitignore"), "ignored.md\n").unwrap();
        fs::write(&ignored, "# 무시할 문서\n").unwrap();
        assert_eq!(compute_doc_diff(&repo.0, &ignored).status, "clean");
    }

    #[test]
    fn non_repo_and_missing_git_binary_return_unavailable() {
        let tmp = TempDir::new();
        let doc = tmp.0.join("plain.md");
        fs::write(&doc, "# 평범한 문서\n").unwrap();

        let res_non_repo = compute_doc_diff(&tmp.0, &doc);
        assert!(!res_non_repo.available);
        assert_eq!(res_non_repo.status, "unavailable");

        git_ok(&tmp.0, &["init", "-q"]);
        let res_no_git = compute_doc_diff_with_git(&tmp.0, &doc, &tmp.0.join("mdv-nonexistent-git-bin-999"));
        assert!(!res_no_git.available);
        assert_eq!(res_no_git.status, "unavailable");
    }

    #[test]
    fn git_repo_detects_clean_untracked_added_modified_deleted_and_dash_filename() {
        let repo = TempDir::new();
        git_ok(&repo.0, &["init", "-q"]);

        let doc = repo.0.join("guide.md");
        fs::write(&doc, "# 제목\n\n첫째 문단\n\n고정 문단\n\n삭제될 문단\n\n유지 문단\n").unwrap();
        let dash_doc = repo.0.join("-leading-dash.md");
        fs::write(&dash_doc, "# 대시 파일\n").unwrap();

        // 최초 커밋 전에는 새 파일(untracked)
        assert_eq!(compute_doc_diff(&repo.0, &doc).status, "untracked");

        git_ok(&repo.0, &["add", "--", "guide.md", "-leading-dash.md"]);
        git_ok(&repo.0, &["commit", "-q", "-m", "init"]);

        // 변경 없음
        let clean = compute_doc_diff(&repo.0, &doc);
        assert!(clean.available);
        assert_eq!(clean.status, "clean");
        assert!(clean.added.is_empty() && clean.modified.is_empty() && clean.deleted.is_empty());

        // 대시로 시작하는 파일도 옵션 주입 없이 안전하게 처리됨
        let dash_clean = compute_doc_diff(&repo.0, &dash_doc);
        assert!(dash_clean.available);
        assert_eq!(dash_clean.status, "clean");

        // 추적 안 되는 새 파일
        let untracked = repo.0.join("new-draft.md");
        fs::write(&untracked, "# 초안\n").unwrap();
        let u = compute_doc_diff(&repo.0, &untracked);
        assert!(u.available);
        assert_eq!(u.status, "untracked");

        // 수정(3행), 고정(5행), 삭제(7행), 추가(끝)
        fs::write(&doc, "# 제목\n\n첫째 문단 수정됨\n\n고정 문단\n\n유지 문단\n\n새로 추가된 문단\n").unwrap();
        let diff = compute_doc_diff(&repo.0, &doc);
        assert!(diff.available);
        assert_eq!(diff.status, "modified");
        assert!(diff.modified.iter().any(|r| r.start == 3), "modified: {diff:?}");
        assert!(!diff.deleted.is_empty(), "deleted: {diff:?}");
        assert!(diff.added.iter().any(|r| r.end == 9), "added: {diff:?}");

        // 2MB 초과 파일과 바이너리는 skipped
        let huge = repo.0.join("huge.md");
        fs::write(&huge, "a".repeat(2 * 1024 * 1024 + 32)).unwrap();
        assert_eq!(compute_doc_diff(&repo.0, &huge).status, "skipped");

        let bin = repo.0.join("bin.md");
        fs::write(&bin, b"# title\n\0\x01\x02binary").unwrap();
        assert_eq!(compute_doc_diff(&repo.0, &bin).status, "skipped");
    }
}
