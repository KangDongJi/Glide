//! 워크스페이스 전체 검색 및 경량 역색인 (SPEC §3.4, §10 "검색 인덱스 소유").
//!
//! - 메모리에 경량 역색인(토큰 → 문서·줄 번호)을 유지한다.
//! - 루트 전환 시 이전 루트 인덱스를 즉시 폐기하고, 감시 이벤트로 변경된 파일만 증분 갱신한다.
//! - 파일당 2MB를 초과하는 문서는 건너뛴다.
//! - 요청마다 `req_id`를 부여해 새 검색이나 `cancel_search` 시 이전 검색을 즉시 중단한다.

use crate::commands::CmdError;
use crate::state::AppState;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

pub const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_TOTAL_HITS: usize = 500;
const BATCH_SIZE: usize = 40;
const MAX_SNIPPET_CHARS: usize = 160;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub rel: String,
    pub line: u32,
    pub col: u32,
    pub match_len: u32,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchBatch {
    req_id: u64,
    hits: Vec<SearchHit>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchDone {
    req_id: u64,
    total: usize,
    truncated: bool,
    cancelled: bool,
}

#[derive(Default)]
struct DocEntry {
    /// 소문자 검색용 줄과 원문 줄 (1-based 줄 번호 = index + 1)
    lines: Vec<String>,
    lower_lines: Vec<String>,
    tokens: HashSet<String>,
}

#[derive(Default)]
pub struct SearchIndex {
    root: Option<PathBuf>,
    root_gen: u64,
    show_hidden: bool,
    /// rel → 문서 줄 및 토큰 집합
    docs: HashMap<String, DocEntry>,
    /// 역색인: 토큰 → (rel → 1-based 줄 번호 목록)
    postings: HashMap<String, BTreeMap<String, Vec<u32>>>,
}

impl SearchIndex {
    pub fn is_valid_for(&self, root: &Path, root_gen: u64, show_hidden: bool) -> bool {
        self.root.as_deref() == Some(root) && self.root_gen == root_gen && self.show_hidden == show_hidden
    }

    pub fn clear(&mut self) {
        self.root = None;
        self.root_gen = 0;
        self.docs.clear();
        self.postings.clear();
    }

    #[cfg(test)]
    pub fn doc_count(&self) -> usize {
        self.docs.len()
    }

    /// 워크스페이스 전체를 스캔해 역색인을 새로 구축한다.
    pub fn build(&mut self, root: &Path, root_gen: u64, show_hidden: bool) {
        self.clear();
        self.root = Some(root.to_path_buf());
        self.root_gen = root_gen;
        self.show_hidden = show_hidden;

        let walker = ignore::WalkBuilder::new(root)
            .max_depth(Some(crate::tree::MAX_DEPTH))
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
                if crate::tree::DEFAULT_EXCLUDES.contains(&name.as_ref()) {
                    return false;
                }
                if name.starts_with('.') && name != "." && name != ".." {
                    if show_hidden {
                        return true;
                    }
                    return e.file_type().is_some_and(|t| t.is_dir())
                        && crate::tree::VISIBLE_HIDDEN_DIRS.contains(&name.as_ref());
                }
                true
            })
            .build();

        let mut count = 0usize;
        for entry in walker.flatten() {
            if entry.depth() == 0 {
                continue;
            }
            count += 1;
            if count > crate::tree::MAX_ENTRIES {
                break;
            }
            let path = entry.path();
            if !entry.file_type().is_some_and(|t| t.is_file()) || !crate::paths::is_markdown(path) {
                continue;
            }
            if let Ok(rel) = rel_string(root, path) {
                self.index_file_at(&rel, path);
            }
        }
    }

    /// 감시 이벤트로 바뀐 단일 파일을 증분 갱신(또는 삭제)한다.
    pub fn upsert_path(&mut self, root: &Path, root_gen: u64, show_hidden: bool, path: &Path) {
        if !self.is_valid_for(root, root_gen, show_hidden) {
            return;
        }
        let Ok(rel) = rel_string(root, path) else { return };
        if crate::tree::is_excluded_with_hidden(root, path, show_hidden)
            || !crate::paths::is_markdown(path)
            || !path.is_file()
        {
            self.remove_rel(&rel);
            return;
        }
        self.index_file_at(&rel, path);
    }

    pub fn remove_rel(&mut self, rel: &str) {
        if let Some(old) = self.docs.remove(rel) {
            for tok in old.tokens {
                if let Some(map) = self.postings.get_mut(&tok) {
                    map.remove(rel);
                    if map.is_empty() {
                        self.postings.remove(&tok);
                    }
                }
            }
        }
    }

    fn index_file_at(&mut self, rel: &str, path: &Path) {
        self.remove_rel(rel);
        let Ok(meta) = std::fs::metadata(path) else { return };
        if !meta.is_file() || meta.len() > MAX_SEARCH_FILE_BYTES {
            return;
        }
        let Ok(bytes) = std::fs::read(path) else { return };
        if bytes.len() as u64 > MAX_SEARCH_FILE_BYTES {
            return;
        }
        let text = crate::fileio::decode(&bytes).text;
        self.index_text(rel, &text);
    }

    pub fn index_text(&mut self, rel: &str, text: &str) {
        self.remove_rel(rel);
        let mut lines = Vec::new();
        let mut lower_lines = Vec::new();
        let mut doc_tokens: HashSet<String> = HashSet::new();
        let mut per_token_lines: HashMap<String, Vec<u32>> = HashMap::new();

        for (i, line) in text.lines().enumerate() {
            let line_no = (i + 1) as u32;
            let lower = line.to_lowercase();
            let line_toks = extract_tokens(&lower);
            for tok in line_toks {
                per_token_lines.entry(tok.clone()).or_default().push(line_no);
                doc_tokens.insert(tok);
            }
            lines.push(line.to_string());
            lower_lines.push(lower);
        }

        for (tok, line_nos) in per_token_lines {
            self.postings.entry(tok).or_default().insert(rel.to_string(), line_nos);
        }
        self.docs.insert(rel.to_string(), DocEntry { lines, lower_lines, tokens: doc_tokens });
    }

    /// 역색인으로 후보 문서·줄을 좁힌 뒤 정확한 부분 문자열 일치를 반환한다.
    pub fn search(&self, query: &str, max_hits: usize, mut is_cancelled: impl FnMut() -> bool) -> (Vec<SearchHit>, bool, bool) {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return (Vec::new(), false, false);
        }
        let q_tokens = extract_tokens(&q);
        // 역색인 후보 문서·줄 교집합 계산 (토큰이 없으면 전체 문서 스캔 폴백 — 1글자 질의 등)
        let candidates: Vec<(String, Option<BTreeSet<u32>>)> = if !q_tokens.is_empty() {
            let mut posting_lists: Vec<&BTreeMap<String, Vec<u32>>> = Vec::with_capacity(q_tokens.len());
            for tok in &q_tokens {
                match self.postings.get(tok) {
                    Some(map) => posting_lists.push(map),
                    None => return (Vec::new(), false, false), // 필수 토큰 없음 → 0건 즉시 반환
                }
            }
            posting_lists.sort_by_key(|m| m.len());
            let smallest = posting_lists[0];
            let mut out = Vec::new();
            for (rel, lines0) in smallest {
                if posting_lists[1..].iter().all(|m| m.contains_key(rel)) {
                    let mut line_set: BTreeSet<u32> = lines0.iter().copied().collect();
                    for other in &posting_lists[1..] {
                        if let Some(ol) = other.get(rel) {
                            let oset: BTreeSet<u32> = ol.iter().copied().collect();
                            line_set.retain(|ln| oset.contains(ln));
                        }
                    }
                    if !line_set.is_empty() {
                        out.push((rel.clone(), Some(line_set)));
                    }
                }
            }
            out
        } else {
            let mut rels: Vec<String> = self.docs.keys().cloned().collect();
            rels.sort();
            rels.into_iter().map(|r| (r, None)).collect()
        };

        let mut hits = Vec::new();
        let mut truncated = false;
        let q_char_len = q.chars().count() as u32;

        for (rel, line_filter) in candidates {
            if is_cancelled() {
                return (hits, truncated, true);
            }
            let Some(doc) = self.docs.get(&rel) else { continue };
            let line_indices: Vec<usize> = match line_filter {
                Some(set) => set.into_iter().map(|n| (n as usize).saturating_sub(1)).collect(),
                None => (0..doc.lower_lines.len()).collect(),
            };
            for idx in line_indices {
                if is_cancelled() {
                    return (hits, truncated, true);
                }
                let Some(lower) = doc.lower_lines.get(idx) else { continue };
                if let Some(byte_pos) = lower.find(&q) {
                    let orig = doc.lines.get(idx).map(String::as_str).unwrap_or("");
                    let col_chars = lower[..byte_pos].chars().count();
                    let (preview, rel_col) = make_snippet(orig, col_chars, q_char_len as usize);
                    hits.push(SearchHit {
                        rel: rel.clone(),
                        line: (idx + 1) as u32,
                        col: rel_col as u32,
                        match_len: q_char_len,
                        preview,
                    });
                    if hits.len() >= max_hits {
                        truncated = true;
                        return (hits, truncated, false);
                    }
                }
            }
        }
        (hits, truncated, false)
    }
}

