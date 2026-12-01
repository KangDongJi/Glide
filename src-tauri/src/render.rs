//! 렌더링 파이프라인 (SPEC §2.3, §4.1, §2.6.4).
//!
//! 원문 전체를 comrak에 넘겨 frontmatter를 AST에서 분리하므로 sourcepos 줄 번호가 파일 줄 번호와 일치한다.

use comrak::nodes::NodeValue;
use comrak::{format_html, parse_document, Arena, Options};
use std::collections::HashSet;

pub struct Rendered {
    pub html: String,
    pub frontmatter: Option<crate::frontmatter::FrontMatter>,
    /// 원문 줄 수 (스크롤 앵커·미니맵용)
    pub line_count: usize,
}

fn options() -> Options<'static> {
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
    o.render.r#unsafe = false;
    o
}

pub fn render(markdown: &str) -> Rendered {
    let arena = Arena::new();
    let opts = options();
    let root = parse_document(&arena, markdown, &opts);

    let mut frontmatter = None;
    for node in root.children() {
        if let NodeValue::FrontMatter(raw) = &node.data.borrow().value {
            frontmatter = Some(strip_delimiters(raw));
        }
    }

    let mut html = String::new();
    format_html(root, &opts, &mut html).expect("HTML 출력은 String에 쓰므로 실패하지 않음");
    Rendered {
        html: sanitize(&html),
        frontmatter: frontmatter.map(crate::frontmatter::parse),
        line_count: markdown.lines().count(),
    }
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

/// ammonia 허용 목록. 스크립트, 이벤트 핸들러, `javascript:` URL은 어떤 경우에도 남지 않는다.
fn sanitize(html: &str) -> String {
    let generic: HashSet<&str> = ["data-sourcepos", "class", "id", "data-math-style", "title", "align"]
        .into_iter()
        .collect();
    ammonia::Builder::default()
        .add_tags(["input", "section", "sup", "details", "summary"])
        .add_tag_attributes("input", ["type", "checked", "disabled"])
        .add_tag_attributes("a", ["data-footnote-ref", "data-footnote-backref"])
        .generic_attributes(generic)
        .url_schemes(["http", "https", "mailto"].into_iter().collect())
        // 상대 URL은 그대로 둔다. 이미지는 UI가 mdlocal로 바꾸고, 링크는 UI가 가로챈다.
        .url_relative(ammonia::UrlRelative::PassThrough)
        .link_rel(Some("noopener noreferrer"))
        .clean(html)
        .to_string()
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
            if update {
                std::fs::write(&golden, &actual).unwrap();
            } else if std::fs::read_to_string(&golden).ok().as_deref() != Some(actual.as_str()) {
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
}
