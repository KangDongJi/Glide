//! 워크스페이스 전체 검색, 경량 역색인, 문서 간 링크 그래프·백링크·깨진 링크 검사
//! (SPEC §3.4, §10 P4·P5 "검색 인덱스 소유").
//!
//! - 메모리에 문서 단위 2-gram 역색인 + 헤딩 ID 집합 + 정규화된 링크 그래프·백링크를 유지한다.
//! - 루트 전환 시 이전 루트 인덱스를 즉시 폐기하고, 감시 이벤트·저장으로 변경된 파일만 증분 갱신한다.
//! - 파일당 2MB를 초과하는 문서는 본문 색인에서 건너뛴다(단, 링크 대상 파일 존재 확인은 경로 정책으로 수행).
//! - 검색·초기 구축·깨진 링크 검사는 모두 `spawn_blocking`에서 실행되며 요청 ID로 즉시 취소할 수 있다.

use crate::commands::CmdError;
use crate::paths::PathDenied;
use crate::state::AppState;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::mem::size_of;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use tauri::{AppHandle, Emitter, Manager, State};

pub const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_INDEX_BYTES: usize = 256 * 1024 * 1024;
const MAX_LINK_BYTES_PER_DOC: usize = 8 * 1024 * 1024;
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
    index_limited: bool,
    cancelled: bool,
}