/// 영숫자 단어와 2-gram(한글·CJK·영숫자 부분 문자열 지원)을 추출해 경량 역색인 토큰으로 만든다.
fn extract_tokens(lower: &str) -> HashSet<String> {
    let mut toks = HashSet::new();
    let chars: Vec<char> = lower.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if !is_word_char(chars[i]) {
            i += 1;
            continue;
        }
        let start = i;
        while i < chars.len() && is_word_char(chars[i]) {
            i += 1;
        }
        let seg = &chars[start..i];
        if seg.len() >= 2 {
            // 2-gram으로 한글 어절·영문 부분 문자열 모두 역색인 후보에 포함
            for w in seg.windows(2) {
                let mut s = String::with_capacity(8);
                s.push(w[0]);
                s.push(w[1]);
                toks.insert(s);
            }
        }
    }
    toks
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '-'
}

fn make_snippet(line: &str, match_char_start: usize, match_chars: usize) -> (String, usize) {
    let chars: Vec<char> = line.chars().collect();
    if chars.len() <= MAX_SNIPPET_CHARS {
        return (line.to_string(), match_char_start);
    }
    let ctx_before = 40usize;
    let start = match_char_start.saturating_sub(ctx_before);
    let end = (start + MAX_SNIPPET_CHARS).min(chars.len());
    let prefix = if start > 0 { "…" } else { "" };
    let suffix = if end < chars.len() { "…" } else { "" };
    let body: String = chars[start..end].iter().collect();
    let col = (match_char_start - start) + if start > 0 { 1 } else { 0 };
    let _ = match_chars;
    (format!("{prefix}{body}{suffix}"), col)
}

