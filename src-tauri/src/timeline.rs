//! 문서별 외부 변경과 앱 저장의 메모리 기록 (SPEC §14.1).
use crate::{commands::CmdError, edit, save, state::AppState};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const MAX_ENTRIES: usize = 50;
const MAX_BYTES: usize = 20 * 1024 * 1024;
const MAX_DOCUMENT_BYTES: usize = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES: usize = 100 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Open,
    External,
    #[serde(rename = "self")]
    Saved,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    seq: u64,
    at: i64,
    source: Source,
    disk_hash: String,
    added: usize,
    removed: usize,
}

struct Snapshot {
    entry: Entry,
    text: Arc<str>,
}

#[derive(Default)]
pub struct Timeline {
    entries: Vec<Snapshot>,
    next_seq: u64,
    last_external: Option<Instant>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEvent {
    doc_id: u64,
    entry: Entry,
    replaced: bool,
}

impl Timeline {
    pub fn opened(doc_id: u64, hash: &str, text: impl Into<Arc<str>>, bytes: usize) -> Self {
        let mut timeline = Self::default();
        timeline.record(doc_id, Source::Open, hash, text, bytes, Instant::now(), false);
        timeline
    }

    pub fn record(
        &mut self, doc_id: u64, source: Source, hash: &str, text: impl Into<Arc<str>>, bytes: usize,
        now: Instant, writing: bool,
    ) -> Option<TimelineEvent> {
        self.record_with_precomputed(doc_id, source, hash, text, bytes, now, writing, None)
    }

    /// `precomputed`가 직전 스냅샷(`Arc::ptr_eq`)과 일치하면 중복 diff 없이 추가·삭제 줄 수를 재사용한다.
    pub fn record_with_precomputed(
        &mut self, doc_id: u64, source: Source, hash: &str, text: impl Into<Arc<str>>, bytes: usize,
        now: Instant, writing: bool, precomputed: Option<(&Arc<str>, usize, usize)>,
    ) -> Option<TimelineEvent> {
        if bytes > MAX_DOCUMENT_BYTES {
            self.entries.clear();
            self.last_external = None;
            return None;
        }
        let last = self.entries.last();
        if last.is_some_and(|last| last.entry.disk_hash == hash) {
            return None;
        }
        let text: Arc<str> = text.into();
        let replaced = source == Source::External
            && last.is_some_and(|last| last.entry.source == Source::External)
            && (writing || self.last_external.is_some_and(|last| now.saturating_duration_since(last) <= Duration::from_secs(5)));
        let seq = if replaced {
            self.entries.pop().expect("교체 대상이 있음").entry.seq
        } else {
            self.next_seq += 1;
            self.next_seq
        };
        let (added, removed) = self.entries.last().map_or((0, 0), |previous| {
            if let Some((base, a, r)) = precomputed {
                if Arc::ptr_eq(&previous.text, base) {
                    return (a, r);
                }
            }
            edit::line_changes(&previous.text, &text)
        });
        self.last_external = (source == Source::External).then_some(now);
        let entry = Entry {
            seq, at: chrono::Utc::now().timestamp_millis(),
            source, disk_hash: hash.to_owned(), added, removed,
        };
        self.entries.push(Snapshot { entry: entry.clone(), text });
        let mut total = self.entries.iter().map(|item| item.text.len()).sum::<usize>();
        while self.entries.len() > 1 && (self.entries.len() > MAX_ENTRIES || total > MAX_BYTES) {
            let oldest = usize::from(self.entries.len() > 2 && self.entries[0].entry.source == Source::Open);
            total -= self.entries.remove(oldest).text.len();
        }
        Some(TimelineEvent { doc_id, entry, replaced })
    }