/// 백링크 항목: `source_rel` 문서의 `line`번째 줄이 현재 문서를 가리킴 (SPEC §10 P5 ②).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BacklinkItem {
    pub source_rel: String,
    pub line: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<String>,
    pub raw_href: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BacklinksResult {
    pub rel: String,
    pub items: Vec<BacklinkItem>,
    pub indexed_docs: usize,
    pub index_limited: bool,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum BrokenReason {
    MissingFile,
    MissingAnchor,
    OutsideRoot,
}

/// 깨진 링크 항목 (SPEC §10 P5 ②).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrokenLinkItem {
    pub source_rel: String,
    pub line: u32,
    pub raw_href: String,
    pub reason: BrokenReason,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_rel: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokenLinksResult {
    pub req_id: u64,
    pub cancelled: bool,
    pub total_docs: usize,
    pub index_limited: bool,
    pub items: Vec<BrokenLinkItem>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum LinkKind {
    SameDocAnchor { anchor: String },
    WorkspacePath { target_rel: String, anchor: Option<String> },
    OutsideRoot { anchor: Option<String> },
}

#[derive(Debug, Clone)]
struct DocLink {
    line: u32,
    raw_href: String,
    kind: LinkKind,
}

struct DocEntry {
    rel: String,
    text: String,
    headings: HashSet<String>,
    outgoing: Vec<DocLink>,
    index_bytes: usize,
}

impl DocEntry {
    fn has_anchor(&self, anchor: &str) -> bool {
        if self.headings.contains(anchor) {
            return true;
        }
        if !anchor.starts_with("h-") && self.headings.contains(&format!("h-{anchor}")) {
            return true;
        }
        // 대소문자 정규화 일치 허용 (percent-decode 후 대문자 입력 등)
        let lower = anchor.to_lowercase();
        if self.headings.contains(&lower) {
            return true;
        }
        if !lower.starts_with("h-") && self.headings.contains(&format!("h-{lower}")) {
            return true;
        }
        false
    }
}

#[derive(Debug, Clone)]
struct BacklinkRef {
    source_id: u32,
    source_rel: String,
    line: u32,
    anchor: Option<String>,
    raw_href: String,
}

struct ParsedDoc {
    rel: String,
    text: String,
    tokens: Vec<u64>,
    headings: HashSet<String>,
    outgoing: Vec<DocLink>,
    index_bytes: usize,
    links_limited: bool,
}

#[derive(Default)]
struct IndexBudget {
    used: usize,
    limited: bool,
}

impl IndexBudget {
    fn admit(&mut self, bytes: usize) -> bool {
        let next = self.used.saturating_add(bytes);
        if next > MAX_INDEX_BYTES {
            self.limited = true;
            return false;
        }
        self.used = next;
        true
    }
}

#[derive(Default)]
pub struct SearchIndex {
    root: Option<PathBuf>,
    root_gen: u64,
    show_hidden: bool,
    index_generation: u64,
    next_id: u32,
    budget: IndexBudget,
    docs: HashMap<u32, DocEntry>,
    rel_to_id: HashMap<String, u32>,
    /// 역색인: 2-gram(u64) → 오름차순 정렬된 doc_id 목록
    postings: HashMap<u64, Vec<u32>>,
    /// 역링크: 정규화된 대상 rel → 출처 문서·줄·앵커 목록
    backlinks: HashMap<String, Vec<BacklinkRef>>,
}

impl SearchIndex {
    pub fn is_valid_for(&self, root: &Path, root_gen: u64, show_hidden: bool) -> bool {
        self.root.as_deref() == Some(root) && self.root_gen == root_gen && self.show_hidden == show_hidden
    }

    pub fn clear(&mut self) {
        // 큰 워크스페이스를 떠날 때 HashMap 버킷 할당까지 즉시 해제한다.
        *self = Self { index_generation: self.index_generation.wrapping_add(1), ..Self::default() };
    }

    pub fn doc_count(&self) -> usize {
        self.docs.len()
    }

    /// 워크스페이스 전체를 스캔해 역색인·링크 그래프를 새로 구축한다.
    #[cfg(test)]
    pub fn build(&mut self, root: &Path, root_gen: u64, show_hidden: bool) {
        let _ = self.build_cancellable(root, root_gen, show_hidden, || false);
    }

    /// 워크스페이스 전체를 병렬 스캔·파싱해 역색인·링크 그래프를 구축한다. 취소 시 false 반환.
    pub fn build_cancellable(
        &mut self,
        root: &Path,
        root_gen: u64,
        show_hidden: bool,
        is_cancelled: impl Fn() -> bool + Sync,
    ) -> bool {
        self.clear();

        if !index_path(root, root).is_some_and(|path| path.is_dir()) {
            return false;
        }
        let walker = crate::tree::walk_workspace(root, show_hidden);

        let mut files: Vec<(String, PathBuf)> = Vec::new();
        let mut count = 0usize;
        for entry in walker.flatten() {
            if is_cancelled() {
                return false;
            }
            if entry.depth() == 0 {
                continue;
            }
            count += 1;
            if count > crate::tree::MAX_ENTRIES {
                self.budget.limited = true;
                break;
            }
            let path = entry.path();
            if !entry.file_type().is_some_and(|t| t.is_file()) || !crate::paths::is_markdown(path) {
                continue;
            }
            if let Ok(rel) = rel_string(root, path) {
                files.push((rel, path.to_path_buf()));
            }
        }
        if is_cancelled() {
            return false;
        }

        // 결정적 순서 보장을 위해 rel 오름차순 정렬 (postings Vec도 자동 정렬 상태 유지)
        files.sort_by(|a, b| a.0.cmp(&b.0));

        let total = files.len();
        let workers = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 8)
            .min(total.max(1));

        self.root = Some(root.to_path_buf());
        self.root_gen = root_gen;
        self.show_hidden = show_hidden;
        self.docs.reserve(total);
        self.rel_to_id.reserve(total);

        // 작은 청크 단위로 병렬 파싱해 아직 색인되지 않은 문서의 상주 메모리도 제한한다.
        const CHUNK_SIZE: usize = 16;
        for chunk in files.chunks(CHUNK_SIZE) {
            if is_cancelled() {
                self.clear();
                return false;
            }
            let chunk_len = chunk.len();
            let slots: Vec<Mutex<Option<ParsedDoc>>> = (0..chunk_len).map(|_| Mutex::new(None)).collect();
            let next_idx = AtomicUsize::new(0);
            let chunk_workers = workers.min(chunk_len.max(1));

            let slots_ref = &slots;
            let next_ref = &next_idx;
            let cancel_ref = &is_cancelled;

            std::thread::scope(|s| {
                for _ in 0..chunk_workers {
                    s.spawn(move || loop {
                        if cancel_ref() {
                            break;
                        }
                        let i = next_ref.fetch_add(1, Ordering::Relaxed);
                        if i >= chunk_len {
                            break;
                        }
                        let (ref rel, ref path) = chunk[i];
                        if let Some(parsed) = read_and_parse_file(root, rel, path) {
                            *slots_ref[i].lock().unwrap() = Some(parsed);
                        }
                    });
                }
            });

            if is_cancelled() {
                self.clear();
                return false;
            }

            for slot in slots {
                if is_cancelled() {
                    self.clear();
                    return false;
                }
                if let Some(parsed) = slot.into_inner().unwrap() {
                    self.insert_parsed_sorted(parsed);
                }
            }
        }
        true
    }

    /// 감시 이벤트·저장으로 바뀐 단일 파일(또는 폴더 변경)을 증분 갱신(또는 삭제)한다.
    #[cfg(test)]
    fn upsert_path(&mut self, root: &Path, root_gen: u64, show_hidden: bool, path: &Path) -> bool {
        if !self.is_valid_for(root, root_gen, show_hidden) { return false; }
        self.apply_paths(root, show_hidden, [(path.to_path_buf(), true)])
    }

    fn apply_paths(&mut self, root: &Path, show_hidden: bool, paths: impl IntoIterator<Item = (PathBuf, bool)>) -> bool {
        let mut changed = false;
        let mut parents = HashSet::new();
        for (path, from_watcher) in paths {
            changed |= self.update_path(root, show_hidden, &path, from_watcher, &mut parents);
        }
        for parent in parents {
            changed |= self.prune_missing_in_dir(root, &parent);
        }
        changed
    }

    fn update_path(&mut self, root: &Path, show_hidden: bool, path: &Path, from_watcher: bool, parents: &mut HashSet<String>) -> bool {
        let Ok(rel) = rel_string(root, path) else { return false };
        if rel.is_empty() {
            parents.insert(String::new());
            return false;
        }

        let Some(path) = index_path(root, path) else { return self.remove_tree(&rel) };
        let path = path.as_path();

        // 폴더가 새로 생겼거나 이름이 바뀌어 들어온 경우 그 폴더 하위만 증분 스캔 + 삭제된 파일 정리
        if path.is_dir() {
            if crate::tree::is_excluded_with_hidden(root, path, show_hidden) {
                return false;
            }
            parents.insert(rel.clone());
            let mut staging = IndexBudget::default();
            let delta = scan_directory(root, path, show_hidden, &mut staging,
                |rel, text| self.has_text(rel, text));
            self.budget.limited |= staging.limited;
            return self.apply_directory(&rel, delta);
        }

        if crate::tree::is_excluded_with_hidden(root, path, show_hidden)
            || !crate::paths::is_markdown(path)
            || !path.is_file()
        {
            return self.remove_rel(&rel);
        }
        self.index_file_at(root, &rel, path);
        // macOS FSEvents가 rename 시 이전 파일명 이벤트를 지연·생략할 수 있으므로
        // 기존 경로를 덮어쓴 경우에도 같은 부모 폴더의 사라진 항목을 정리한다.
        if from_watcher {
            parents.insert(rel.rsplit_once('/').map_or("", |(parent, _)| parent).to_owned());
        }
        true
    }

    /// 지정 폴더(빈 문자열이면 루트 직계)에 색인된 문서 중 디스크에 더 이상 없는 항목을 제거한다.
    fn prune_missing_in_dir(&mut self, root: &Path, dir_rel: &str) -> bool {
        let prefix = if dir_rel.is_empty() { String::new() } else { format!("{dir_rel}/") };
        let candidates: Vec<String> = self
            .rel_to_id
            .keys()
            .filter(|k| {
                if prefix.is_empty() {
                    !k.contains('/')
                } else {
                    k.strip_prefix(&prefix).is_some_and(|rest| !rest.contains('/'))
                }
            })
            .cloned()
            .collect();
        let mut removed = false;
        for rel in candidates {
            if crate::paths::session_file(root, &root.join(&rel)).is_err() {
                removed |= self.remove_rel(&rel);
            }
        }
        removed
    }

    fn has_text(&self, rel: &str, text: &str) -> bool {
        self.rel_to_id.get(rel).and_then(|id| self.docs.get(id))
            .is_some_and(|doc| doc.text == text)
    }

    fn apply_directory(&mut self, rel: &str, delta: DirectoryDelta) -> bool {
        let mut changed = self.remove_tree_except(rel, &delta.unchanged);
        for parsed in delta.docs {
            self.insert_parsed_sorted(parsed);
            changed = true;
        }
        changed
    }

    fn remove_tree(&mut self, rel: &str) -> bool {
        self.remove_tree_except(rel, &HashSet::new())
    }

    fn remove_tree_except(&mut self, rel: &str, keep: &HashSet<String>) -> bool {
        let mut removed = self.remove_rel(rel);
        let prefix = format!("{rel}/");
        let descendants: Vec<_> = self.rel_to_id.keys()
            .filter(|key| key.starts_with(&prefix) && !keep.contains(*key))
            .cloned()
            .collect();
        for descendant in descendants {
            removed |= self.remove_rel(&descendant);
        }
        removed
    }

    pub fn remove_rel(&mut self, rel: &str) -> bool {
        let Some(doc_id) = self.rel_to_id.remove(rel) else {
            return false;
        };
        if let Some(old) = self.docs.remove(&doc_id) {
            self.budget.used -= old.index_bytes;
            // DocEntry에 중복 토큰 목록을 상주시키지 않고 삭제·갱신 시에만 원문에서 재추출한다.
            for tok in extract_tokens_u64(&old.text) {
                if let Some(list) = self.postings.get_mut(&tok) {
                    if let Ok(pos) = list.binary_search(&doc_id) {
                        list.remove(pos);
                    }
                    if list.is_empty() {
                        self.postings.remove(&tok);
                    } else {
                        shrink_sparse(list);
                    }
                }
            }
            let mut touched_targets: HashSet<&str> = HashSet::new();
            for link in &old.outgoing {
                if let LinkKind::WorkspacePath { target_rel, .. } = &link.kind {
                    if target_rel != &old.rel {
                        touched_targets.insert(target_rel.as_str());
                    }
                }
            }
            for target in touched_targets {
                if let Some(refs) = self.backlinks.get_mut(target) {
                    refs.retain(|r| r.source_id != doc_id);
                    if refs.is_empty() {
                        self.backlinks.remove(target);
                    } else {
                        shrink_sparse(refs);
                    }
                }
            }
        }
        true
    }

    fn index_file_at(&mut self, root: &Path, rel: &str, path: &Path) {
        self.remove_rel(rel);
        if let Some(parsed) = read_and_parse_file(root, rel, path) {
            self.insert_parsed_sorted(parsed);
        }
    }

    #[cfg(test)]
    pub fn index_text(&mut self, rel: &str, text: &str) {
        self.remove_rel(rel);
        let parsed = parse_doc_entry(rel, text.to_string());
        self.insert_parsed_sorted(parsed);
    }

    /// 문서를 역색인·백링크 맵에 삽입한다 (`doc_id` 단조 증가 시 O(1) push).
    fn insert_parsed_sorted(&mut self, parsed: ParsedDoc) {
        if self.docs.len() >= crate::tree::MAX_ENTRIES {
            self.budget.limited = true;
            return;
        }
        if !self.budget.admit(parsed.index_bytes) {
            return;
        }
        self.budget.limited |= parsed.links_limited;
        let doc_id = self.next_id;
        self.next_id += 1;
        for &tok in &parsed.tokens {
            let list = self.postings.entry(tok).or_default();
            if list.last().is_none_or(|&last| last < doc_id) {
                list.push(doc_id);
            } else if let Err(pos) = list.binary_search(&doc_id) {
                list.insert(pos, doc_id);
            }
        }
        self.register_backlinks(doc_id, &parsed.rel, &parsed.outgoing);
        self.rel_to_id.insert(parsed.rel.clone(), doc_id);
        self.docs.insert(
            doc_id,
            DocEntry {
                rel: parsed.rel,
                text: parsed.text,
                headings: parsed.headings,
                outgoing: parsed.outgoing,
                index_bytes: parsed.index_bytes,
            },
        );
    }

    fn register_backlinks(&mut self, source_id: u32, source_rel: &str, outgoing: &[DocLink]) {
        for link in outgoing {
            if let LinkKind::WorkspacePath { target_rel, anchor } = &link.kind {
                if target_rel == source_rel {
                    continue;
                }
                self.backlinks.entry(target_rel.clone()).or_default().push(BacklinkRef {
                    source_id,
                    source_rel: source_rel.to_string(),
                    line: link.line,
                    anchor: anchor.clone(),
                    raw_href: link.raw_href.clone(),
                });
            }
        }
    }

    /// 특정 문서(`target_rel`)를 가리키는 백링크 목록을 반환한다 (출처 문서·줄 오름차순).
    pub fn backlinks_for(&self, target_rel: &str) -> Vec<BacklinkItem> {
        let norm = normalize_rel_key(target_rel);
        let Some(refs) = self.backlinks.get(&norm) else {
            return Vec::new();
        };
        let mut items: Vec<BacklinkItem> = refs
            .iter()
            .map(|r| BacklinkItem {
                source_rel: r.source_rel.clone(),
                line: r.line,
                anchor: r.anchor.clone(),
                raw_href: r.raw_href.clone(),
            })
            .collect();
        items.sort_by(|a, b| a.source_rel.cmp(&b.source_rel).then(a.line.cmp(&b.line)).then(a.raw_href.cmp(&b.raw_href)));
        items
    }

    /// 워크스페이스 전체의 깨진 링크(없는 파일·없는 앵커·루트 밖 링크)를 검사한다 (SPEC §10 P5 ②).
    pub fn check_broken_links(&self, is_cancelled: impl Fn() -> bool) -> (Vec<BrokenLinkItem>, bool) {
        let mut doc_ids: Vec<(u32, &str)> = self.docs.iter().map(|(&id, d)| (id, d.rel.as_str())).collect();
        doc_ids.sort_by(|a, b| a.1.cmp(b.1));

        let root = self.root.as_deref();
        let mut broken = Vec::new();
        // 동일 비색인 대상 경로의 디스크 존재·탈출 검사 결과를 캐시해 syscall 최소화
        let mut fs_cache: HashMap<String, Result<Option<String>, PathDenied>> = HashMap::new();

        for (doc_id, _) in doc_ids {
            if is_cancelled() {
                return (broken, true);
            }
            let Some(doc) = self.docs.get(&doc_id) else { continue };
            for link in &doc.outgoing {
                match &link.kind {
                    LinkKind::OutsideRoot { anchor } => {
                        broken.push(BrokenLinkItem {
                            source_rel: doc.rel.clone(),
                            line: link.line,
                            raw_href: link.raw_href.clone(),
                            reason: BrokenReason::OutsideRoot,
                            target_rel: None,
                            anchor: anchor.clone(),
                        });
                    }
                    LinkKind::SameDocAnchor { anchor } => {
                        if !doc.has_anchor(anchor) {
                            broken.push(BrokenLinkItem {
                                source_rel: doc.rel.clone(),
                                line: link.line,
                                raw_href: link.raw_href.clone(),
                                reason: BrokenReason::MissingAnchor,
                                target_rel: Some(doc.rel.clone()),
                                anchor: Some(anchor.clone()),
                            });
                        }
                    }
                    LinkKind::WorkspacePath { target_rel, anchor } => {
                        if let Some(&target_id) = self.rel_to_id.get(target_rel) {
                            if let Some(a) = anchor {
                                if let Some(target_doc) = self.docs.get(&target_id) {
                                    if !target_doc.has_anchor(a) {
                                        broken.push(BrokenLinkItem {
                                            source_rel: doc.rel.clone(),
                                            line: link.line,
                                            raw_href: link.raw_href.clone(),
                                            reason: BrokenReason::MissingAnchor,
                                            target_rel: Some(target_rel.clone()),
                                            anchor: Some(a.clone()),
                                        });
                                    }
                                }
                            }
                            continue;
                        }
                        // 색인에 없는 대상: 실제 디스크에서 심볼릭 링크 탈출·비마크다운 파일·2MB 초과 여부 확인
                        let check = if let Some(r) = root {
                            fs_cache
                                .entry(target_rel.clone())
                                .or_insert_with(|| match crate::paths::resolve_existing(r, r, target_rel) {
                                    Ok(canon) => Ok(rel_string(r, &canon).ok()),
                                    Err(e) => Err(e),
                                })
                                .clone()
                        } else {
                            Err(PathDenied::NotFound)
                        };
                        match check {
                            Err(PathDenied::OutsideRoot) | Err(PathDenied::BadComponent) => {
                                broken.push(BrokenLinkItem {
                                    source_rel: doc.rel.clone(),
                                    line: link.line,
                                    raw_href: link.raw_href.clone(),
                                    reason: BrokenReason::OutsideRoot,
                                    target_rel: Some(target_rel.clone()),
                                    anchor: anchor.clone(),
                                });
                            }
                            Err(PathDenied::NotFound) => {
                                broken.push(BrokenLinkItem {
                                    source_rel: doc.rel.clone(),
                                    line: link.line,
                                    raw_href: link.raw_href.clone(),
                                    reason: BrokenReason::MissingFile,
                                    target_rel: Some(target_rel.clone()),
                                    anchor: anchor.clone(),
                                });
                            }
                            Ok(canon_rel) => {
                                // 루트 안의 심볼릭 링크가 색인된 마크다운 문서를 가리키면 앵커까지 검증
                                if let (Some(a), Some(cr)) = (anchor, canon_rel) {
                                    if let Some(&tid) = self.rel_to_id.get(&cr) {
                                        if let Some(tdoc) = self.docs.get(&tid) {
                                            if !tdoc.has_anchor(a) {
                                                broken.push(BrokenLinkItem {
                                                    source_rel: doc.rel.clone(),
                                                    line: link.line,
                                                    raw_href: link.raw_href.clone(),
                                                    reason: BrokenReason::MissingAnchor,
                                                    target_rel: Some(target_rel.clone()),
                                                    anchor: Some(a.clone()),
                                                });
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        (broken, false)
    }

    /// 역색인으로 후보를 좁힌 뒤 문서별 첫 부분 문자열 일치를 반환한다.
    pub fn search(
        &self,
        query: &str,
        max_hits: usize,
        mut is_cancelled: impl FnMut() -> bool,
    ) -> (Vec<SearchHit>, bool, bool) {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return (Vec::new(), false, false);
        }
        let q_tokens = extract_tokens_u64(&q);
        let mut candidate_ids: Vec<u32> = if !q_tokens.is_empty() {
            let mut posting_lists: Vec<&[u32]> = Vec::with_capacity(q_tokens.len());
            for &tok in &q_tokens {
                match self.postings.get(&tok) {
                    Some(list) => posting_lists.push(list.as_slice()),
                    None => return (Vec::new(), false, false),
                }
            }
            posting_lists.sort_by_key(|l| l.len());
            let mut acc: Vec<u32> = posting_lists[0].to_vec();
            for other in &posting_lists[1..] {
                acc = intersect_sorted(&acc, other);
                if acc.is_empty() {
                    return (Vec::new(), false, false);
                }
            }
            acc
        } else {
            self.docs.keys().copied().collect()
        };

        candidate_ids.sort_by(|a, b| {
            let ra = self.docs.get(a).map(|d| d.rel.as_str()).unwrap_or("");
            let rb = self.docs.get(b).map(|d| d.rel.as_str()).unwrap_or("");
            ra.cmp(rb)
        });

        let mut hits = Vec::new();
        let mut truncated = false;
        let q_char_len = q.chars().count() as u32;
        let q_bytes = q.as_bytes();

        for doc_id in candidate_ids {
            if is_cancelled() {
                return (hits, truncated, true);
            }
            let Some(doc) = self.docs.get(&doc_id) else { continue };
            for (idx, line) in doc.text.lines().enumerate() {
                if (idx & 63) == 0 && is_cancelled() {
                    return (hits, truncated, true);
                }
                // ASCII 질의도 Unicode 원문의 소문자(예: K → k)와 일치할 수 있다.
                let found_byte = if line.is_ascii() {
                    find_ascii_ci(line.as_bytes(), q_bytes)
                } else {
                    let lower = line.to_lowercase();
                    lower.find(&q).map(|bp| {
                        // lower의 바이트 위치 → 문자 인덱스를 먼저 구해 원문과 일치시킴
                        let char_col = lower[..bp].chars().count();
                        // 원문에서 char_col의 바이트 오프셋
                        line.char_indices().nth(char_col).map(|(b, _)| b).unwrap_or(line.len())
                    })
                };
                if let Some(byte_pos) = found_byte {
                    let col_chars = line[..byte_pos].chars().count();
                    let (preview, rel_col) = make_snippet(line, col_chars);
                    hits.push(SearchHit {
                        rel: doc.rel.clone(),
                        line: (idx + 1) as u32,
                        col: rel_col as u32,
                        match_len: q_char_len,
                        preview,
                    });
                    if hits.len() >= max_hits {
                        truncated = true;
                        return (hits, truncated, false);
                    }
                    break;
                }
            }
        }
        (hits, truncated, false)
    }
}

fn read_and_parse_file(root: &Path, rel: &str, path: &Path) -> Option<ParsedDoc> {
    Some(parse_doc_entry(rel, read_index_text(root, path)?))
}

fn read_index_text(root: &Path, path: &Path) -> Option<String> {
    let path = crate::paths::session_file(root, path).ok()?;
    let file = std::fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_SEARCH_FILE_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_SEARCH_FILE_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_SEARCH_FILE_BYTES {
        return None;
    }
    Some(crate::fileio::decode_owned(bytes).text)
}

fn parse_doc_entry(rel: &str, text: String) -> ParsedDoc {
    let tokens = extract_tokens_u64(&text);
    let (headings, outgoing, links_limited) = parse_headings_and_links(rel, &text);
    // 해시 버킷·문서 경로 사본, 각 토큰의 posting, 양방향 링크 사본을 포함한 추정 비용.
    let index_bytes = 256 + rel.len() * 2 + text.capacity()
        + tokens.capacity() * size_of::<u64>() + tokens.len() * 96
        + headings.capacity() * 64 + headings.iter().map(String::capacity).sum::<usize>()
        + outgoing.capacity() * size_of::<DocLink>()
        + outgoing.iter().map(|link| link.index_bytes(rel)).sum::<usize>();
    ParsedDoc {
        rel: rel.to_string(),
        text,
        tokens,
        headings,
        outgoing,
        index_bytes,
        links_limited,
    }
}

impl DocLink {
    fn index_bytes(&self, source_rel: &str) -> usize {
        let href = self.raw_href.capacity();
        match &self.kind {
            LinkKind::WorkspacePath { target_rel, anchor } => {
                // 대상별 맵 키, 역링크 항목 및 문자열 사본까지 링크마다 여유 있게 계산한다.
                64 + 4 * size_of::<BacklinkRef>() + source_rel.len() + href * 2 + target_rel.capacity() * 2
                    + anchor.as_ref().map_or(0, |value| value.capacity() * 2)
            }
            LinkKind::SameDocAnchor { anchor } => source_rel.len() + href + anchor.capacity(),
            LinkKind::OutsideRoot { anchor } => source_rel.len() + href + anchor.as_ref().map_or(0, String::capacity),
        }
    }
}

fn shrink_sparse<T>(items: &mut Vec<T>) {
    if items.capacity() > items.len().saturating_mul(4).max(16) {
        items.shrink_to(items.len().saturating_mul(2));
    }
}

/// ASCII 단어 문자를 0..38 인덱스로 매핑 (a-z: 0..26, 0-9: 26..36, '_': 36, '-': 37).
#[inline]
fn ascii_word_idx(b: u8) -> Option<usize> {
    match b {
        b'a'..=b'z' => Some((b - b'a') as usize),
        b'A'..=b'Z' => Some((b - b'A') as usize),
        b'0'..=b'9' => Some(26 + (b - b'0') as usize),
        b'_' => Some(36),
        b'-' => Some(37),
        _ => None,
    }
}

#[inline]
fn ascii_idx_to_char(idx: usize) -> char {
    match idx {
        0..=25 => (b'a' + idx as u8) as char,
        26..=35 => (b'0' + (idx - 26) as u8) as char,
        36 => '_',
        _ => '-',
    }
}

#[inline]
fn pack_bigram(a: char, b: char) -> u64 {
    ((a as u64) << 32) | (b as u64)
}

#[inline]
fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '-'
}

/// 문서 전체에서 고유 2-gram(u64)을 고속 추출한다.
/// ASCII 2-gram(38×38=1,444)은 스택 비트셋으로 해시·힙 할당 없이 처리하고, 한글·CJK 등 비ASCII만 HashSet에 담는다.
fn extract_tokens_u64(text: &str) -> Vec<u64> {
    const ASCII_N: usize = 38;
    let mut ascii_bits = [0u64; (ASCII_N * ASCII_N + 63) / 64]; // 23 * 8 = 184B
    let mut non_ascii: HashSet<u64> = HashSet::new();

    if text.is_ascii() {
        let bytes = text.as_bytes();
        let mut prev: Option<usize> = None;
        for &b in bytes {
            if let Some(cur) = ascii_word_idx(b) {
                if let Some(p) = prev {
                    let bit = p * ASCII_N + cur;
                    ascii_bits[bit >> 6] |= 1u64 << (bit & 63);
                }
                prev = Some(cur);
            } else {
                prev = None;
            }
        }
    } else {
        let mut prev: Option<char> = None;
        let mut prev_ascii: Option<usize> = None;
        for ch in text.chars() {
            if ch.is_ascii() {
                if let Some(cur_a) = ascii_word_idx(ch as u8) {
                    let lc = ascii_idx_to_char(cur_a);
                    if let Some(pa) = prev_ascii {
                        let bit = pa * ASCII_N + cur_a;
                        ascii_bits[bit >> 6] |= 1u64 << (bit & 63);
                    } else if let Some(p) = prev {
                        non_ascii.insert(pack_bigram(p, lc));
                    }
                    prev = Some(lc);
                    prev_ascii = Some(cur_a);
                } else {
                    prev = None;
                    prev_ascii = None;
                }
            } else if is_word_char(ch) {
                for lc in ch.to_lowercase() {
                    if let Some(p) = prev {
                        non_ascii.insert(pack_bigram(p, lc));
                    }
                    prev = Some(lc);
                    prev_ascii = None;
                }
            } else {
                prev = None;
                prev_ascii = None;
            }
        }
    }

    let mut out = Vec::with_capacity(non_ascii.len() + 64);
    for (word_idx, &word) in ascii_bits.iter().enumerate() {
        let mut w = word;
        while w != 0 {
            let tz = w.trailing_zeros() as usize;
            let bit = (word_idx << 6) + tz;
            let a = ascii_idx_to_char(bit / ASCII_N);
            let b = ascii_idx_to_char(bit % ASCII_N);
            out.push(pack_bigram(a, b));
            w &= w - 1;
        }
    }
    out.extend(non_ascii);
    out
}

fn intersect_sorted(a: &[u32], b: &[u32]) -> Vec<u32> {
    let mut out = Vec::with_capacity(a.len().min(b.len()));
    let (mut i, mut j) = (0, 0);
    while i < a.len() && j < b.len() {
        match a[i].cmp(&b[j]) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            std::cmp::Ordering::Equal => {
                out.push(a[i]);
                i += 1;
                j += 1;
            }
        }
    }
    out
}

fn find_ascii_ci(haystack: &[u8], needle_lower: &[u8]) -> Option<usize> {
    let n = needle_lower.len();
    if n == 0 || n > haystack.len() {
        return None;
    }
    let first = needle_lower[0];
    let last_start = haystack.len() - n;
    for i in 0..=last_start {
        if haystack[i].to_ascii_lowercase() == first {
            let mut ok = true;
            for k in 1..n {
                if haystack[i + k].to_ascii_lowercase() != needle_lower[k] {
                    ok = false;
                    break;
                }
            }
            if ok {
                return Some(i);
            }
        }
    }
    None
}

/* ---------- 마크다운 헤딩 ID(comrak Anchorizer) 및 링크 추출 ---------- */

/// 문서에서 헤딩 앵커(`h-…`), 각주(`fn-…`), Markdown 링크(인라인·참조형)를 단일 선형 패스로 추출한다.
fn parse_headings_and_links(source_rel: &str, text: &str) -> (HashSet<String>, Vec<DocLink>, bool) {
    let lines: Vec<&str> = text.lines().collect();
    let mut headings: HashSet<String> = HashSet::new();
    let mut anchorizer = comrak::Anchorizer::new();
    let mut raw_links: Vec<(u32, String)> = Vec::new();
    let mut ref_uses: Vec<(u32, String)> = Vec::new();
    let mut ref_defs: HashMap<String, String> = HashMap::new();

    // 1) YAML frontmatter 건너뛰기 (1행이 `---`이고 닫는 `---`가 있을 때만)
    let mut start_idx = 0usize;
    if lines.first().is_some_and(|l| l.trim_end() == "---") {
        for (i, l) in lines.iter().enumerate().skip(1) {
            if l.trim_end() == "---" {
                start_idx = i + 1;
                break;
            }
        }
    }

    let mut in_fence: Option<(u8, usize)> = None; // (fence char '`' or '~', count)
    let mut prev_para_line: Option<&str> = None;

    for idx in start_idx..lines.len() {
        let line = lines[idx];
        let line_no = (idx + 1) as u32;
        let trimmed_lead = strip_up_to_3_spaces(line);

        // 펜스 코드 블록 진입·종료
        if let Some((fc, flen)) = in_fence {
            if is_closing_fence(trimmed_lead, fc, flen) {
                in_fence = None;
            }
            prev_para_line = None;
            continue;
        }
        if let Some((fc, flen)) = detect_opening_fence(trimmed_lead) {
            in_fence = Some((fc, flen));
            prev_para_line = None;
            continue;
        }

        // Setext 헤딩 (`===` 또는 `---` 밑줄)
        if let Some(prev) = prev_para_line {
            if is_setext_underline(trimmed_lead) {
                let plain = strip_inline_md(prev.trim());
                let slug = anchorizer.anchorize(&plain);
                if !slug.is_empty() {
                    headings.insert(format!("h-{slug}"));
                }
                prev_para_line = None;
                continue;
            }
        }

        // ATX 헤딩 (`#`..`######`)
        if let Some(heading_raw) = parse_atx_heading(trimmed_lead) {
            let plain = strip_inline_md(heading_raw);
            let slug = anchorizer.anchorize(&plain);
            if !slug.is_empty() {
                headings.insert(format!("h-{slug}"));
            }
            // 헤딩 내부에 링크가 있을 수도 있으므로 링크 스캔은 계속 수행
            extract_line_links(line, line_no, &mut raw_links, &mut ref_uses);
            prev_para_line = None;
            continue;
        }

        // 각주 정의 (`[^label]: ...`)
        if let Some(fn_label) = parse_footnote_def(trimmed_lead) {
            headings.insert(format!("fn-{fn_label}"));
            headings.insert(format!("fnref-{fn_label}"));
            extract_line_links(line, line_no, &mut raw_links, &mut ref_uses);
            prev_para_line = None;
            continue;
        }

        // 참조 링크 정의 (`[label]: url`)
        if let Some((label, dest)) = parse_ref_link_def(trimmed_lead) {
            ref_defs.entry(label).or_insert(dest);
            prev_para_line = None;
            continue;
        }

        extract_line_links(line, line_no, &mut raw_links, &mut ref_uses);

        let t = trimmed_lead.trim();
        if t.is_empty()
            || t.starts_with('>')
            || t.starts_with("- ")
            || t.starts_with("* ")
            || t.starts_with("+ ")
            || t.starts_with('|')
        {
            prev_para_line = None;
        } else {
            prev_para_line = Some(line);
        }
    }

    let mut links_limited = false;
    let mut expanded_bytes: usize = raw_links.iter()
        .map(|(_, dest)| size_of::<(u32, String)>() + dest.capacity())
        .sum();
    for (line_no, label) in ref_uses {
        if let Some(dest) = ref_defs.get(&label) {
            expanded_bytes += size_of::<(u32, String)>() + dest.len();
            if expanded_bytes > MAX_LINK_BYTES_PER_DOC {
                links_limited = true;
                break;
            }
            raw_links.push((line_no, dest.clone()));
        }
    }
    raw_links.sort_by_key(|(ln, _)| *ln);

    let mut outgoing = Vec::new();
    let mut link_bytes = 0;
    for (line, raw_href) in raw_links {
        if let Some(kind) = classify_link(source_rel, &raw_href) {
            let link = DocLink { line, raw_href, kind };
            link_bytes += size_of::<DocLink>() + link.index_bytes(source_rel);
            if link_bytes > MAX_LINK_BYTES_PER_DOC {
                links_limited = true;
                break;
            }
            outgoing.push(link);
        }
    }
    (headings, outgoing, links_limited)
}

fn strip_up_to_3_spaces(s: &str) -> &str {
    let b = s.as_bytes();
    let mut i = 0;
    while i < 3 && i < b.len() && b[i] == b' ' {
        i += 1;
    }
    &s[i..]
}

fn detect_opening_fence(s: &str) -> Option<(u8, usize)> {
    let b = s.as_bytes();
    let first = *b.first()?;
    if first != b'`' && first != b'~' {
        return None;
    }
    let count = b.iter().take_while(|&&c| c == first).count();
    if count < 3 {
        return None;
    }
    // 백틱 펜스의 info 문자열에는 백틱이 올 수 없음 (CommonMark)
    if first == b'`' && b[count..].contains(&b'`') {
        return None;
    }
    Some((first, count))
}

fn is_closing_fence(s: &str, fc: u8, min_len: usize) -> bool {
    let b = s.as_bytes();
    let count = b.iter().take_while(|&&c| c == fc).count();
    count >= min_len && b[count..].iter().all(|&c| c == b' ' || c == b'\t' || c == b'\r')
}

fn is_setext_underline(s: &str) -> bool {
    let t = s.trim_end();
    if t.is_empty() {
        return false;
    }
    let first = t.as_bytes()[0];
    (first == b'=' || first == b'-') && t.bytes().all(|b| b == first)
}

fn parse_atx_heading(s: &str) -> Option<&str> {
    let b = s.as_bytes();
    let hashes = b.iter().take_while(|&&c| c == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &s[hashes..];
    if !rest.is_empty() && !rest.starts_with(' ') && !rest.starts_with('\t') {
        return None;
    }
    let mut content = rest.trim();
    // 선택적 닫는 `#` 제거 (공백 뒤에 오는 `#` 시퀀스)
    let without_end = content.trim_end_matches('#');
    if without_end.len() < content.len() && (without_end.is_empty() || without_end.ends_with([' ', '\t'])) {
        content = without_end.trim_end();
    }
    Some(content)
}

fn parse_footnote_def(s: &str) -> Option<String> {
    let rest = s.strip_prefix("[^")?;
    let end = rest.find("]:")?;
    let label = rest[..end].trim();
    if label.is_empty() || label.contains(char::is_whitespace) {
        return None;
    }
    Some(label.to_lowercase())
}

fn parse_ref_link_def(s: &str) -> Option<(String, String)> {
    let rest = s.strip_prefix('[')?;
    if rest.starts_with('^') {
        return None;
    }
    let close = rest.find("]:")?;
    let label = rest[..close].trim().to_lowercase();
    if label.is_empty() {
        return None;
    }
    let after = rest[close + 2..].trim_start();
    if after.is_empty() {
        return None;
    }
    let dest = if let Some(inner) = after.strip_prefix('<') {
        let end = inner.find('>')?;
        inner[..end].trim().to_string()
    } else {
        after.split_whitespace().next()?.to_string()
    };
    if dest.is_empty() {
        return None;
    }
    Some((label, dest))
}

/// 인라인 마크다운 서식을 벗겨 comrak이 헤딩 텍스트로 수집하는 문자열과 일치시킨다.
fn strip_inline_md(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' if i + 1 < bytes.len() => {
                i += 1;
                if let Some(ch) = s[i..].chars().next() {
                    out.push(ch);
                    i += ch.len_utf8();
                }
            }
            b'`' => {
                let tick_len = bytes[i..].iter().take_while(|&&c| c == b'`').count();
                let content_start = i + tick_len;
                if let Some(close_rel) = find_closing_backticks(&bytes[content_start..], tick_len) {
                    out.push_str(&s[content_start..content_start + close_rel]);
                    i = content_start + close_rel + tick_len;
                } else {
                    out.push_str(&s[i..content_start]);
                    i = content_start;
                }
            }
            b'[' => {
                if let Some((label, next_i)) = parse_bracket_link_in_heading(s, i) {
                    out.push_str(&strip_inline_md(label));
                    i = next_i;
                } else {
                    out.push('[');
                    i += 1;
                }
            }
            b'*' | b'_' | b'~' => {
                i += 1;
            }
            b'<' => {
                if let Some(gt) = s[i..].find('>') {
                    i += gt + 1;
                } else {
                    out.push('<');
                    i += 1;
                }
            }
            _ => {
                if let Some(ch) = s[i..].chars().next() {
                    out.push(ch);
                    i += ch.len_utf8();
                } else {
                    break;
                }
            }
        }
    }
    out
}

fn parse_bracket_link_in_heading(s: &str, start: usize) -> Option<(&str, usize)> {
    let bytes = s.as_bytes();
    let mut i = start + 1;
    let mut depth = 1usize;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            i += 2;
            continue;
        }
        if bytes[i] == b'[' {
            depth += 1;
        } else if bytes[i] == b']' {
            depth -= 1;
            if depth == 0 {
                let label = &s[start + 1..i];
                if bytes.get(i + 1) == Some(&b'(') {
                    if let Some((_, after_paren)) = parse_link_dest(s, i + 2) {
                        return Some((label, after_paren));
                    }
                }
                return None;
            }
        }
        i += 1;
    }
    None
}

fn find_closing_backticks(bytes: &[u8], tick_len: usize) -> Option<usize> {
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let run = bytes[i..].iter().take_while(|&&c| c == b'`').count();
            if run == tick_len {
                return Some(i);
            }
            i += run;
        } else {
            i += 1;
        }
    }
    None
}

/// 한 줄에서 인라인 코드 스팬과 이미지를 건너뛰고 Markdown 링크(`[label](dest)`, `[label][ref]`)를 추출한다.
fn extract_line_links(
    line: &str,
    line_no: u32,
    raw_links: &mut Vec<(u32, String)>,
    ref_uses: &mut Vec<(u32, String)>,
) {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' if i + 1 < bytes.len() => {
                i += 2;
            }
            b'`' => {
                let tick_len = bytes[i..].iter().take_while(|&&c| c == b'`').count();
                if let Some(close_rel) = find_closing_backticks(&bytes[i + tick_len..], tick_len) {
                    i = i + tick_len + close_rel + tick_len;
                } else {
                    i += tick_len;
                }
            }
            b'[' => {
                // 바로 앞이 이스케이프되지 않은 `!`이면 이미지이므로 건너뜀
                let is_image = i > 0 && bytes[i - 1] == b'!' && !is_escaped(bytes, i - 1);
                if let Some(close) = find_matching_bracket(bytes, i) {
                    let label = &line[i + 1..close];
                    // 각주 참조 `[^1]`는 건너뜀
                    if label.starts_with('^') {
                        i = close + 1;
                        continue;
                    }
                    if bytes.get(close + 1) == Some(&b'(') {
                        if let Some((dest, after)) = parse_link_dest(line, close + 2) {
                            if !is_image && !dest.is_empty() {
                                raw_links.push((line_no, dest));
                            }
                            i = after;
                            continue;
                        }
                    } else if bytes.get(close + 1) == Some(&b'[') {
                        if let Some(ref_close) = find_matching_bracket(bytes, close + 1) {
                            if !is_image {
                                let ref_label = line[close + 2..ref_close].trim();
                                let key = if ref_label.is_empty() {
                                    label.trim().to_lowercase()
                                } else {
                                    ref_label.to_lowercase()
                                };
                                if !key.is_empty() {
                                    ref_uses.push((line_no, key));
                                }
                            }
                            i = ref_close + 1;
                            continue;
                        }
                    }
                }
                i += 1;
            }
            _ => i += 1,
        }
    }
}