fn rel_string(root: &Path, path: &Path) -> Result<String, ()> {
    let rel = path.strip_prefix(root).map_err(|_| ())?;
    Ok(rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/"))
}

#[derive(Default)]
pub struct SearchState {
    pub index: Arc<Mutex<SearchIndex>>,
    pub active_req: Arc<AtomicU64>,
}

impl SearchState {
    /// 루트 전환 시 이전 루트의 검색 인덱스를 즉시 폐기한다 (SPEC §10 P4).
    pub fn invalidate(&self) {
        self.active_req.store(0, Ordering::SeqCst);
        self.index.lock().unwrap().clear();
    }

    /// 감시 이벤트에서 변경된 경로들을 증분 갱신한다.
    pub fn on_fs_paths(&self, root: &Path, root_gen: u64, show_hidden: bool, paths: &[PathBuf]) {
        let mut idx = self.index.lock().unwrap();
        if !idx.is_valid_for(root, root_gen, show_hidden) {
            return;
        }
        for p in paths {
            idx.upsert_path(root, root_gen, show_hidden, p);
        }
    }
}

/// 워크스페이스 전체 검색: 경량 역색인을 구축/재사용하고 결과를 스트리밍한다 (SPEC §2.5, §3.4).
#[tauri::command]
pub async fn search_workspace(
    req_id: u64,
    query: String,
    app: AppHandle,
    state: State<'_, AppState>,
    search_state: State<'_, SearchState>,
) -> Result<(), CmdError> {
    let (root, root_gen, show_hidden) = {
        let inner = state.0.lock().unwrap();
        let Some(r) = inner.root.clone() else {
            let _ = app.emit_to("main", "search://done", SearchDone { req_id, total: 0, truncated: false, cancelled: false });
            return Ok(());
        };
        (r, inner.root_gen, inner.show_hidden)
    };

    search_state.active_req.store(req_id, Ordering::SeqCst);
    let active = search_state.active_req.clone();
    let index = search_state.index.clone();
    let app2 = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let is_cancelled = || active.load(Ordering::SeqCst) != req_id;
        if is_cancelled() {
            let _ = app2.emit_to("main", "search://done", SearchDone { req_id, total: 0, truncated: false, cancelled: true });
            return;
        }
        // 인덱스가 없거나 루트·숨김 설정이 바뀌었으면 새로 구축
        let need_build = !index.lock().unwrap().is_valid_for(&root, root_gen, show_hidden);
        if need_build {
            let mut fresh = SearchIndex::default();
            fresh.build(&root, root_gen, show_hidden);
            if is_cancelled() {
                let _ = app2.emit_to("main", "search://done", SearchDone { req_id, total: 0, truncated: false, cancelled: true });
                return;
            }
            // 구축 도중 루트가 바뀌었으면 폐기
            let still_current = app2.state::<AppState>().0.lock().unwrap().is_current_root(&root, root_gen);
            if !still_current {
                let _ = app2.emit_to("main", "search://done", SearchDone { req_id, total: 0, truncated: false, cancelled: true });
                return;
            }
            *index.lock().unwrap() = fresh;
        }

        let (hits, truncated, cancelled) = {
            let guard = index.lock().unwrap();
            guard.search(&query, MAX_TOTAL_HITS, is_cancelled)
        };

        let mut sent = 0usize;
        for chunk in hits.chunks(BATCH_SIZE) {
            if is_cancelled() {
                let _ = app2.emit_to("main", "search://done", SearchDone { req_id, total: sent, truncated: false, cancelled: true });
                return;
            }
            sent += chunk.len();
            let _ = app2.emit_to("main", "search://result", SearchBatch { req_id, hits: chunk.to_vec() });
        }
        let _ = app2.emit_to(
            "main",
            "search://done",
            SearchDone { req_id, total: sent, truncated, cancelled: cancelled || is_cancelled() },
        );
    });
    Ok(())
}

