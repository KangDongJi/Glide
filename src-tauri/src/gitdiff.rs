//! Git HEAD 대비 작업 트리 변경 표시 (SPEC §10 P5 ③ 기본안, §13 #13).
//!
//! - 새 외부 의존성(libgit2 등) 없이 시스템 `git` CLI를 직접 호출한다.
//! - 보안: Rust에서만 실행, 셸 금지, 고정 인자 + 루트 안 검증된 경로(`--` 구분자)만 전달,
//!   `GIT_OPTIONAL_LOCKS=0`·`GIT_TERMINAL_PROMPT=0`·타임아웃(3초)·출력 크기 제한(2MB)을 적용한다.
//! - 저장소가 아니거나 `git`이 없으면 `available: false`로 반환해 UI가 조용히 숨긴다.
//! - 2MB 초과 파일과 바이너리 파일은 `status: "skipped"`로 생략한다.

use crate::commands::CmdError;
use crate::state::AppState;
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::State;

pub const MAX_GIT_DIFF_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_GIT_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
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
    git_bin: &str,
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    max_bytes: usize,
) -> Result<GitOutput, GitExecError> {
    let mut cmd = Command::new(git_bin);
    // 저장소 설정이 지정한 외부 프로그램을 실행하지 않는다 (조작된 `.git/config` 대비).
    // core.fsmonitor: status·diff 중 임의 명령 실행. diff.external·textconv는 각 호출의
    // --no-ext-diff·--no-textconv로, 훅은 읽기 전용 명령이라 해당 없음.
    cmd.current_dir(cwd)
        .args(["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false"])
        .args(args)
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

fn rel_slash(base: &Path, target: &Path) -> Option<String> {
    let rel = target.strip_prefix(base).ok()?;
    let parts: Vec<String> = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("/"))
}

fn is_probably_binary(path: &Path) -> std::io::Result<bool> {
    let mut f = std::fs::File::open(path)?;
    let mut sample = [0u8; 8192];
    let n = f.read(&mut sample)?;
    Ok(sample[..n].contains(&0))
}

/// `git diff --unified=0` 출력의 헝크 헤더(`@@ -a[,b] +c[,d] @@`)를 추가·수정·삭제 블록으로 해석한다.
pub fn parse_unified_zero_diff(diff_text: &str) -> Result<(Vec<LineRange>, Vec<LineRange>, Vec<DeletedAnchor>), ()> {
    let mut added = Vec::new();
    let mut modified = Vec::new();
    let mut deleted = Vec::new();

    for line in diff_text.lines() {
        if line.starts_with("Binary files ") && line.ends_with(" differ") {
            return Err(());
        }
        let Some(rest) = line.strip_prefix("@@ -") else {
            continue;
        };
        let Some((header, _)) = rest.split_once(" @@") else {
            continue;
        };
        let Some((old_part, new_part)) = header.split_once(" +") else {
            continue;
        };
        let (_old_start, old_count) = parse_hunk_pair(old_part).ok_or(())?;
        let (new_start, new_count) = parse_hunk_pair(new_part).ok_or(())?;

        match (old_count, new_count) {
            (0, nc) if nc > 0 => {
                added.push(LineRange {
                    start: new_start,
                    end: new_start.saturating_add(nc - 1),
                });
            }
            (oc, nc) if oc > 0 && nc > 0 => {
                modified.push(LineRange {
                    start: new_start,
                    end: new_start.saturating_add(nc - 1),
                });
            }
            (oc, 0) if oc > 0 => {
                deleted.push(DeletedAnchor {
                    after_line: new_start,
                    count: oc,
                });
            }
            _ => {}
        }
    }
    Ok((added, modified, deleted))
}

fn parse_hunk_pair(part: &str) -> Option<(u32, u32)> {
    match part.split_once(',') {
        Some((s, c)) => Some((s.parse().ok()?, c.parse().ok()?)),
        None => Some((part.parse().ok()?, 1)),
    }
}

/// 검증된 루트 안 문서에 대해 `HEAD` 대비 Git 변경을 계산한다.
pub fn compute_doc_diff(root: &Path, doc_path: &Path) -> GitDiffResult {
    compute_doc_diff_with_git(root, doc_path, "git")
}

/// `doc_dir → git toplevel` 캐시 (문서 전환·저장마다 `git rev-parse --show-toplevel` 재실행 방지).
fn toplevel_cache() -> &'static Mutex<HashMap<PathBuf, PathBuf>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, PathBuf>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn has_git_ancestor(dir: &Path) -> bool {
    if std::env::var_os("GIT_DIR").is_some() {
        return true;
    }
    dir.ancestors().any(|a| a.join(".git").exists())
}

fn resolve_toplevel(doc_dir: &Path, git_bin: &str) -> Option<PathBuf> {
    if !has_git_ancestor(doc_dir) {
        return None;
    }
    if git_bin == "git" {
        let cache = toplevel_cache().lock().unwrap();
        if let Some(cached) = cache.get(doc_dir) {
            if cached.join(".git").exists() {
                return Some(cached.clone());
            }
        }
    }
    let top_out = match run_git_bounded(
        git_bin,
        doc_dir,
        &["rev-parse", "--show-toplevel"],
        GIT_TIMEOUT,
        64 * 1024,
    ) {
        Ok(o) if o.success => o,
        _ => return None,
    };
    let top_raw = String::from_utf8_lossy(&top_out.stdout).trim().to_string();
    if top_raw.is_empty() {
        return None;
    }
    let toplevel = PathBuf::from(&top_raw).canonicalize().ok()?;
    if git_bin == "git" {
        let mut cache = toplevel_cache().lock().unwrap();
        if cache.len() >= 128 && !cache.contains_key(doc_dir) {
            cache.clear();
        }
        cache.insert(doc_dir.to_path_buf(), toplevel.clone());
    }
    Some(toplevel)
}