fn is_escaped(bytes: &[u8], idx: usize) -> bool {
    let mut bs = 0usize;
    let mut k = idx;
    while k > 0 && bytes[k - 1] == b'\\' {
        bs += 1;
        k -= 1;
    }
    bs % 2 == 1
}

fn find_matching_bracket(bytes: &[u8], open_idx: usize) -> Option<usize> {
    let mut i = open_idx + 1;
    let mut depth = 1usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' if i + 1 < bytes.len() => i += 2,
            b'`' => {
                let tick_len = bytes[i..].iter().take_while(|&&c| c == b'`').count();
                if let Some(close_rel) = find_closing_backticks(&bytes[i + tick_len..], tick_len) {
                    i = i + tick_len + close_rel + tick_len;
                } else {
                    i += tick_len;
                }
            }
            b'[' => {
                depth += 1;
                i += 1;
            }
            b']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
                i += 1;
            }
            _ => i += 1,
        }
    }
    None
}

/// `(` 바로 다음 위치 `start`에서 링크 대상과 닫는 `)` 다음 인덱스를 파싱한다.
fn parse_link_dest(line: &str, start: usize) -> Option<(String, usize)> {
    let bytes = line.as_bytes();
    let mut i = start;
    while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    // `<...>` 각괄호 대상
    if bytes[i] == b'<' {
        let dest_start = i + 1;
        let mut j = dest_start;
        while j < bytes.len() {
            if bytes[j] == b'\\' && j + 1 < bytes.len() {
                j += 2;
                continue;
            }
            if bytes[j] == b'>' {
                let dest = line[dest_start..j].trim().to_string();
                let mut k = j + 1;
                while k < bytes.len() && bytes[k] != b')' {
                    k += 1;
                }
                if k < bytes.len() && bytes[k] == b')' {
                    return Some((dest, k + 1));
                }
                return None;
            }
            j += 1;
        }
        return None;
    }
    // 일반 대상(균형 잡힌 괄호 허용, 선택적 공백 + 타이틀)
    let dest_start = i;
    let mut paren_depth = 0usize;
    let mut dest_end = None;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            i += 2;
            continue;
        }
        match bytes[i] {
            b'(' => paren_depth += 1,
            b')' => {
                if paren_depth == 0 {
                    let end = dest_end.unwrap_or(i);
                    return Some((line[dest_start..end].trim().to_string(), i + 1));
                }
                paren_depth -= 1;
            }
            b' ' | b'\t' if paren_depth == 0 && dest_end.is_none() => {
                dest_end = Some(i);
            }
            _ => {}
        }
        i += 1;
    }
    None
}

