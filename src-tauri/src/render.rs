//! 렌더링 파이프라인 (SPEC §2.3, §4.1, §2.6.4).
//!
//! 원문 전체를 comrak에 넘겨 frontmatter를 AST에서 분리하므로 sourcepos 줄 번호가 파일 줄 번호와 일치한다.

use comrak::nodes::NodeValue;
use comrak::{format_html, parse_document, Arena, Options};
use std::borrow::Cow;
use std::collections::HashSet;

pub struct Rendered {
    pub html: String,
    pub frontmatter: Option<crate::frontmatter::FrontMatter>,
    /// 원문 줄 수 (스크롤 앵커·미니맵용)
    pub line_count: usize,
}

fn options() -> &'static Options<'static> {
    static OPTS: std::sync::OnceLock<Options<'static>> = std::sync::OnceLock::new();
    OPTS.get_or_init(|| {
        let mut o = Options::default();
        o.extension.table = true;
        o.extension.tasklist = true;
        o.extension.strikethrough = true;
        o.extension.autolink = true;
        o.extension.footnotes = true;
        o.extension.alerts = true;
        o.extension.math_dollars = true;
        o.extension.front_matter_delimiter = Some("---".into());
        o.extension.header_id_prefix = Some("h-".into());
        // 각주 등 comrak이 생성하는 #링크도 같은 접두사를 쓰도록
        o.extension.header_id_prefix_in_href = true;
        o.render.sourcepos = true;
        o.render.full_info_string = true;
        o.render.r#unsafe = false;
        o
    })
}

pub fn render(markdown: &str) -> Rendered {
    render_timed(markdown).0
}

/// 렌더링 단계별 소요 시간(ms). 외부 변경 지연 계측에 쓴다 (SPEC §10 P04 ③).
#[derive(Clone, Copy, Default)]
pub struct RenderTimes {
    pub parse_ms: f64,
    pub format_ms: f64,
    pub sanitize_ms: f64,
}

pub fn render_timed(markdown: &str) -> (Rendered, RenderTimes) {
    let t0 = std::time::Instant::now();
    let arena = Arena::new();
    let opts = options();
    let root = parse_document(&arena, markdown, opts);

    let mut frontmatter = None;
    for node in root.children() {
        if let NodeValue::FrontMatter(raw) = &node.data.borrow().value {
            frontmatter = Some(strip_delimiters(raw));
        }
    }

    let t1 = std::time::Instant::now();
    let mut html = String::with_capacity(markdown.len().saturating_mul(2).max(256));
    format_html(root, opts, &mut html).expect("HTML 출력은 String에 쓰므로 실패하지 않음");
    let t2 = std::time::Instant::now();
    let html = sanitize(&html);
    let t3 = std::time::Instant::now();
    let ms = |a: std::time::Instant, b: std::time::Instant| (b - a).as_secs_f64() * 1000.0;
    (
        Rendered {
            html,
            frontmatter: frontmatter.map(crate::frontmatter::parse),
            line_count: markdown.lines().count(),
        },
        RenderTimes { parse_ms: ms(t0, t1), format_ms: ms(t1, t2), sanitize_ms: ms(t2, t3) },
    )
}

/// 저장 요청의 위치에 실제로 렌더링되는 작업 항목이 있는지 확인한다 (SPEC §14.2).
pub(crate) fn is_task_item(markdown: &str, line: usize, col: usize, checked: bool) -> bool {
    let arena = Arena::new();
    let root = parse_document(&arena, markdown, options());
    for node in root.descendants() {
        let data = node.data.borrow();
        let start = data.sourcepos.start;
        if start.line == line && start.column == col
            && matches!(&data.value, NodeValue::TaskItem(task) if task.symbol.is_some() == checked)
        {
            return true;
        }
    }
    false
}

/// 저장 요청이 들여쓰기 코드가 아닌 실제 여는 펜스를 가리키는지 확인한다 (SPEC §4.5).
pub(crate) fn is_code_fence(markdown: &str, line: usize, col: usize) -> bool {
    let arena = Arena::new();
    let root = parse_document(&arena, markdown, options());
    root.descendants().any(|node| {
        let data = node.data.borrow();
        let start = data.sourcepos.start;
        start.line == line && start.column == col
            && matches!(&data.value, NodeValue::CodeBlock(block) if block.fenced)
    })
}

fn strip_delimiters(raw: &str) -> String {
    let lines: Vec<&str> = raw.lines().collect();
    let body = lines
        .iter()
        .skip(1)
        .take_while(|l| l.trim_end() != "---")
        .copied()
        .collect::<Vec<_>>();
    body.join("\n")
}