fn compute_doc_diff_with_git(root: &Path, doc_path: &Path, git_bin: &str) -> GitDiffResult {
    let Ok(canon_doc) = crate::paths::session_file(root, doc_path) else {
        return GitDiffResult::unavailable();
    };
    let doc_dir = canon_doc.parent().unwrap_or(root);

    // 1) git 저장소 루트 확인 (비저장소면 .git 조상 검사만으로 즉시 unavailable)
    let Some(toplevel) = resolve_toplevel(doc_dir, git_bin) else {
        return GitDiffResult::unavailable();
    };
    let Some(repo_rel) = rel_slash(&toplevel, &canon_doc) else {
        return GitDiffResult::unavailable();
    };

    // 2) 대용량(>2MB)·바이너리 생략 (SPEC §10 P5 ③)
    let Ok(meta) = std::fs::metadata(&canon_doc) else {
        return GitDiffResult::simple("skipped");
    };
    if meta.len() > MAX_GIT_DIFF_FILE_BYTES {
        return GitDiffResult::simple("skipped");
    }
    if is_probably_binary(&canon_doc).unwrap_or(true) {
        return GitDiffResult::simple("skipped");
    }

    // 3) 파일 추적·변경 여부 확인 (`--`로 옵션 주입 차단)
    let st_out = match run_git_bounded(
        git_bin,
        &toplevel,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", &repo_rel],
        GIT_TIMEOUT,
        64 * 1024,
    ) {
        Ok(o) if o.success => o,
        Err(GitExecError::NotFound) => return GitDiffResult::unavailable(),
        _ => return GitDiffResult::simple("skipped"),
    };
    let st_text = String::from_utf8_lossy(&st_out.stdout);
    if st_text.starts_with("?? ") || st_text.starts_with("A  ") || st_text.starts_with("AM ") {
        return GitDiffResult::simple("untracked");
    }
    // 인덱스·작업 트리 모두 HEAD와 동일하면 추가 `git diff` 호출 없이 clean 확정
    if st_text.is_empty() {
        return GitDiffResult::simple("clean");
    }

    // 4) 작업 트리 파일 vs HEAD unified=0 diff (최초 커밋 전이면 실패 시에만 HEAD 존재 확인)
    let diff_out = match run_git_bounded(
        git_bin,
        &toplevel,
        &[
            "-c",
            "core.quotePath=false",
            "diff",
            "--no-ext-diff",
            "--no-color",
            "--no-textconv",
            "--unified=0",
            "--no-renames",
            "HEAD",
            "--",
            &repo_rel,
        ],
        GIT_TIMEOUT,
        MAX_GIT_OUTPUT_BYTES,
    ) {
        Ok(o) if o.success => o,
        Ok(_) => {
            let head_ok = matches!(
                run_git_bounded(git_bin, &toplevel, &["rev-parse", "--verify", "--quiet", "HEAD"], GIT_TIMEOUT, 4096),
                Ok(o) if o.success
            );
            return if head_ok { GitDiffResult::simple("skipped") } else { GitDiffResult::simple("untracked") };
        }
        Err(GitExecError::NotFound) => return GitDiffResult::unavailable(),
        _ => return GitDiffResult::simple("skipped"),
    };

    let diff_text = String::from_utf8_lossy(&diff_out.stdout);
    if diff_text.trim().is_empty() {
        return GitDiffResult::simple("clean");
    }
    match parse_unified_zero_diff(&diff_text) {
        Ok((added, modified, deleted)) => {
            if added.is_empty() && modified.is_empty() && deleted.is_empty() {
                GitDiffResult::simple("clean")
            } else {
                GitDiffResult {
                    available: true,
                    status: "modified",
                    added,
                    modified,
                    deleted,
                }
            }
        }
        Err(()) => GitDiffResult::simple("skipped"),
    }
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
    fn parses_unified_zero_added_modified_deleted_and_binary() {
        let sample = concat!(
            "diff --git a/doc.md b/doc.md\n",
            "--- a/doc.md\n",
            "+++ b/doc.md\n",
            "@@ -1,2 +0,0 @@\n",
            "-del top 1\n",
            "-del top 2\n",
            "@@ -5,0 +4,2 @@\n",
            "+added 1\n",
            "+added 2\n",
            "@@ -8 +9,3 @@\n",
            "-old\n",
            "+new 1\n",
            "+new 2\n",
            "+new 3\n",
            "@@ -12,2 +15,0 @@\n",
            "-gone 1\n",
            "-gone 2\n",
        );
        let (add, mod_, del) = parse_unified_zero_diff(sample).unwrap();
        assert_eq!(add, vec![LineRange { start: 4, end: 5 }]);
        assert_eq!(mod_, vec![LineRange { start: 9, end: 11 }]);
        assert_eq!(
            del,
            vec![
                DeletedAnchor { after_line: 0, count: 2 },
                DeletedAnchor { after_line: 15, count: 2 },
            ]
        );
        assert!(parse_unified_zero_diff("Binary files a/x and b/x differ\n").is_err());
    }

    #[test]
    fn non_repo_and_missing_git_binary_return_unavailable() {
        let tmp = TempDir::new();
        let doc = tmp.0.join("plain.md");
        fs::write(&doc, "# 평범한 문서\n").unwrap();

        let res_non_repo = compute_doc_diff(&tmp.0, &doc);
        assert!(!res_non_repo.available);
        assert_eq!(res_non_repo.status, "unavailable");

        let res_no_git = compute_doc_diff_with_git(&tmp.0, &doc, "mdv-nonexistent-git-bin-999");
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