fn classify_link(source_rel: &str, raw_href: &str) -> Option<LinkKind> {
    let trimmed = raw_href.trim();
    if trimmed.is_empty() {
        return None;
    }
    // 스킴 검사
    if let Some(colon) = trimmed.find(':') {
        let scheme = &trimmed[..colon];
        let valid_scheme = !scheme.is_empty()
            && scheme.as_bytes()[0].is_ascii_alphabetic()
            && scheme
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'));
        if valid_scheme {
            let lower = scheme.to_ascii_lowercase();
            // Windows 드라이브 문자 (`C:/...` 또는 `C:\...`)는 루트 밖 절대 경로
            if scheme.len() == 1 && trimmed.as_bytes().get(2).is_some_and(|&c| c == b'/' || c == b'\\') {
                return Some(LinkKind::OutsideRoot { anchor: None });
            }
            if lower == "file" {
                return Some(LinkKind::OutsideRoot { anchor: None });
            }
            // http, https, mailto 등 외부 스킴은 오프라인 링크 검사에서 제외
            return None;
        }
    }

    let (raw_path, raw_anchor) = match trimmed.find('#') {
        Some(idx) => (&trimmed[..idx], Some(&trimmed[idx + 1..])),
        None => (trimmed, None),
    };
    let anchor = raw_anchor
        .map(|a| {
            percent_encoding::percent_decode_str(a)
                .decode_utf8()
                .map(|c| c.into_owned())
                .unwrap_or_else(|_| a.to_string())
        })
        .filter(|a| !a.is_empty());

    // 같은 문서 앵커 (`#h-...`)
    if raw_path.is_empty() {
        return anchor.map(|a| LinkKind::SameDocAnchor { anchor: a });
    }

    // 쿼리 문자열 제거 후 퍼센트 디코딩
    let path_no_query = raw_path.split('?').next().unwrap_or(raw_path);
    let decoded = percent_encoding::percent_decode_str(path_no_query)
        .decode_utf8()
        .map(|c| c.into_owned())
        .unwrap_or_else(|_| path_no_query.to_string());

    // `//server/share` 또는 `\\server\share`
    if decoded.starts_with("//") || decoded.starts_with("\\\\") {
        return Some(LinkKind::OutsideRoot { anchor });
    }

    // 선행 `/`는 워크스페이스 루트 기준(SPEC §5.4, §6.4), 그 외는 현재 문서 폴더 기준
    let mut stack: Vec<String> = if decoded.starts_with('/') {
        Vec::new()
    } else {
        source_rel
            .rsplit_once('/')
            .map(|(dir, _)| dir.split('/').filter(|s| !s.is_empty()).map(String::from).collect())
            .unwrap_or_default()
    };

    let body = decoded.strip_prefix('/').unwrap_or(&decoded);
    for seg in body.split(['/', '\\']) {
        match seg {
            "" | "." => {}
            ".." => {
                if stack.pop().is_none() {
                    return Some(LinkKind::OutsideRoot { anchor });
                }
            }
            normal => stack.push(normal.to_string()),
        }
    }

    if stack.is_empty() {
        return Some(LinkKind::OutsideRoot { anchor });
    }
    Some(LinkKind::WorkspacePath {
        target_rel: stack.join("/"),
        anchor,
    })
}