/// SPEC §2.6.4: comrak 출력에 필요한 클래스만 요소별로 허용한다.
fn is_allowed_class(element: &str, cls: &str) -> bool {
    match (element, cls) {
        ("div", c) => c == "markdown-alert" || c.starts_with("markdown-alert-"),
        ("p", "markdown-alert-title") => true,
        ("code", c) => c.strip_prefix("language-").is_some_and(|lang| !lang.is_empty()),
        ("a", "anchor" | "footnote-backref") => true,
        ("sup", "footnote-ref") => true,
        ("section", "footnotes") => true,
        _ => false,
    }
}

/// SPEC §2.6.4: 헤더(`h-`)와 각주(`fn-`, `fnref-`) 접두사 id만 허용해 앱 UI id와 충돌을 막는다.
fn is_allowed_id(element: &str, value: &str) -> bool {
    match element {
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => value.starts_with("h-"),
        "li" => value.starts_with("fn-"),
        "a" => value.starts_with("fnref-"),
        _ => false,
    }
}

/// ammonia 허용 목록을 한 번만 구성해 재사용한다. 스크립트, 이벤트 핸들러, `javascript:` URL은 어떤 경우에도 남지 않는다.
fn sanitize(html: &str) -> String {
    static SANITIZER: std::sync::OnceLock<ammonia::Builder<'static>> = std::sync::OnceLock::new();
    let builder = SANITIZER.get_or_init(|| {
        let generic: HashSet<&str> = ["data-sourcepos", "title", "align"].into_iter().collect();
        let mut builder = ammonia::Builder::default();
        builder
            .add_tags(["input", "section", "sup", "details", "summary"])
            .add_tag_attributes("input", ["type", "checked", "disabled"])
            .add_tag_attributes("span", ["data-math-style"])
            .add_tag_attributes("div", ["data-math-style", "class"])
            .add_tag_attributes("p", ["class"])
            .add_tag_attributes("code", ["class", "data-meta"])
            .add_tag_attributes("sup", ["class"])
            .add_tag_attributes("section", ["class"])
            .add_tag_attributes("a", ["class", "id", "data-footnote-ref", "data-footnote-backref"])
            .add_tag_attributes("li", ["id"])
            .generic_attributes(generic)
            .attribute_filter(|element, attribute, value| match attribute {
                "id" => is_allowed_id(element, value).then_some(Cow::Borrowed(value)),
                "class" => {
                    // 빠른 경로: 이미 단일 공백으로 정규화되었고 모든 클래스가 허용되면 할당 없이 그대로 반환한다.
                    if is_normalized_allowed_classes(element, value) {
                        return Some(Cow::Borrowed(value));
                    }
                    let kept: Vec<&str> = value
                        .split_ascii_whitespace()
                        .filter(|cls| is_allowed_class(element, cls))
                        .collect();
                    (!kept.is_empty()).then(|| Cow::Owned(kept.join(" ")))
                }
                "data-math-style" => matches!(value, "inline" | "display").then_some(Cow::Borrowed(value)),
                _ => Some(Cow::Borrowed(value)),
            })
            .url_schemes(["http", "https", "mailto"].into_iter().collect())
            // 상대 URL은 그대로 둔다. 이미지는 UI가 mdlocal로 바꾸고, 링크는 UI가 가로챈다.
            .url_relative(ammonia::UrlRelative::PassThrough)
            .link_rel(Some("noopener noreferrer"));
        for h in ["h1", "h2", "h3", "h4", "h5", "h6"] {
            builder.add_tag_attributes(h, ["id"]);
        }
        builder
    });
    let mut out = Vec::with_capacity(html.len() + 64);
    builder
        .clean(html)
        .write_to(&mut out)
        .expect("메모리 버퍼 쓰기는 실패하지 않음");
    String::from_utf8(out).expect("ammonia 출력은 유효한 UTF-8")
}

