//! 리로드 시 줄 대응표 (SPEC §5.3, §5.5).
//!
//! 이전 원문 → 새 원문을 줄 단위로 비교해 "같은 줄" 구간 목록과 "추가·변경된" 새 줄 구간을 만든다.
//! UI는 화면 최상단 블록의 이전 시작 줄을 `map_line`과 같은 규칙으로 새 줄로 옮겨 스크롤을 복원한다.

use serde::Serialize;
use similar::{DiffOp, TextDiff};

#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChangedRange {
    /// 새 원문 시작 줄 (1부터 시작)
    pub start: usize,
    /// 줄 수
    pub len: usize,
    /// "add" (추가) 또는 "mod" (변경) — SPEC §5.5
    pub kind: &'static str,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LineMap {
    /// (이전 시작 줄, 새 시작 줄, 길이) — 1부터 시작
    pub equal: Vec<(usize, usize, usize)>,
    /// 새 원문에서 추가·변경된 구간 (시작 줄, 길이) — 1부터 시작
    pub changed: Vec<(usize, usize)>,
    /// 새 원문에서 추가("add")·변경("mod") 구분 구간 — SPEC §5.5
    pub changed_ranges: Vec<ChangedRange>,
    pub new_line_count: usize,
}

pub fn line_map(old: &str, new: &str) -> LineMap {
    line_map_with_counts(old, new).0
}

/// 이전·새 원문을 한 번만 diff해 줄 대응표(`LineMap`)와 타임라인용 `(추가 줄 수, 삭제 줄 수)`를 함께 계산한다.
pub fn line_map_with_counts(old: &str, new: &str) -> (LineMap, usize, usize) {
    let diff = TextDiff::configure().timeout(std::time::Duration::from_millis(200)).diff_lines(old, new);
    let mut equal = Vec::new();
    let mut changed = Vec::new();
    let mut changed_ranges = Vec::new();
    let (mut added, mut removed) = (0usize, 0usize);
    for op in diff.ops() {
        match *op {
            DiffOp::Equal { old_index, new_index, len } => equal.push((old_index + 1, new_index + 1, len)),
            DiffOp::Insert { new_index, new_len, .. } => {
                added += new_len;
                changed.push((new_index + 1, new_len));
                changed_ranges.push(ChangedRange { start: new_index + 1, len: new_len, kind: "add" });
            }
            DiffOp::Replace { old_len, new_index, new_len, .. } => {
                added += new_len;
                removed += old_len;
                changed.push((new_index + 1, new_len));
                changed_ranges.push(ChangedRange { start: new_index + 1, len: new_len, kind: "mod" });
            }
            DiffOp::Delete { old_len, .. } => {
                removed += old_len;
            }
        }
    }
    (LineMap { equal, changed, changed_ranges, new_line_count: new.lines().count() }, added, removed)
}

/// 이전 줄 → 새 줄. 그 줄이 삭제·변경됐으면 다음으로 살아남은 줄, 없으면 마지막으로 살아남은 줄의 다음.
/// (ui/viewer.js의 mapLine과 같은 규칙)
#[cfg_attr(not(test), allow(dead_code))]
pub fn map_line(m: &LineMap, old_line: usize) -> usize {
    for &(os, ns, len) in &m.equal {
        if old_line >= os && old_line < os + len {
            return ns + (old_line - os);
        }
        if os > old_line {
            return ns;
        }
    }
    m.equal.last().map(|&(_, ns, len)| ns + len).unwrap_or(1).min(m.new_line_count.max(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(n: usize) -> String {
        (1..=n).map(|i| format!("line {i}\n")).collect()
    }

    #[test]
    fn insert_before_shifts_anchor() {
        let old = doc(100);
        let inserted: String = (0..20).map(|i| format!("new {i}\n")).collect();
        let new = format!("{}{}{}", &doc(10), inserted, &old[doc(10).len()..]);
        let m = line_map(&old, &new);
        assert_eq!(map_line(&m, 50), 70, "앞에 20줄 삽입 → 50번째 줄은 70번째로");
        assert_eq!(map_line(&m, 5), 5, "삽입 지점 앞은 그대로");
        assert_eq!(m.changed, vec![(11, 20)]);
    }

    #[test]
    fn deleted_anchor_moves_to_next_survivor() {
        let old = doc(30);
        let new: String = old.lines().filter(|l| !matches!(*l, "line 10" | "line 11" | "line 12")).map(|l| format!("{l}\n")).collect();
        let m = line_map(&old, &new);
        assert_eq!(map_line(&m, 11), 10, "삭제된 11번째 줄 → 다음 생존 줄(이전 13 → 새 10)");
        assert_eq!(map_line(&m, 20), 17);
    }

    #[test]
    fn deleted_tail_goes_to_end() {
        let old = doc(10);
        let new = doc(5);
        let m = line_map(&old, &new);
        assert_eq!(map_line(&m, 8), 5);
    }

    #[test]
    fn changed_ranges_distinguish_add_and_mod() {
        let old = "a\nb\nc\n";
        let new = "a\nB-mod\nc\nd-added\n";
        let m = line_map(old, new);
        assert_eq!(
            m.changed_ranges,
            vec![
                ChangedRange { start: 2, len: 1, kind: "mod" },
                ChangedRange { start: 4, len: 1, kind: "add" },
            ]
        );
    }
}