fn normalize_rel_key(rel: &str) -> String {
    rel.trim()
        .trim_start_matches('/')
        .replace('\\', "/")
}

fn make_snippet(line: &str, match_char_start: usize) -> (String, usize) {
    // 긴 줄 전체를 Vec<char>로 복사하지 않고 스니펫 경계까지만 단일 패스로 순회한다.
    let ctx_before = 40usize;
    let start = match_char_start.saturating_sub(ctx_before);
    let end_limit = start + MAX_SNIPPET_CHARS;

    let mut byte_start = 0usize;
    let mut byte_end = line.len();
    let mut total_chars = 0usize;
    let mut truncated_tail = false;

    for (ci, (bi, _)) in line.char_indices().enumerate() {
        if ci == start {
            byte_start = bi;
        }
        if ci == end_limit {
            byte_end = bi;
            truncated_tail = true;
            break;
        }
        total_chars = ci + 1;
    }

    if !truncated_tail && total_chars <= MAX_SNIPPET_CHARS {
        return (line.to_string(), match_char_start);
    }

    let body = &line[byte_start..byte_end];
    let has_prefix = start > 0;
    let mut out = String::with_capacity(body.len() + 6);
    if has_prefix {
        out.push('…');
    }
    out.push_str(body);
    if truncated_tail {
        out.push('…');
    }
    let col = (match_char_start - start) + usize::from(has_prefix);
    (out, col)
}

