//! Frontmatter YAML → 표시용 구조 (SPEC §4.2).
//!
//! 한도: 크기 64KB, 중첩 깊이 16, 항목 500. 앵커·별칭(`&`, `*`)은 거부한다.
//! (yaml-rust2는 별칭을 복사로 펼치므로 "billion laughs"류 폭증을 파싱 전에 막는다.)
//! 실패하면 원문을 그대로 보여 주고 본문 렌더링은 계속한다.

use serde::Serialize;
use serde_json::Value;
use yaml_rust2::{Yaml, YamlLoader};

const MAX_BYTES: usize = 64 * 1024;
const MAX_DEPTH: usize = 16;
const MAX_ITEMS: usize = 500;

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FrontMatter {
    pub raw: String,
    /// 최상위 키 순서를 보존한 (키, 값) 목록. 파싱 실패 시 None
    pub entries: Option<Vec<(String, Value)>>,
    pub error: Option<String>,
}

pub fn parse(raw: String) -> FrontMatter {
    match try_parse(&raw) {
        Ok(entries) => FrontMatter { raw, entries: Some(entries), error: None },
        Err(e) => FrontMatter { raw, entries: None, error: Some(e) },
    }
}

fn try_parse(raw: &str) -> Result<Vec<(String, Value)>, String> {
    if raw.len() > MAX_BYTES {
        return Err("frontmatter가 64KB를 넘습니다".into());
    }
    if has_anchor_or_alias(raw) {
        return Err("YAML 앵커·별칭(&, *)은 지원하지 않습니다".into());
    }
    let docs = YamlLoader::load_from_str(raw).map_err(|e| format!("YAML 오류: {e}"))?;
    let Some(doc) = docs.into_iter().next() else {
        return Ok(Vec::new());
    };
    let Yaml::Hash(map) = doc else {
        return Err("frontmatter 최상위는 키: 값 형식이어야 합니다".into());
    };
    let mut items = 0usize;
    let mut out = Vec::with_capacity(map.len());
    for (k, v) in map {
        out.push((key_string(&k), to_json(v, 1, &mut items)?));
    }
    Ok(out)
}

/// 값 위치에서 `&이름` 또는 `*이름`으로 시작하는 토큰이 있는지 (따옴표 밖, 보수적 판정)
fn has_anchor_or_alias(raw: &str) -> bool {
    raw.lines().any(|line| {
        let t = line.trim_start();
        if t.starts_with('#') {
            return false;
        }
        let candidates = [t.strip_prefix("- "), t.split_once(": ").map(|(_, v)| v), Some(t)];
        candidates.into_iter().flatten().any(|v| {
            let v = v.trim_start();
            let mut c = v.chars();
            matches!(c.next(), Some('&' | '*')) && c.next().is_some_and(|n| n.is_alphanumeric() || n == '_')
        })
    })
}

fn key_string(k: &Yaml) -> String {
    match k {
        Yaml::String(s) => s.clone(),
        Yaml::Integer(i) => i.to_string(),
        Yaml::Real(r) => r.clone(),
        Yaml::Boolean(b) => b.to_string(),
        Yaml::Null => "null".into(),
        other => format!("{other:?}"),
    }
}

fn to_json(y: Yaml, depth: usize, items: &mut usize) -> Result<Value, String> {
    *items += 1;
    if *items > MAX_ITEMS {
        return Err("frontmatter 항목이 500개를 넘습니다".into());
    }
    if depth > MAX_DEPTH {
        return Err("frontmatter 중첩이 16단계를 넘습니다".into());
    }
    Ok(match y {
        Yaml::String(s) => Value::String(s),
        // 숫자·날짜 등은 원문 표기를 그대로 보여 준다
        Yaml::Real(r) => Value::String(r),
        Yaml::Integer(i) => Value::from(i),
        Yaml::Boolean(b) => Value::Bool(b),
        Yaml::Null => Value::Null,
        Yaml::Array(a) => Value::Array(a.into_iter().map(|v| to_json(v, depth + 1, items)).collect::<Result<_, _>>()?),
        Yaml::Hash(h) => {
            let mut m = serde_json::Map::new();
            for (k, v) in h {
                m.insert(key_string(&k), to_json(v, depth + 1, items)?);
            }
            Value::Object(m)
        }
        Yaml::Alias(_) => return Err("YAML 별칭은 지원하지 않습니다".into()),
        Yaml::BadValue => Value::Null,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_key_order_and_types() {
        let fm = parse("title: 설계서\nstatus: draft\ntags: [api, db]\ndate: 2026-12-02\nversion: 1.10\n".into());
        let e = fm.entries.unwrap();
        let keys: Vec<_> = e.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(keys, ["title", "status", "tags", "date", "version"]);
        assert_eq!(e[2].1, serde_json::json!(["api", "db"]));
        assert_eq!(e[3].1, Value::String("2026-12-02".into()));
        assert_eq!(e[4].1, Value::String("1.10".into()), "실수는 원문 표기 유지");
    }

    #[test]
    fn rejects_aliases_and_limits() {
        assert!(parse("a: &x [1,2]\nb: *x\n".into()).error.is_some());
        let deep = (0..20).fold(String::from("v"), |acc, _| format!("[{acc}]"));
        assert!(parse(format!("k: {deep}\n")).error.is_some());
        let many: String = (0..600).map(|i| format!("k{i}: v\n")).collect();
        assert!(parse(many).error.is_some());
        assert!(parse("- just\n- a list\n".into()).error.is_some());
        assert!(parse("bad: [unclosed\n".into()).error.is_some());
    }

    #[test]
    fn email_and_glob_values_are_not_aliases() {
        let fm = parse("owner: a@b.com\nglob: \"*.md\"\nnote: 5 * 3\n".into());
        assert!(fm.error.is_none(), "{:?}", fm.error);
    }
}