/// `value`가 앞뒤 공백·연속 공백·비공백 ASCII 여백 없이 허용 클래스만으로 구성되었는지 확인한다.
fn is_normalized_allowed_classes(element: &str, value: &str) -> bool {
    if value.is_empty() {
        return false;
    }
    let bytes = value.as_bytes();
    if bytes[0] == b' ' || bytes[bytes.len() - 1] == b' ' {
        return false;
    }
    let mut prev_space = false;
    for &b in bytes {
        if b == b' ' {
            if prev_space {
                return false;
            }
            prev_space = true;
        } else if b.is_ascii_whitespace() {
            return false;
        } else {
            prev_space = false;
        }
    }
    value.split(' ').all(|cls| is_allowed_class(element, cls))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_scripts_handlers_and_js_urls() {
        let md = "<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1))\n";
        let html = render(md).html;
        assert!(!html.contains("<script"), "{html}");
        assert!(!html.contains("onerror"), "{html}");
        assert!(!html.contains("javascript:"), "{html}");
    }

    #[test]
    fn frontmatter_keeps_absolute_line_numbers() {
        let md = "---\ntitle: t\n---\n\n# Head\n\npara\n";
        let r = render(md);
        assert_eq!(r.frontmatter.as_ref().map(|f| f.raw.as_str()), Some("title: t"));
        // "# Head"는 파일의 5번째 줄
        assert!(r.html.contains("data-sourcepos=\"5:1-5:6\""), "{}", r.html);
    }

    /// tests/render/*.md → *.html 비교. 기대값 갱신: `UPDATE_GOLDEN=1 cargo test golden`
    #[test]
    fn golden() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/render");
        let update = std::env::var("UPDATE_GOLDEN").is_ok();
        let mut cases = 0;
        let mut failures = Vec::new();
        for entry in std::fs::read_dir(&dir).expect("tests/render 폴더") {
            let md = entry.unwrap().path();
            if md.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
            cases += 1;
            let r = render(&std::fs::read_to_string(&md).unwrap());
            let fm = r.frontmatter.map(|f| serde_json::to_string_pretty(&f).unwrap()).unwrap_or_default();
            let actual = format!("<!-- frontmatter -->\n{fm}\n<!-- html -->\n{}", r.html);
            let golden = md.with_extension("html");
            // Windows 체크아웃의 CRLF를 허용하고 생성된 HTML은 그대로 비교한다.
            if update {
                std::fs::write(&golden, &actual).unwrap();
            } else if !std::fs::read_to_string(&golden)
                .is_ok_and(|expected| expected.replace("\r\n", "\n") == actual)
            {
                failures.push(md.file_name().unwrap().to_string_lossy().into_owned());
            }
        }
        assert!(cases > 0);
        assert!(failures.is_empty(), "골든 불일치: {failures:?} (의도한 변경이면 UPDATE_GOLDEN=1)");
    }

    #[test]
    fn keeps_alerts_tasklist_math_and_header_ids() {
        let md = "# 제목\n\n> [!NOTE]\n> 노트\n\n- [x] done\n\n$a^2$\n";
        let html = render(md).html;
        assert!(html.contains("id=\"h-"), "header id: {html}");
        assert!(html.contains("markdown-alert"), "alert: {html}");
        assert!(html.contains("type=\"checkbox\""), "tasklist: {html}");
        assert!(html.contains("data-math-style"), "math: {html}");
    }

    #[test]
    fn sanitize_restricts_classes_and_ids_to_allowed_prefixes() {
        let raw = concat!(
            r##"<div class="markdown-alert markdown-alert-note evil-ui" id="btnSave">"##,
            r##"<h1 id="h-ok">ok</h1>"##,
            r##"<h2 id="docBody">spoof</h2>"##,
            r##"<p class="toolbar">p</p>"##,
            r##"<sup class="footnote-ref evil"><a id="fnref-1" class="anchor evil" href="#fn-1">1</a></sup>"##,
            r##"<a id="evil-id" class="footnote-backref" href="#fnref-1">back</a>"##,
            r##"<section class="footnotes evil"><ol><li id="fn-1">f</li><li id="app">x</li></ol></section>"##,
            r##"<code class="language-rust evil">fn</code>"##,
            r##"<span class="chip" id="writing" data-math-style="inline">x</span>"##,
            r##"</div>"##,
        );
        let cleaned = sanitize(raw);
        assert!(cleaned.contains(r#"class="markdown-alert markdown-alert-note""#), "{cleaned}");
        assert!(cleaned.contains(r#"id="h-ok""#), "{cleaned}");
        assert!(cleaned.contains(r#"id="fnref-1""#), "{cleaned}");
        assert!(cleaned.contains(r#"id="fn-1""#), "{cleaned}");
        assert!(cleaned.contains(r#"class="anchor""#), "{cleaned}");
        assert!(cleaned.contains(r#"class="footnote-ref""#), "{cleaned}");
        assert!(cleaned.contains(r#"class="footnote-backref""#), "{cleaned}");
        assert!(cleaned.contains(r#"class="footnotes""#), "{cleaned}");
        assert!(cleaned.contains(r#"class="language-rust""#), "{cleaned}");
        assert!(cleaned.contains(r#"data-math-style="inline""#), "{cleaned}");

        for forbidden in ["evil-ui", "evil", "btnSave", "docBody", "toolbar", "evil-id", "id=\"app\"", "class=\"chip\"", "id=\"writing\"", "class=\"\""] {
            assert!(!cleaned.contains(forbidden), "허용되지 않은 속성 `{forbidden}`이 남음: {cleaned}");
        }
    }

    #[test]
    fn code_fence_title_meta_and_mermaid_class_are_preserved() {
        let md = "```rust title=\"src/main.rs\"\nfn main() {}\n```\n\n```mermaid\ngraph TD\n  A --> B\n```\n";
        let html = render(md).html;
        assert!(html.contains("class=\"language-rust\""), "{html}");
        assert!(html.contains("data-meta=\"title=&quot;src/main.rs&quot;\""), "{html}");
        assert!(html.contains("class=\"language-mermaid\""), "{html}");
    }
}