fn rel_string(root: &Path, path: &Path) -> Result<String, ()> {
    crate::paths::rel_slash(root, path).ok_or(())
}

fn index_path(root: &Path, path: &Path) -> Option<PathBuf> {
    let resolved = path.canonicalize().ok()?;
    (resolved == path && crate::paths::is_within(root, &resolved)).then_some(resolved)
}

struct BuildingIndex {
    root: PathBuf,
    generation: u64,
    show_hidden: bool,
    paths: HashMap<PathBuf, bool>,
}

#[derive(Default)]
pub struct SearchState {
    pub index: Arc<RwLock<SearchIndex>>,
    build_gate: Mutex<()>,
    update_gate: Mutex<()>,
    building: Mutex<Option<BuildingIndex>>,
    pub active_req: Arc<AtomicU64>,
    pub active_link_req: Arc<AtomicU64>,
}

struct DirectoryDelta {
    unchanged: HashSet<String>,
    docs: Vec<ParsedDoc>,
}

// Windows는 내용 변경 없이도 폴더 변경을 알린다. 경로 검증과 본문 읽기는 유지하고
// 같은 경로의 본문이 일치할 때만 기존 토큰·링크를 재사용한다 (SPEC §10 P08).
fn scan_directory(
    root: &Path, path: &Path, show_hidden: bool, staging: &mut IndexBudget,
    unchanged: impl Fn(&str, &str) -> bool,
) -> DirectoryDelta {
    let mut delta = DirectoryDelta { unchanged: HashSet::new(), docs: Vec::new() };
    for (scanned, entry) in crate::tree::walk_workspace(path, show_hidden).flatten().enumerate() {
        if scanned >= crate::tree::MAX_ENTRIES {
            staging.limited = true;
            break;
        }
        let ep = entry.path();
        if !entry.file_type().is_some_and(|t| t.is_file())
            || !crate::paths::is_markdown(ep)
            || crate::tree::is_excluded_with_hidden(root, ep, show_hidden)
        {
            continue;
        }
        let Ok(rel) = rel_string(root, ep) else { continue };
        let Some(text) = read_index_text(root, ep) else { continue };
        if unchanged(&rel, &text) {
            delta.unchanged.insert(rel);
        } else {
            let parsed = parse_doc_entry(&rel, text);
            if staging.admit(parsed.index_bytes) {
                delta.docs.push(parsed);
            }
        }
    }
    delta
}

enum PreparedPathUpdate {
    PruneRoot,
    RemoveTree { rel: String },
    RemoveFile { rel: String },
    UpsertDir { dir_rel: String, delta: DirectoryDelta },
    UpsertFile { rel: String, parsed: Option<ParsedDoc>, from_watcher: bool },
}

impl SearchState {
    /// 루트 전환 시 이전 루트의 검색·링크 인덱스를 즉시 폐기한다 (SPEC §10 P4·P5).
    pub fn invalidate(&self) {
        self.active_req.store(0, Ordering::SeqCst);
        self.active_link_req.store(0, Ordering::SeqCst);
        let mut building = self.building.lock().unwrap();
        *building = None;
        self.index.write().unwrap().clear();
    }

    /// 감시 이벤트·저장에서 변경된 경로들을 증분 갱신한다. 실제 변경이 있으면 true.
    pub fn on_fs_paths(&self, root: &Path, root_gen: u64, show_hidden: bool, paths: &[PathBuf]) -> bool {
        self.update_paths(root, root_gen, show_hidden, paths, true)
    }

    pub fn on_saved_path(&self, root: &Path, root_gen: u64, show_hidden: bool, path: &PathBuf) -> bool {
        self.update_paths(root, root_gen, show_hidden, std::slice::from_ref(path), false)
    }

    fn update_paths(&self, root: &Path, root_gen: u64, show_hidden: bool, paths: &[PathBuf], from_watcher: bool) -> bool {
        // 감시와 저장이 같은 경로를 겹쳐 읽어 이전 결과를 나중에 게시하지 않도록 한다.
        let _update = self.update_gate.lock().unwrap();
        {
            let mut building = self.building.lock().unwrap();
            if let Some(job) = building.as_mut().filter(|job|
                job.root == root && job.generation == root_gen && job.show_hidden == show_hidden
            ) {
                for path in paths {
                    *job.paths.entry(path.clone()).or_default() |= from_watcher;
                }
                return false;
            }
        }
        // 인덱스가 현재 루트용이 아니면 디스크 I/O 없이 즉시 종료한다.
        let index_generation = {
            let idx = self.index.read().unwrap();
            if !idx.is_valid_for(root, root_gen, show_hidden) {
                return false;
            }
            idx.index_generation
        };

        // 1단계: 파일 읽기·파싱·폴더 순회를 쓰기 락 밖에서 수행해 동시 검색·백링크 조회를 막지 않는다.
        let mut unique: Vec<&PathBuf> = paths.iter().collect();
        // 폴더와 그 안의 파일이 함께 들어오면 개별 파일을 나중에 읽어 반영한다.
        unique.sort_unstable();
        unique.dedup();
        let mut prepared = Vec::with_capacity(unique.len());
        let mut staging = IndexBudget::default();
        for path in unique {
            let Ok(rel) = rel_string(root, path) else { continue };
            if rel.is_empty() {
                prepared.push(PreparedPathUpdate::PruneRoot);
                continue;
            }
            let Some(resolved) = index_path(root, path) else {
                prepared.push(PreparedPathUpdate::RemoveTree { rel });
                continue;
            };
            let path = resolved.as_path();
            if path.is_dir() {
                if crate::tree::is_excluded_with_hidden(root, path, show_hidden) {
                    continue;
                }
                let delta = scan_directory(root, path, show_hidden, &mut staging,
                    |rel, text| self.index.read().unwrap().has_text(rel, text));
                prepared.push(PreparedPathUpdate::UpsertDir { dir_rel: rel, delta });
            } else if crate::tree::is_excluded_with_hidden(root, path, show_hidden)
                || !crate::paths::is_markdown(path)
                || !path.is_file()
            {
                prepared.push(PreparedPathUpdate::RemoveFile { rel });
            } else {
                let parsed = read_and_parse_file(root, &rel, path)
                    .filter(|doc| staging.admit(doc.index_bytes));
                prepared.push(PreparedPathUpdate::UpsertFile { rel, parsed, from_watcher });
            }
        }

        // 2단계: 감시 이벤트의 부모 폴더에서 사라진 문서 후보를 골라 락 밖에서 확인한다.
        let prune_candidates: Vec<String> = {
            let idx = self.index.read().unwrap();
            if idx.index_generation != index_generation {
                return false;
            }
            let mut dirs = HashSet::new();
            for item in &prepared {
                match item {
                    PreparedPathUpdate::PruneRoot => { dirs.insert(String::new()); }
                    PreparedPathUpdate::UpsertDir { dir_rel, .. } => { dirs.insert(dir_rel.clone()); }
                    PreparedPathUpdate::UpsertFile { rel, from_watcher: true, .. } => {
                        dirs.insert(rel.rsplit_once('/').map_or("", |(p, _)| p).to_owned());
                    }
                    _ => {}
                }
            }
            let mut cands = Vec::new();
            for dir_rel in dirs {
                let prefix = if dir_rel.is_empty() { String::new() } else { format!("{dir_rel}/") };
                for k in idx.rel_to_id.keys() {
                    let in_dir = if prefix.is_empty() {
                        !k.contains('/')
                    } else {
                        k.strip_prefix(&prefix).is_some_and(|rest| !rest.contains('/'))
                    };
                    if in_dir {
                        cands.push(k.clone());
                    }
                }
            }
            cands
        };
        let missing_rels: Vec<String> = prune_candidates
            .into_iter()
            .filter(|rel| crate::paths::session_file(root, &root.join(rel)).is_err())
            .collect();

        // 3단계: 쓰기 락 안에서는 순수 메모리 갱신만 수행한다.
        let mut idx = self.index.write().unwrap();
        if idx.index_generation != index_generation {
            return false;
        }
        let mut changed = staging.limited && !idx.budget.limited;
        idx.budget.limited |= staging.limited;
        for item in prepared {
            match item {
                PreparedPathUpdate::PruneRoot => {}
                PreparedPathUpdate::RemoveTree { rel } => {
                    changed |= idx.remove_tree(&rel);
                }
                PreparedPathUpdate::RemoveFile { rel } => {
                    changed |= idx.remove_rel(&rel);
                }
                PreparedPathUpdate::UpsertDir { dir_rel, delta } => {
                    changed |= idx.apply_directory(&dir_rel, delta);
                }
                PreparedPathUpdate::UpsertFile { rel, parsed, .. } => {
                    idx.remove_rel(&rel);
                    if let Some(parsed) = parsed {
                        idx.insert_parsed_sorted(parsed);
                    }
                    changed = true;
                }
            }
        }
        for rel in missing_rels {
            changed |= idx.remove_rel(&rel);
        }
        changed
    }
}