/// 진행 중인 전체 검색 요청을 취소한다 (SPEC §2.5, §3.4).
#[tauri::command]
pub fn cancel_search(req_id: u64, search_state: State<'_, SearchState>) {
    let _ = search_state
        .active_req
        .compare_exchange(req_id, 0, Ordering::SeqCst, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct TempWs(PathBuf);
    impl TempWs {
        fn new() -> Self {
            let d = std::env::temp_dir().join(format!("mdv-search-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&d).unwrap();
            Self(d.canonicalize().unwrap())
        }
    }
    impl Drop for TempWs {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }

    #[test]
    fn builds_inverted_index_searches_korean_and_english_and_skips_over_2mb() {
        let ws = TempWs::new();
        fs::create_dir_all(ws.0.join("docs")).unwrap();
        fs::create_dir_all(ws.0.join(".git")).unwrap();
        fs::create_dir_all(ws.0.join(".claude")).unwrap();
        fs::write(ws.0.join("docs/arch.md"), "# 아키텍처 설계\n\n멱등 키 저장소와 outbox 패턴.\n").unwrap();
        fs::write(ws.0.join(".claude/plan.md"), "# 계획\n\n멱등 처리 검증.\n").unwrap();
        fs::write(ws.0.join(".git/ignored.md"), "멱등 git 내부는 제외\n").unwrap();
        // 2MB 초과 파일은 검색에서 건너뛰어야 함 (SPEC §3.4)
        let huge = format!("멱등 {}\n", "a".repeat(2 * 1024 * 1024 + 100));
        fs::write(ws.0.join("huge.md"), huge).unwrap();

        let mut idx = SearchIndex::default();
        idx.build(&ws.0, 1, false);
        assert_eq!(idx.doc_count(), 2, "2MB 초과 및 .git 제외 후 2개 문서만 색인");

        let (hits, trunc, canc) = idx.search("멱등", 50, || false);
        assert!(!trunc && !canc);
        assert_eq!(hits.len(), 2);
        assert!(hits.iter().any(|h| h.rel == "docs/arch.md" && h.line == 3));
        assert!(hits.iter().any(|h| h.rel == ".claude/plan.md" && h.line == 3));

        let (eng_hits, _, _) = idx.search("Outbox", 50, || false);
        assert_eq!(eng_hits.len(), 1);
        assert_eq!(eng_hits[0].rel, "docs/arch.md");
    }

    #[test]
    fn incremental_update_and_root_invalidation_work() {
        let ws = TempWs::new();
        let doc = ws.0.join("note.md");
        fs::write(&doc, "# 초기\n알파 토큰\n").unwrap();

        let mut idx = SearchIndex::default();
        idx.build(&ws.0, 1, false);
        assert_eq!(idx.search("알파", 10, || false).0.len(), 1);
        assert_eq!(idx.search("베타", 10, || false).0.len(), 0);

        // 증분 갱신
        fs::write(&doc, "# 변경\n베타 토큰\n").unwrap();
        idx.upsert_path(&ws.0, 1, false, &doc);
        assert_eq!(idx.search("알파", 10, || false).0.len(), 0, "삭제된 이전 토큰은 검색되지 않아야 함");
        assert_eq!(idx.search("베타", 10, || false).0.len(), 1);

        // 삭제 증분 반영
        fs::remove_file(&doc).unwrap();
        idx.upsert_path(&ws.0, 1, false, &doc);
        assert_eq!(idx.search("베타", 10, || false).0.len(), 0);

        // 루트 전환 폐기
        idx.clear();
        assert_eq!(idx.doc_count(), 0);
        assert!(!idx.is_valid_for(&ws.0, 2, false));
    }

    #[test]
    fn cancellation_stops_search_immediately() {
        let mut idx = SearchIndex::default();
        idx.index_text("a.md", "hello world\n");
        let (hits, _, cancelled) = idx.search("hello", 10, || true);
        assert!(cancelled);
        assert!(hits.is_empty());
    }
}
