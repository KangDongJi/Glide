//! Frontmatter YAML → 표시용 구조 (SPEC §4.2).
//!
//! 한도: 크기 64KB, 중첩 깊이 16, 항목 500. 앵커·별칭(`&`, `*`)은 거부한다.
//! (yaml-rust2는 별칭을 복사로 펼치므로 "billion laughs"류 폭증을 파싱 전에 막는다.)
//! 실패하면 원문을 그대로 보여 주고 본문 렌더링은 계속한다.

use serde::Serialize;
use serde_json::Value;
use yaml_rust2::parser::{Event, EventReceiver, Parser};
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
    // 문자열 휴리스틱이 아니라 파서 이벤트로 검사한다: flow 표기(`[&x a, *x]`), 태그 뒤 앵커 등
    // 어떤 표기든 앵커·별칭이 나오면 YamlLoader가 별칭을 복사로 펼치기 전에 거부한다.
    guard(raw)?;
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

/// 파서 이벤트를 훑어 앵커·별칭을 거부하고, 중첩 깊이·노드 수 한도를 스트리밍 단계에서 적용한다.
fn guard(raw: &str) -> Result<(), String> {
    #[derive(Default)]
    struct Guard {
        anchors: bool,
        depth: usize,
        max_depth: usize,
        nodes: usize,
    }
    impl EventReceiver for Guard {
        fn on_event(&mut self, ev: Event) {
            match ev {
                Event::Alias(_) => self.anchors = true,
                Event::Scalar(_, _, aid, _) => {
                    self.anchors |= aid != 0;
                    self.nodes += 1;
                }
                Event::SequenceStart(aid, _) | Event::MappingStart(aid, _) => {
                    self.anchors |= aid != 0;
                    self.nodes += 1;
                    self.depth += 1;
                    self.max_depth = self.max_depth.max(self.depth);
                }
                Event::SequenceEnd | Event::MappingEnd => self.depth = self.depth.saturating_sub(1),
                _ => {}
            }
        }
    }
    let mut g = Guard::default();
    Parser::new_from_str(raw).load(&mut g, false).map_err(|e| format!("YAML 오류: {e}"))?;
    if g.anchors {
        return Err("YAML 앵커·별칭(&, *)은 지원하지 않습니다".into());
    }
    // 매핑의 키·값이 각각 노드로 세어지므로 항목 한도의 2배 + 여유
    if g.nodes > MAX_ITEMS * 2 + 2 {
        return Err("frontmatter 항목이 500개를 넘습니다".into());
    }
    if g.max_depth > MAX_DEPTH + 1 {
        return Err("frontmatter 중첩이 16단계를 넘습니다".into());
    }
    Ok(())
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
        // 휴리스틱으로는 놓치던 표기들 (Antigravity 검토에서 재현)
        assert!(parse("a: [&x \"boom\", *x, *x]\nb: [*x, *x, *x]\n".into()).error.is_some(), "flow 시퀀스 안 앵커");
        assert!(parse("a: !!seq &x [1]\nb: *x\n".into()).error.is_some(), "태그 뒤 앵커");
        assert!(parse("a:\t&x 1\nb: *x\n".into()).error.is_some(), "탭 뒤 앵커");
        assert!(parse("a: {k: &x v}\nb: *x\n".into()).error.is_some(), "flow 매핑 안 앵커");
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