/// 인덱스가 최신이 아니면 별도 메모리에서 구축해 교체한다(구축 중 UI·잠금 차단 방지, 취소 가능).
fn ensure_index_built(
    app: &AppHandle,
    index: &Arc<RwLock<SearchIndex>>,
    root: &Path,
    root_gen: u64,
    show_hidden: bool,
    is_cancelled: &(impl Fn() -> bool + Sync),
) -> bool {
    let search = app.state::<SearchState>();
    let _gate = search.build_gate.lock().unwrap();
    let current = || {
        let state = app.state::<AppState>();
        let inner = state.0.lock().unwrap();
        inner.is_current_root(root, root_gen) && inner.show_hidden == show_hidden
    };
    if is_cancelled() || !current() { return false; }
    {
        let mut building = search.building.lock().unwrap();
        if index.read().unwrap().is_valid_for(root, root_gen, show_hidden) { return true; }
        *building = Some(BuildingIndex {
            root: root.to_owned(), generation: root_gen, show_hidden, paths: HashMap::new(),
        });
    }
    let mut fresh = SearchIndex::default();
    let built = fresh.build_cancellable(root, root_gen, show_hidden, is_cancelled);
    let mut building = search.building.lock().unwrap();
    let Some(job) = building.take() else { return false };
    if !built || is_cancelled() || !current() { return false; }
    fresh.apply_paths(root, show_hidden, job.paths);
    let mut live = index.write().unwrap();
    fresh.index_generation = live.index_generation.wrapping_add(1);
    *live = fresh;
    true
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
            let _ = app.emit_to(
                "main",
                "search://done",
                SearchDone { req_id, total: 0, truncated: false, index_limited: false, cancelled: false },
            );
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
            let _ = app2.emit_to(
                "main",
                "search://done",
                SearchDone { req_id, total: 0, truncated: false, index_limited: false, cancelled: true },
            );
            return;
        }
        if !ensure_index_built(&app2, &index, &root, root_gen, show_hidden, &is_cancelled) {
            let _ = app2.emit_to(
                "main",
                "search://done",
                SearchDone { req_id, total: 0, truncated: false, index_limited: false, cancelled: true },
            );
            return;
        }

        let (hits, truncated, cancelled, index_limited) = {
            let guard = index.read().unwrap();
            let (hits, truncated, cancelled) = guard.search(&query, MAX_TOTAL_HITS, is_cancelled);
            (hits, truncated, cancelled, guard.budget.limited)
        };

        let mut sent = 0usize;
        for chunk in hits.chunks(BATCH_SIZE) {
            if is_cancelled() {
                let _ = app2.emit_to(
                    "main",
                    "search://done",
                    SearchDone { req_id, total: sent, truncated: false, index_limited, cancelled: true },
                );
                return;
            }
            sent += chunk.len();
            let _ = app2.emit_to("main", "search://result", SearchBatch { req_id, hits: chunk.to_vec() });
        }
        let _ = app2.emit_to(
            "main",
            "search://done",
            SearchDone { req_id, total: sent, truncated, index_limited, cancelled: cancelled || is_cancelled() },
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

/// 현재 문서를 가리키는 백링크 목록을 반환한다 (SPEC §2.5, §10 P5 ②).
#[tauri::command]
pub async fn get_backlinks(
    rel: String,
    app: AppHandle,
    state: State<'_, AppState>,
    search_state: State<'_, SearchState>,
) -> Result<BacklinksResult, CmdError> {
    let (root, root_gen, show_hidden) = {
        let inner = state.0.lock().unwrap();
        let Some(r) = inner.root.clone() else {
            return Ok(BacklinksResult { rel, items: Vec::new(), indexed_docs: 0, index_limited: false });
        };
        (r, inner.root_gen, inner.show_hidden)
    };
    let index = search_state.index.clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let never_cancel = || false;
        if !ensure_index_built(&app2, &index, &root, root_gen, show_hidden, &never_cancel) {
            return BacklinksResult { rel, items: Vec::new(), indexed_docs: 0, index_limited: false };
        }
        let guard = index.read().unwrap();
        BacklinksResult {
            items: guard.backlinks_for(&rel),
            indexed_docs: guard.doc_count(),
            index_limited: guard.budget.limited,
            rel,
        }
    })
    .await
    .map_err(|e| CmdError::new("IoError", e.to_string()))
}

/// 워크스페이스 전체의 깨진 링크(없는 파일·없는 앵커·루트 밖 링크)를 검사한다 (SPEC §2.5, §10 P5 ②).
#[tauri::command]
pub async fn check_broken_links(
    req_id: u64,
    app: AppHandle,
    state: State<'_, AppState>,
    search_state: State<'_, SearchState>,
) -> Result<BrokenLinksResult, CmdError> {
    let (root, root_gen, show_hidden) = {
        let inner = state.0.lock().unwrap();
        let Some(r) = inner.root.clone() else {
            return Ok(BrokenLinksResult { req_id, cancelled: false, total_docs: 0, items: Vec::new(), index_limited: false });
        };
        (r, inner.root_gen, inner.show_hidden)
    };

    search_state.active_link_req.store(req_id, Ordering::SeqCst);
    let active = search_state.active_link_req.clone();
    let index = search_state.index.clone();
    let app2 = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let is_cancelled = || active.load(Ordering::SeqCst) != req_id;
        if is_cancelled() {
            return BrokenLinksResult { req_id, cancelled: true, total_docs: 0, items: Vec::new(), index_limited: false };
        }
        if !ensure_index_built(&app2, &index, &root, root_gen, show_hidden, &is_cancelled) {
            return BrokenLinksResult { req_id, cancelled: true, total_docs: 0, items: Vec::new(), index_limited: false };
        }
        let guard = index.read().unwrap();
        let total_docs = guard.doc_count();
        let (items, cancelled) = guard.check_broken_links(&is_cancelled);
        BrokenLinksResult {
            req_id,
            cancelled: cancelled || is_cancelled(),
            total_docs,
            items,
            index_limited: guard.budget.limited,
        }
    })
    .await
    .map_err(|e| CmdError::new("IoError", e.to_string()))
}