    fn text(&self, seq: u64) -> save::Result<Arc<str>> {
        self.entries.iter().find(|snapshot| snapshot.entry.seq == seq)
            .map(|snapshot| snapshot.text.clone())
            .ok_or_else(|| CmdError::new("NotFound", "변경 기록이 갱신되었습니다. 다시 선택하세요"))
    }
}

/// 모든 탭의 기록 상한을 적용한다. AppState 락을 잡은 채 개별 타임라인 락을 기다리지 않으며,
/// 가능하면 각 탭의 최신 항목과 활성 탭의 최신 항목을 우선 유지한다.
pub fn trim_all(state: &AppState) {
    let timelines: Vec<(bool, Arc<Mutex<Timeline>>)> = {
        let inner = state.0.lock().unwrap();
        let active = inner.active_doc;
        inner.docs.iter().map(|(&id, doc)| (active == Some(id), doc.timeline.clone())).collect()
    };
    trim_timelines(&timelines, MAX_TOTAL_BYTES);
}

fn trim_timelines(timelines: &[(bool, Arc<Mutex<Timeline>>)], limit: usize) {
    let mut entries = Vec::new();
    let mut total = 0;
    for (index, (is_active, timeline)) in timelines.iter().enumerate() {
        let timeline = timeline.lock().unwrap();
        let count = timeline.entries.len();
        for (position, snapshot) in timeline.entries.iter().enumerate() {
            total += snapshot.text.len();
            let is_latest = position + 1 == count;
            entries.push((is_latest, *is_active && is_latest, snapshot.entry.at, index, snapshot.entry.seq));
        }
    }
    if total <= limit { return; }
    entries.sort_unstable();
    for (_, _, _, index, seq) in entries {
        let mut timeline = timelines[index].1.lock().unwrap();
        if let Some(position) = timeline.entries.iter().position(|item| item.entry.seq == seq) {
            total = total.saturating_sub(timeline.entries.remove(position).text.len());
            if total <= limit { break; }
        }
    }
}

pub fn emit(app: &AppHandle, event: Option<TimelineEvent>) {
    trim_all(&app.state::<AppState>());
    if let Some(event) = event {
        let _ = app.emit_to("main", "doc://timeline", event);
    }
}

fn get(state: &AppState, doc_id: u64) -> save::Result<Arc<Mutex<Timeline>>> {
    let inner = state.0.lock().unwrap();
    inner.docs.get(&doc_id).map(|doc| doc.timeline.clone()).ok_or_else(edit::closed)
}

#[tauri::command]
pub fn timeline_list(doc_id: u64, state: State<'_, AppState>) -> save::Result<Vec<Entry>> {
    let timeline = get(&state, doc_id)?;
    let entries = timeline.lock().unwrap().entries.iter().map(|s| s.entry.clone()).collect();
    Ok(entries)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineDiff {
    doc_id: u64,
    diff: String,
}

#[tauri::command]
pub async fn timeline_diff(
    doc_id: u64, from_seq: u64, to_seq: u64, state: State<'_, AppState>,
) -> save::Result<TimelineDiff> {
    let timeline = get(&state, doc_id)?;
    edit::blocking(move || {
        let (from, to) = {
            let timeline = timeline.lock().unwrap();
            (timeline.text(from_seq)?, timeline.text(to_seq)?)
        };
        let diff = edit::unified_diff(&from, &to, "이전 기록", "선택한 기록");
        Ok(TimelineDiff { doc_id, diff })
    }).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineText {
    doc_id: u64,
    seq: u64,
    text: String,
}

#[tauri::command]
pub async fn timeline_text(doc_id: u64, seq: u64, state: State<'_, AppState>) -> save::Result<TimelineText> {
    let timeline = get(&state, doc_id)?;
    edit::blocking(move || {
        let text = timeline.lock().unwrap().text(seq)?;
        Ok(TimelineText { doc_id, seq, text: text.to_string() })
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacement_keeps_sequence_and_compares_to_previous_entry() {
        let now = Instant::now();
        let mut timeline = Timeline::opened(1, "open", "a\nb\n", 4);
        let first = timeline.record(1, Source::External, "first", "a\nc\n", 4, now, false).unwrap();
        let second = timeline.record(
            1, Source::External, "second", "a\nb\nc\n", 6, now + Duration::from_secs(5), false,
        ).unwrap();
        assert!(!first.replaced);
        assert!(second.replaced);
        assert_eq!(second.entry.seq, first.entry.seq);
        assert_eq!((second.entry.added, second.entry.removed), (1, 0));
        assert_eq!(&*timeline.text(second.entry.seq).unwrap(), "a\nb\nc\n");
        let self_saved = timeline.record(1, Source::Saved, "self", "x\n", 2, now + Duration::from_secs(6), false).unwrap();
        let after_save = timeline.record(1, Source::External, "next", "y\n", 2, now + Duration::from_secs(7), true).unwrap();
        assert!(!after_save.replaced);
        assert!(after_save.entry.seq > self_saved.entry.seq);
    }

    #[test]
    fn bounded_history_preserves_the_original_when_possible() {
        let now = Instant::now();
        let mut timeline = Timeline::opened(1, "open", "a\n", 2);
        for seq in 0..MAX_ENTRIES {
            let hash = format!("save-{seq}");
            timeline.record(1, Source::Saved, &hash, "two\n", 4, now, false);
        }
        assert_eq!(timeline.entries.len(), MAX_ENTRIES);
        assert_eq!(timeline.entries[0].entry.disk_hash, "open");
        assert_eq!(timeline.entries.last().unwrap().entry.disk_hash, format!("save-{}", MAX_ENTRIES - 1));
        timeline.record(1, Source::External, "large", "", MAX_DOCUMENT_BYTES + 1, now, false);
        assert!(timeline.entries.is_empty());
    }

    #[test]
    fn global_trim_preserves_active_tab_latest_entry() {
        let active = Arc::new(Mutex::new(Timeline::opened(1, "h1", "1234567890", 10)));
        let background = Arc::new(Mutex::new(Timeline::opened(2, "h2", "abcdefghij", 10)));
        // 활성 탭이 배경 탭보다 오래된 시각이어도 최신 항목은 배경 탭보다 우선 유지되어야 한다.
        active.lock().unwrap().entries[0].entry.at = 100;
        background.lock().unwrap().entries[0].entry.at = 200;
        trim_timelines(&[(true, active.clone()), (false, background.clone())], 12);
        assert_eq!(active.lock().unwrap().entries.len(), 1);
        assert!(background.lock().unwrap().entries.is_empty());
    }
}
