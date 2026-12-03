//! 디자인 미리보기용: 앱과 같은 렌더러(render.rs·frontmatter.rs·fileio.rs)로 Markdown을 렌더링해 JSON으로 출력한다.
//! 사용법: cargo run --example render_md -- <파일.md>...
//! 출력: [{ "file", "html", "frontmatter", "text", "textInfo", "lineCount" }]

#[path = "../src/fileio.rs"]
#[allow(dead_code)]
mod fileio;
#[path = "../src/frontmatter.rs"]
mod frontmatter;
#[path = "../src/render.rs"]
#[allow(dead_code)]
mod render;

fn main() {
    let mut out = Vec::new();
    for arg in std::env::args().skip(1) {
        let bytes = std::fs::read(&arg).expect("파일 읽기");
        let d = fileio::decode(&bytes);
        let r = render::render(&d.text);
        out.push(serde_json::json!({
            "file": arg,
            "html": r.html,
            "frontmatter": r.frontmatter,
            "text": d.text,
            "textInfo": d.info,
            "lineCount": r.line_count,
        }));
    }
    println!("{}", serde_json::to_string(&out).unwrap());
}