/// 진행 중인 깨진 링크 검사를 취소한다 (SPEC §2.5).
#[tauri::command]
pub fn cancel_link_check(req_id: u64, search_state: State<'_, SearchState>) {
    let _ = search_state
        .active_link_req
        .compare_exchange(req_id, 0, Ordering::SeqCst, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::AtomicBool;
    use std::time::Instant;

    struct TempWs(PathBuf);
    impl TempWs {
        fn new() -> Self {
            let d = std::env::temp_dir().join(format!("mdv-search-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&d).unwrap();
            Self(d.canonicalize().unwrap())
        }
    }
    impl Drop for TempWs {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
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
    fn ascii_query_matches_unicode_case_and_preserves_short_snippet() {
        let mut index = SearchIndex::default();
        let prefix = "한".repeat(45);
        let line = format!("{prefix} Kelvin");
        index.index_text("note.md", &line);

        let (hits, _, _) = index.search("KELVIN", 10, || false);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].col, 46);
        assert_eq!(hits[0].preview, line);
    }

    #[test]
    fn directory_events_reuse_unchanged_docs_and_refresh_links() {
        let ws = TempWs::new();
        let dir = ws.0.join("docs");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("keep.md"), "유지").unwrap();
        fs::write(dir.join("edit.md"), "[이전](a.md)").unwrap();
        fs::write(dir.join("gone.md"), "[삭제](a.md)").unwrap();
        let state = SearchState::default();
        let mut index = state.index.write().unwrap();
        index.build(&ws.0, 1, false);
        let keep = index.rel_to_id["docs/keep.md"];
        let used = index.budget.used;
        // 초기 구축 중 쌓인 폴더 이벤트를 반영해도 기존 문서 ID와 예산을 유지한다.
        assert!(!index.upsert_path(&ws.0, 1, false, &dir));
        assert_eq!(index.rel_to_id["docs/keep.md"], keep);
        assert_eq!(index.budget.used, used);
        assert_eq!(index.backlinks_for("docs/a.md").len(), 2);
        drop(index);

        fs::write(dir.join("edit.md"), "[변경](b.md)").unwrap();
        fs::remove_file(dir.join("gone.md")).unwrap();
        fs::write(dir.join("new.md"), "추가").unwrap();
        assert!(state.on_fs_paths(&ws.0, 1, false, std::slice::from_ref(&dir)));
        let index = state.index.read().unwrap();
        assert_eq!(index.rel_to_id["docs/keep.md"], keep);
        assert!(!index.rel_to_id.contains_key("docs/gone.md"));
        assert!(index.backlinks_for("docs/a.md").is_empty());
        assert_eq!(index.backlinks_for("docs/b.md").len(), 1);
        assert!(index.search("이전", 10, || false).0.is_empty());
        assert_eq!(index.search("변경", 10, || false).0.len(), 1);
        assert_eq!(index.search("추가", 10, || false).0.len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn incremental_index_discards_link_aliases() {
        let ws = TempWs::new();
        let other = TempWs::new();
        let source = other.0.join("source.md");
        fs::write(&source, "외부 문서").unwrap();
        let file = ws.0.join("entry.md");
        fs::write(&file, "초기 문서").unwrap();

        let state = SearchState::default();
        state.index.write().unwrap().build(&ws.0, 1, false);
        fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink(&source, &file).unwrap();
        assert!(state.on_fs_paths(&ws.0, 1, false, std::slice::from_ref(&file)));
        assert_eq!(state.index.read().unwrap().doc_count(), 0);

        let directory = ws.0.join("incoming");
        std::os::unix::fs::symlink(&other.0, &directory).unwrap();
        assert!(!state.on_fs_paths(&ws.0, 1, false, &[directory]));
        assert_eq!(state.index.read().unwrap().doc_count(), 0);
    }

    #[test]
    fn index_budget_omits_documents_and_reclaims_removed_cost() {
        let mut idx = SearchIndex::default();
        let mut first = parse_doc_entry("first.md", "첫째 문서".to_string());
        first.index_bytes = MAX_INDEX_BYTES;
        idx.insert_parsed_sorted(first);
        idx.index_text("second.md", "둘째 문서");

        assert_eq!(idx.doc_count(), 1);
        assert_eq!(idx.budget.used, MAX_INDEX_BYTES);
        assert!(idx.budget.limited);
        assert!(idx.remove_rel("first.md"));
        assert_eq!(idx.budget.used, 0);

        idx.index_text("second.md", "둘째 문서");
        assert_eq!(idx.doc_count(), 1);
        assert!(idx.budget.used > 0);
        assert!(idx.budget.limited);
        idx.clear();
        assert_eq!(idx.budget.used, 0);
        assert!(!idx.budget.limited);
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

        fs::write(&doc, "# 변경\n베타 토큰\n").unwrap();
        idx.upsert_path(&ws.0, 1, false, &doc);
        assert_eq!(idx.search("알파", 10, || false).0.len(), 0, "삭제된 이전 토큰은 검색되지 않아야 함");
        assert_eq!(idx.search("베타", 10, || false).0.len(), 1);

        fs::remove_file(&doc).unwrap();
        idx.upsert_path(&ws.0, 1, false, &doc);
        assert_eq!(idx.search("베타", 10, || false).0.len(), 0);

        idx.clear();
        assert_eq!(idx.doc_count(), 0);
        assert!(!idx.is_valid_for(&ws.0, 2, false));
    }

    #[test]
    fn rename_over_indexed_file_removes_old_path_and_backlink() {
        let ws = TempWs::new();
        let old = ws.0.join("old.md");
        let target = ws.0.join("target.md");
        fs::write(&old, "옮겨진 본문\n\n[참조](note.md)\n").unwrap();
        fs::write(&target, "덮어쓰기 전 본문").unwrap();
        fs::write(ws.0.join("note.md"), "# 노트").unwrap();
        let state = SearchState::default();
        state.index.write().unwrap().build(&ws.0, 1, false);

        fs::remove_file(&target).unwrap();
        fs::rename(&old, &target).unwrap();
        assert!(state.on_fs_paths(&ws.0, 1, false, &[target]));
        let index = state.index.read().unwrap();
        let (hits, _, _) = index.search("옮겨진", 10, || false);
        assert_eq!(hits.iter().map(|hit| hit.rel.as_str()).collect::<Vec<_>>(), ["target.md"]);
        let backlinks = index.backlinks_for("note.md");
        assert_eq!(backlinks.iter().map(|link| link.source_rel.as_str()).collect::<Vec<_>>(), ["target.md"]);
    }

    #[test]
    fn cancellation_stops_search_and_build_immediately() {
        let mut idx = SearchIndex::default();
        idx.index_text("a.md", "hello world\n");
        let (hits, _, cancelled) = idx.search("hello", 10, || true);
        assert!(cancelled);
        assert!(hits.is_empty());

        let ws = TempWs::new();
        for i in 0..20 {
            fs::write(ws.0.join(format!("d{i}.md")), format!("# Doc {i}\nbody\n")).unwrap();
        }
        let flag = AtomicBool::new(true);
        let ok = idx.build_cancellable(&ws.0, 1, false, || flag.load(Ordering::Relaxed));
        assert!(!ok, "취소 플래그가 켜져 있으면 구축이 중단되어야 함");
    }

    #[test]
    fn heading_anchor_extraction_matches_comrak_render() {
        let md = concat!(
            "---\n",
            "title: ignore me\n",
            "---\n\n",
            "# 아키텍처 설계\n\n",
            "## **중요** `API` 설계\n\n",
            "## 아키텍처 설계\n\n",
            "```markdown\n",
            "# 코드 블록 안 제목은 무시\n",
            "```\n\n",
            "### Hello, World! [링크](other.md)\n",
        );
        let rendered = crate::render::render(md).html;
        let (headings, _, _) = parse_headings_and_links("a.md", md);
        for expected in [
            "h-아키텍처-설계",
            "h-중요-api-설계",
            "h-아키텍처-설계-1",
            "h-hello-world-링크",
        ] {
            assert!(rendered.contains(&format!("id=\"{expected}\"")), "comrak 출력 확인: {expected} in {rendered}");
            assert!(headings.contains(expected), "추출 헤딩에 {expected} 없음: {headings:?}");
        }
        assert!(!headings.contains("h-코드-블록-안-제목은-무시"));
    }

    #[test]
    fn detects_broken_files_anchors_outside_root_and_updates_backlinks_on_rename() {
        let outer = TempWs::new();
        let ws_dir = outer.0.join("ws");
        fs::create_dir_all(ws_dir.join("docs")).unwrap();
        fs::write(outer.0.join("secret.md"), "# Secret\n").unwrap();

        let a = ws_dir.join("docs/a.md");
        let b = ws_dir.join("docs/b.md");
        let c = ws_dir.join("c.md");

        fs::write(
            &a,
            concat!(
                "# 문서 A\n\n",
                "[정상](b.md#h-목표-섹션)\n",
                "[루트기준](/c.md#h-개요)\n",
                "[없는파일](nope.md)\n",
                "[없는앵커](b.md#h-존재안함)\n",
                "[내부없는앵커](#h-없는제목)\n",
                "[루트밖](../../secret.md)\n",
                "[루트밖슬래시](/../secret.md)\n",
                "[외부](https://example.com)\n",
                "`[코드안](nope2.md)`\n",
                "![이미지무시](missing.png)\n",
            ),
        )
        .unwrap();
        fs::write(&b, "# 문서 B\n\n## 목표 섹션\n\n[C로](/c.md#h-개요)\n").unwrap();
        fs::write(&c, "# 문서 C\n\n## 개요\n").unwrap();

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outer.0.join("secret.md"), ws_dir.join("docs/escape.md")).unwrap();
            let mut txt = fs::read_to_string(&a).unwrap();
            txt.push_str("[심볼릭탈출](escape.md)\n");
            fs::write(&a, txt).unwrap();
        }

        let mut idx = SearchIndex::default();
        idx.build(&ws_dir, 1, false);

        // 1) 백링크 검증
        let bl_b = idx.backlinks_for("docs/b.md");
        assert_eq!(bl_b.len(), 2, "docs/a.md에서 docs/b.md를 2줄(정상+없는앵커) 참조: {bl_b:?}");
        assert!(bl_b.iter().all(|x| x.source_rel == "docs/a.md"));
        let bl_c = idx.backlinks_for("c.md");
        let c_sources: Vec<&str> = bl_c.iter().map(|x| x.source_rel.as_str()).collect();
        assert_eq!(c_sources, vec!["docs/a.md", "docs/b.md"]);

        // 2) 깨진 링크 검증
        let (broken, cancelled) = idx.check_broken_links(|| false);
        assert!(!cancelled);
        assert!(broken.iter().any(|x| x.source_rel == "docs/a.md" && x.line == 5 && x.reason == BrokenReason::MissingFile));
        assert!(broken.iter().any(|x| x.source_rel == "docs/a.md" && x.line == 6 && x.reason == BrokenReason::MissingAnchor));
        assert!(broken.iter().any(|x| x.source_rel == "docs/a.md" && x.line == 7 && x.reason == BrokenReason::MissingAnchor));
        assert!(broken.iter().any(|x| x.source_rel == "docs/a.md" && x.line == 8 && x.reason == BrokenReason::OutsideRoot));
        assert!(broken.iter().any(|x| x.source_rel == "docs/a.md" && x.line == 9 && x.reason == BrokenReason::OutsideRoot));
        #[cfg(unix)]
        assert!(broken.iter().any(|x| x.source_rel == "docs/a.md" && x.line == 13 && x.reason == BrokenReason::OutsideRoot));
        assert!(!broken.iter().any(|x| x.raw_href.contains("example.com")));
        assert!(!broken.iter().any(|x| x.raw_href.contains("nope2.md")));
        assert!(!broken.iter().any(|x| x.raw_href.contains("missing.png")));

        // 3) 이름 변경(b.md → b-renamed.md) 증분 갱신 기대 목록 검증 (SPEC §10 P5 ②)
        // macOS FSEvents처럼 새 경로 이벤트만 도착해도 같은 폴더의 사라진 이전 경로가 정리되어야 함
        let b_renamed = ws_dir.join("docs/b-renamed.md");
        fs::rename(&b, &b_renamed).unwrap();
        idx.upsert_path(&ws_dir, 1, false, &b_renamed);

        // c.md의 백링크 출처가 docs/b.md → docs/b-renamed.md로 갱신되어야 함
        let bl_c_after = idx.backlinks_for("c.md");
        let c_sources_after: Vec<&str> = bl_c_after.iter().map(|x| x.source_rel.as_str()).collect();
        assert_eq!(c_sources_after, vec!["docs/a.md", "docs/b-renamed.md"]);
        // docs/a.md의 3번째 줄(b.md)이 이제 MissingFile로 바뀌어야 함
        let (broken_after, _) = idx.check_broken_links(|| false);
        assert!(broken_after.iter().any(|x| x.source_rel == "docs/a.md" && x.line == 3 && x.reason == BrokenReason::MissingFile));

        // docs/a.md가 새 이름을 가리키도록 수정되면 b-renamed.md 백링크에 등장하고 깨진 링크 해소
        fs::write(&a, "# 문서 A\n\n[갱신됨](b-renamed.md#h-목표-섹션)\n").unwrap();
        idx.upsert_path(&ws_dir, 1, false, &a);
        let bl_renamed = idx.backlinks_for("docs/b-renamed.md");
        assert_eq!(bl_renamed.len(), 1);
        assert_eq!(bl_renamed[0].source_rel, "docs/a.md");
        assert_eq!(bl_renamed[0].line, 3);
        let (broken_clean, _) = idx.check_broken_links(|| false);
        assert!(broken_clean.is_empty(), "갱신 후 깨진 링크 0건이어야 함: {broken_clean:?}");
    }

    #[test]
    fn changes_during_build_replay_latest_disk_and_reconcile_renames() {
        let ws = TempWs::new();
        let old = ws.0.join("old.md");
        let new = ws.0.join("new.md");
        fs::write(&old, "before").unwrap();
        let state = SearchState::default();
        *state.building.lock().unwrap() = Some(BuildingIndex {
            root: ws.0.clone(), generation: 1, show_hidden: false, paths: HashMap::new(),
        });
        let mut fresh = SearchIndex::default();
        fresh.build(&ws.0, 1, false);
        fs::rename(old, &new).unwrap();
        state.on_fs_paths(&ws.0, 1, false, std::slice::from_ref(&new));
        fs::write(&new, "after").unwrap();
        state.on_saved_path(&ws.0, 1, false, &new);
        let job = state.building.lock().unwrap().take().unwrap();
        assert_eq!(job.paths.len(), 1);
        fresh.apply_paths(&ws.0, false, job.paths);
        assert_eq!(fresh.doc_count(), 1);
        assert!(fresh.search("before", 5, || false).0.is_empty());
        assert_eq!(fresh.search("after", 5, || false).0.len(), 1);
    }

    #[test]
    fn incremental_update_is_fast_under_1s() {
        let ws = TempWs::new();
        let body = format!("# 제목\n\n{}\n\n[링크](d1.md#h-제목)\n", "알파 베타 감마 architecture design 12345\n".repeat(400));
        for i in 0..40 {
            fs::write(ws.0.join(format!("d{i}.md")), &body).unwrap();
        }
        let mut idx = SearchIndex::default();
        idx.build(&ws.0, 1, false);
        assert_eq!(idx.doc_count(), 40);

        let target = ws.0.join("d0.md");
        fs::write(&target, format!("# 변경된 제목\n\n유니크키워드_P5\n{body}")).unwrap();
        let t0 = Instant::now();
        idx.upsert_path(&ws.0, 1, false, &target);
        let elapsed = t0.elapsed();
        assert!(elapsed.as_millis() < 1000, "증분 갱신 시간 초과: {elapsed:?}");
        assert_eq!(idx.search("유니크키워드_P5", 10, || false).0.len(), 1);
    }
}
