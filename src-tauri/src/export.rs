//! 다이어그램 내보내기(`export_file`), PNG 클립보드 복사(`copy_png`),
//! 단일 HTML 내보내기(`prepare_export_html` + `export_file(kind="html")`) (SPEC §2.5, §4.4, §10 P5 ④).

use crate::commands::CmdError;
use crate::state::AppState;
use serde::Serialize;
use std::borrow::Cow;
use std::io::Cursor;
use std::path::Path;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

const MAX_EXPORT_BYTES: usize = 50 * 1024 * 1024;
const MAX_SINGLE_IMG_BYTES: usize = 15 * 1024 * 1024;
const MAX_TOTAL_IMG_BYTES: usize = 40 * 1024 * 1024;
const MAX_PNG_DIM: u32 = 8192;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exported {
    name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedHtml {
    pub html: String,
    pub embedded_images: usize,
    pub skipped_images: usize,
}

/// 표준 Base64(RFC 4648) 인코더 (외부 크레이트 없이).
pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = if chunk.len() > 1 { chunk[1] } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] } else { 0 };
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// 표준 Base64(RFC 4648) 디코더 (외부 크레이트 추가 없이 스트리밍으로 50MB 상한 적용).
pub fn decode_base64(input: &str) -> Result<Vec<u8>, CmdError> {
    let val = |b: u8| -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let est = ((input.len() / 4) * 3).min(MAX_EXPORT_BYTES);
    let mut out = Vec::with_capacity(est);
    let mut chunk = [0u8; 4];
    let mut filled = 0usize;
    let mut saw_pad = false;
    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if saw_pad {
            return Err(CmdError::new("InvalidInput", "잘못된 Base64 패딩"));
        }
        chunk[filled] = b;
        filled += 1;
        if filled < 4 {
            continue;
        }
        filled = 0;
        let a = val(chunk[0]).ok_or_else(|| CmdError::new("InvalidInput", "잘못된 Base64 문자"))?;
        let b1 = val(chunk[1]).ok_or_else(|| CmdError::new("InvalidInput", "잘못된 Base64 문자"))?;
        let pad2 = chunk[2] == b'=';
        let pad3 = chunk[3] == b'=';
        if pad2 && !pad3 {
            return Err(CmdError::new("InvalidInput", "잘못된 Base64 패딩"));
        }
        if pad2 || pad3 {
            saw_pad = true;
        }
        let next_len = out.len() + 1 + usize::from(!pad2) + usize::from(!pad2 && !pad3);
        if next_len > MAX_EXPORT_BYTES {
            return Err(CmdError::new("TooLarge", "데이터가 50MB를 넘습니다"));
        }
        out.push((a << 2) | (b1 >> 4));
        if !pad2 {
            let c = val(chunk[2]).ok_or_else(|| CmdError::new("InvalidInput", "잘못된 Base64 문자"))?;
            out.push((b1 << 4) | (c >> 2));
            if !pad3 {
                let d = val(chunk[3]).ok_or_else(|| CmdError::new("InvalidInput", "잘못된 Base64 문자"))?;
                out.push((c << 6) | d);
            }
        }
    }
    if filled != 0 || out.is_empty() {
        return Err(CmdError::new("InvalidInput", "잘못된 Base64 데이터입니다"));
    }
    Ok(out)
}

/// PNG 바이트를 RGBA8 픽셀 버퍼로 디코드한다.
pub fn decode_png_rgba(bytes: &[u8]) -> Result<(usize, usize, Vec<u8>), CmdError> {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(CmdError::new("InvalidInput", "PNG 형식이 아닙니다"));
    }
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(
        png::Transformations::EXPAND | png::Transformations::STRIP_16 | png::Transformations::ALPHA,
    );
    let mut reader = decoder
        .read_info()
        .map_err(|e| CmdError::new("InvalidInput", format!("PNG 해석 실패: {e}")))?;
    let (w, h) = {
        let info = reader.info();
        (info.width, info.height)
    };
    if !(1..=MAX_PNG_DIM).contains(&w) || !(1..=MAX_PNG_DIM).contains(&h) {
        return Err(CmdError::new("TooLarge", "이미지는 가로·세로 8192픽셀 이하만 지원합니다"));
    }
    let buf_size = reader
        .output_buffer_size()
        .ok_or_else(|| CmdError::new("TooLarge", "이미지 버퍼 크기 계산 실패"))?;
    let mut buf = vec![0u8; buf_size];
    let out_info = reader
        .next_frame(&mut buf)
        .map_err(|e| CmdError::new("InvalidInput", format!("PNG 프레임 디코드 실패: {e}")))?;
    let rgba = match out_info.color_type {
        png::ColorType::Rgba => {
            buf.truncate(out_info.buffer_size());
            buf
        }
        png::ColorType::Rgb => {
            let raw = &buf[..out_info.buffer_size()];
            let mut v = Vec::with_capacity((w as usize) * (h as usize) * 4);
            for px in raw.chunks_exact(3) {
                v.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
            v
        }
        png::ColorType::GrayscaleAlpha => {
            let raw = &buf[..out_info.buffer_size()];
            let mut v = Vec::with_capacity((w as usize) * (h as usize) * 4);
            for px in raw.chunks_exact(2) {
                v.extend_from_slice(&[px[0], px[0], px[0], px[1]]);
            }
            v
        }
        png::ColorType::Grayscale => {
            let raw = &buf[..out_info.buffer_size()];
            let mut v = Vec::with_capacity((w as usize) * (h as usize) * 4);
            for &g in raw {
                v.extend_from_slice(&[g, g, g, 255]);
            }
            v
        }
        _ => return Err(CmdError::new("InvalidInput", "지원하지 않는 PNG 색상 형식입니다")),
    };
    Ok((w as usize, h as usize, rgba))
}

fn sanitize_suggested_name(suggested: &str, ext: &str) -> String {
    let base = Path::new(suggested)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let cleaned: String = base
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '\0') && !c.is_control())
        .take(80)
        .collect();
    if cleaned.is_empty() {
        return format!("document.{ext}");
    }
    if cleaned.to_ascii_lowercase().ends_with(&format!(".{ext}")) {
        cleaned
    } else {
        format!("{cleaned}.{ext}")
    }
}

/* ---------- 단일 HTML 내보내기 (SPEC §10 P5 ④) ---------- */

const EXPORT_LIGHT_CSS: &str = r#":root{
  --doc-bg:#ffffff;--doc-text:#1a1b2b;--doc-text-secondary:#3d4057;--doc-text-muted:#767992;
  --doc-border:#e5e6ef;--doc-border-strong:#cfd1df;--doc-link:#4545cf;
  --doc-code-inline-bg:#f2f3f8;--doc-code-block-bg:#f6f7fb;
  --doc-quote-border:#cfd1df;--doc-quote-bg:#f9f9fc;--doc-table-head-bg:#f3f4f9;
  --shell-panel:#ecedf5;--accent:#5b5bd6;--accent-2:#9b5de5;--accent-soft:rgba(91,91,214,.10);
  --note:#3b72e0;--tip:#22966a;--important:#8a55e0;--warning:#b7791f;--caution:#d0443a;
  --doc-max-w:780px;--doc-rule-width:1px;
  --mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;
  --sans:-apple-system,BlinkMacSystemFont,"SF Pro Text","Apple SD Gothic Neo","Malgun Gothic","Segoe UI",sans-serif;
  color-scheme:light;
}
*{box-sizing:border-box}
html,body{margin:0;background:var(--doc-bg);color:var(--doc-text);font:15.5px/1.75 var(--sans);-webkit-font-smoothing:antialiased}
.doc{max-width:var(--doc-max-w);margin:0 auto;padding:40px 44px 80px;color:var(--doc-text-secondary)}
.doc h1,.doc h2,.doc h3,.doc h4{color:var(--doc-text);line-height:1.3;letter-spacing:-.018em}
.doc h1{font-size:2em;font-weight:700;margin:.2em 0 .7em}
.doc h2{font-size:1.4em;font-weight:650;margin:2.1em 0 .7em;padding-bottom:.35em;border-bottom:var(--doc-rule-width) solid var(--doc-border)}
.doc h3{font-size:1.15em;font-weight:650;margin:1.8em 0 .5em}
.doc h4{font-size:1em;margin:1.5em 0 .4em}
.doc p{margin:.85em 0}
.doc strong{color:var(--doc-text);font-weight:650}
.doc a{color:var(--doc-link);text-decoration:none;border-bottom:1px solid rgba(69,69,207,.35)}
.doc ul,.doc ol{padding-left:1.5em}
.doc li{margin:.25em 0}
.doc ul:has(> li > input[type=checkbox]){list-style:none;padding-left:.2em}
.doc li > input[type=checkbox]{margin:0 .6em 0 0;vertical-align:-.15em;width:15px;height:15px}
.doc code{font-family:var(--mono);font-size:.86em;background:var(--doc-code-inline-bg);color:var(--doc-text);padding:.15em .4em;border-radius:6px;border:1px solid var(--doc-border)}
.doc pre{background:var(--doc-code-block-bg);border:1px solid var(--doc-border);padding:14px 16px;border-radius:10px;overflow:auto;font-size:13px;line-height:1.65}
.doc pre code{background:none;border:0;padding:0;font-size:inherit;color:var(--doc-text)}
.code-card{margin:1.15em 0;border:1px solid var(--doc-border);border-radius:10px;overflow:hidden;background:var(--doc-code-block-bg)}
.code-card .blk-bar{display:flex;align-items:center;gap:8px;padding:6px 12px;border-bottom:1px solid var(--doc-border);background:var(--shell-panel);font-size:12px;color:var(--doc-text-muted)}
.blk-lang{font-family:var(--mono);font-size:11.5px;font-weight:600;text-transform:lowercase}
.blk-file{font-family:var(--mono);font-size:11.5px;color:var(--doc-text-secondary);background:var(--accent-soft);padding:1px 7px;border-radius:6px}
.doc .code-card pre{margin:0;border:0;border-radius:0;padding:10px 0;background:transparent}
.code-numbered{display:block;min-width:max-content}
.code-line{display:flex;padding:0 16px 0 0;min-height:1.6em}
.code-ln{flex:none;width:3.4em;padding:0 12px 0 8px;text-align:right;color:var(--doc-text-muted);opacity:.65;user-select:none}
.code-txt{flex:1;white-space:pre}
.code-line.diff-add{background:rgba(34,150,106,.16)}
.code-line.diff-del{background:rgba(208,68,58,.16)}
.code-line.diff-hunk{background:rgba(59,114,224,.14);color:var(--note)}
.hljs-comment,.hljs-quote{color:var(--doc-text-muted);font-style:italic}
.hljs-keyword,.hljs-selector-tag,.hljs-subst{color:var(--accent-2);font-weight:500}
.hljs-string,.hljs-doctag,.hljs-regexp,.hljs-addition{color:var(--tip)}
.hljs-number,.hljs-literal,.hljs-variable,.hljs-template-variable,.hljs-tag .hljs-attr{color:var(--warning)}
.hljs-title,.hljs-section,.hljs-selector-id,.hljs-function{color:var(--note)}
.hljs-type,.hljs-class .hljs-title,.hljs-built_in,.hljs-attribute{color:var(--accent)}
.hljs-symbol,.hljs-bullet,.hljs-link,.hljs-meta,.hljs-deletion{color:var(--caution)}
.table-wrap{margin:1.15em 0;border:1px solid var(--doc-border);border-radius:10px;overflow:hidden}
.table-scroll{overflow-x:auto}
.doc table{border-collapse:separate;border-spacing:0;width:100%;font-size:14px}
.doc th,.doc td{padding:9px 14px;border-bottom:1px solid var(--doc-border);text-align:left}
.doc th{background:var(--doc-table-head-bg);color:var(--doc-text);font-weight:600;font-size:13px}
.doc tr:last-child td{border-bottom:0}
.doc blockquote{margin:1.1em 0;padding:.45em 1.1em;color:var(--doc-text-secondary);background:var(--doc-quote-bg);border-left:3px solid var(--doc-quote-border);border-radius:0 8px 8px 0}
.doc hr{border:0;border-top:1px solid var(--doc-border);margin:2.2em 0}
.doc img{max-width:100%;height:auto;border-radius:8px}
.doc .img-missing{display:inline-flex;align-items:center;padding:6px 10px;border:1px dashed var(--doc-border-strong);border-radius:8px;font-size:12.5px;color:var(--doc-text-muted)}
.mermaid-export{margin:1.25em 0;padding:12px;border:1px solid var(--doc-border);border-radius:10px;background:var(--doc-bg);text-align:center;overflow-x:auto}
.mermaid-export svg{max-width:100%;height:auto}
.frontmatter{margin:0 0 28px;padding:4px 0 18px;border-bottom:1px solid var(--doc-border);font-size:13px}
.props{display:grid;grid-template-columns:max-content 1fr;gap:6px 18px;margin:0;align-items:center}
.props dt{color:var(--doc-text-muted);font-size:12.5px}
.props dd{margin:0;color:var(--doc-text);min-width:0;overflow-wrap:anywhere}
.chip{display:inline-block;font-size:12px;line-height:20px;padding:0 9px;margin:1px 5px 1px 0;border-radius:999px;background:var(--accent-soft);color:var(--doc-text)}
.markdown-alert{--c:var(--note);margin:1.3em 0;padding:12px 16px;border-radius:10px;border:1px solid rgba(59,114,224,.28);border-left:3px solid var(--c);background:rgba(59,114,224,.06);color:var(--doc-text-secondary)}
.markdown-alert-title{font-weight:650;font-size:13.5px;color:var(--c);margin:0 0 4px!important}
.markdown-alert-tip{--c:var(--tip);border-color:rgba(34,150,106,.28);background:rgba(34,150,106,.06)}
.markdown-alert-important{--c:var(--important);border-color:rgba(138,85,224,.28);background:rgba(138,85,224,.06)}
.markdown-alert-warning{--c:var(--warning);border-color:rgba(183,121,31,.28);background:rgba(183,121,31,.06)}
.markdown-alert-caution{--c:var(--caution);border-color:rgba(208,68,58,.28);background:rgba(208,68,58,.06)}
.doc [data-math-style="display"]{display:block;text-align:center;margin:1em 0;overflow-x:auto}
.doc .footnotes{margin-top:3em;padding-top:1em;border-top:1px solid var(--doc-border);font-size:13.5px;color:var(--doc-text-muted)}
@page{margin:20mm 18mm}
@media print{.doc{max-width:min(100%,var(--doc-max-w));padding:0;font-size:10.5pt;line-height:1.6}.code-card,.mermaid-export,.table-wrap,.markdown-alert,img{break-inside:avoid}}
"#;

fn escape_html_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn unescape_html_attr(s: &str) -> String {
    s.replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

/// 위험한 쌍 태그(`<script>...</script>`, `<iframe>...</iframe>`, `<object>`, `<applet>`)를 제거한다.
fn strip_paired_tag(input: &str, tag: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}");
    let mut out = String::with_capacity(input.len());
    let mut pos = 0usize;

    while pos < input.len() {
        let Some(rel) = lower[pos..].find(&open_pat) else {
            out.push_str(&input[pos..]);
            break;
        };
        let start = pos + rel;
        // `<scripting>` 같은 다른 태그 이름 오탐 방지
        let after_name = start + open_pat.len();
        let boundary = lower
            .as_bytes()
            .get(after_name)
            .is_none_or(|&b| b.is_ascii_whitespace() || b == b'>' || b == b'/');
        if !boundary {
            out.push_str(&input[pos..after_name]);
            pos = after_name;
            continue;
        }
        out.push_str(&input[pos..start]);
        if let Some(close_rel) = lower[after_name..].find(&close_pat) {
            let close_start = after_name + close_rel;
            if let Some(gt) = lower[close_start..].find('>') {
                pos = close_start + gt + 1;
                continue;
            }
        }
        // 닫는 태그가 없으면 태그 끝(`>`)까지 또는 끝까지 제거
        if let Some(gt) = lower[after_name..].find('>') {
            pos = after_name + gt + 1;
        } else {
            break;
        }
    }
    out
}

/// 단독 위험 태그(`<embed>`, `<base>`, `<meta>`, `<link>`)를 제거한다.
fn strip_void_tag(input: &str, tag: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let open_pat = format!("<{tag}");
    let mut out = String::with_capacity(input.len());
    let mut pos = 0usize;

    while pos < input.len() {
        let Some(rel) = lower[pos..].find(&open_pat) else {
            out.push_str(&input[pos..]);
            break;
        };
        let start = pos + rel;
        let after_name = start + open_pat.len();
        let boundary = lower
            .as_bytes()
            .get(after_name)
            .is_none_or(|&b| b.is_ascii_whitespace() || b == b'>' || b == b'/');
        if !boundary {
            out.push_str(&input[pos..after_name]);
            pos = after_name;
            continue;
        }
        out.push_str(&input[pos..start]);
        if let Some(gt) = lower[after_name..].find('>') {
            pos = after_name + gt + 1;
        } else {
            break;
        }
    }
    out
}

/// HTML 태그 속성을 파싱한다(순서 유지).
fn parse_tag_attrs(attr_str: &str) -> Vec<(String, Option<String>)> {
    let bytes = attr_str.as_bytes();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let name_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'>'
            && bytes[i] != b'/'
        {
            i += 1;
        }
        let name = attr_str[name_start..i].to_string();
        if name.is_empty() {
            i += 1;
            continue;
        }
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let q = bytes[i];
                i += 1;
                let vstart = i;
                while i < bytes.len() && bytes[i] != q {
                    i += 1;
                }
                let val = attr_str[vstart..i].to_string();
                if i < bytes.len() {
                    i += 1;
                }
                out.push((name, Some(val)));
            } else {
                let vstart = i;
                while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                    i += 1;
                }
                out.push((name, Some(attr_str[vstart..i].to_string())));
            }
        } else {
            out.push((name, None));
        }
    }
    out
}

fn is_forbidden_url(val: &str, grant: &str, root_str: &str) -> bool {
    let decoded = unescape_html_attr(val);
    let compact: String = decoded.chars().filter(|c| !c.is_control() && !c.is_whitespace()).collect();
    let lower = compact.to_ascii_lowercase();
    if lower.starts_with("javascript:")
        || lower.starts_with("vbscript:")
        || lower.starts_with("file:")
        || lower.contains("mdlocal:")
        || lower.contains("mdlocal.localhost")
    {
        return true;
    }
    if !grant.is_empty() && decoded.contains(grant) {
        return true;
    }
    if !root_str.is_empty() && decoded.contains(root_str) {
        return true;
    }
    false
}

/// 대소문자 구분 없이 ASCII 부분 문자열 존재 여부를 추가 할당 없이 검사한다.
fn contains_ascii_ci(haystack: &str, needle: &str) -> bool {
    let n = needle.as_bytes();
    if n.is_empty() {
        return true;
    }
    haystack.as_bytes().windows(n.len()).any(|w| w.eq_ignore_ascii_case(n))
}

fn starts_with_ascii_ci(haystack: &str, prefix: &str) -> bool {
    haystack
        .as_bytes()
        .get(..prefix.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(prefix.as_bytes()))
}

/// 내보내기용 본문 HTML을 정화하고 `data-mdv-img` 로컬 이미지를 data URI로 인라인한다.
fn sanitize_and_inline_body(
    body_html: &str,
    root: &Path,
    doc_dir: &Path,
    grant: &str,
) -> (String, usize, usize) {
    let mut cleaned = std::borrow::Cow::Borrowed(body_html);
    for (tag, pat) in [
        ("script", "<script"),
        ("iframe", "<iframe"),
        ("object", "<object"),
        ("applet", "<applet"),
    ] {
        if contains_ascii_ci(&cleaned, pat) {
            cleaned = std::borrow::Cow::Owned(strip_paired_tag(&cleaned, tag));
        }
    }
    for (tag, pat) in [
        ("embed", "<embed"),
        ("base", "<base"),
        ("meta", "<meta"),
        ("link", "<link"),
    ] {
        if contains_ascii_ci(&cleaned, pat) {
            cleaned = std::borrow::Cow::Owned(strip_void_tag(&cleaned, tag));
        }
    }

    let root_str = root.to_string_lossy();
    let mut out = String::with_capacity(cleaned.len() + 1024);
    let bytes = cleaned.as_bytes();
    let mut pos = 0usize;
    let mut embedded_images = 0usize;
    let mut skipped_images = 0usize;
    let mut total_img_bytes = 0usize;

    while pos < bytes.len() {
        let Some(lt_rel) = cleaned[pos..].find('<') else {
            out.push_str(&cleaned[pos..]);
            break;
        };
        let lt = pos + lt_rel;
        out.push_str(&cleaned[pos..lt]);

        // HTML 주석 `<!-- ... -->` 제거
        if cleaned[lt..].starts_with("<!--") {
            if let Some(end_c) = cleaned[lt + 4..].find("-->") {
                pos = lt + 4 + end_c + 3;
                continue;
            }
            break;
        }
        // 닫는 태그 `</...>`는 그대로 통과
        if cleaned[lt..].starts_with("</") {
            if let Some(gt_rel) = cleaned[lt..].find('>') {
                out.push_str(&cleaned[lt..=lt + gt_rel]);
                pos = lt + gt_rel + 1;
                continue;
            }
            break;
        }

        // 여는 태그 끝(`>`) 찾기 (따옴표 안의 `>` 무시)
        let mut i = lt + 1;
        let mut quote: u8 = 0;
        while i < bytes.len() {
            let b = bytes[i];
            if quote != 0 {
                if b == quote {
                    quote = 0;
                }
            } else if b == b'"' || b == b'\'' {
                quote = b;
            } else if b == b'>' {
                break;
            }
            i += 1;
        }
        if i >= bytes.len() {
            // 닫히지 않은 `<`는 텍스트로 이스케이프
            out.push_str("&lt;");
            pos = lt + 1;
            continue;
        }
        let tag_inner = &cleaned[lt + 1..i];
        let self_closing = tag_inner.trim_end().ends_with('/');
        let inner_trimmed = if self_closing {
            tag_inner.trim_end().trim_end_matches('/').trim_end()
        } else {
            tag_inner.trim_end()
        };

        let mut parts = inner_trimmed.splitn(2, |c: char| c.is_ascii_whitespace());
        let tag_name = parts.next().unwrap_or("");
        let attrs_raw = parts.next().unwrap_or("");
        let tag_lower = tag_name.to_ascii_lowercase();
        let attrs = parse_tag_attrs(attrs_raw);

        // `<img ... data-mdv-img="rel" ...>` → 루트 안 로컬 이미지 data URI 인라인
        if tag_lower == "img" {
            let mdv_img = attrs
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("data-mdv-img"))
                .and_then(|(_, v)| v.as_deref());
            if let Some(rel_attr) = mdv_img {
                let rel_unesc = unescape_html_attr(rel_attr);
                let decoded = percent_encoding::percent_decode_str(&rel_unesc)
                    .decode_utf8()
                    .map(|c| c.into_owned())
                    .unwrap_or(rel_unesc);
                let embedded = try_inline_local_image(root, doc_dir, &decoded, &mut total_img_bytes);
                if let Some(data_uri) = embedded {
                    embedded_images += 1;
                    out.push_str("<img src=\"");
                    out.push_str(&data_uri);
                    out.push('"');
                    for (k, v) in &attrs {
                        let kl = k.to_ascii_lowercase();
                        if kl == "src"
                            || kl == "data-mdv-img"
                            || kl.starts_with("on")
                            || kl == "data-sourcepos"
                            || kl == "data-remote-src"
                        {
                            continue;
                        }
                        if let Some(val) = v {
                            if is_forbidden_url(val, grant, &root_str) {
                                continue;
                            }
                            out.push(' ');
                            out.push_str(k);
                            out.push_str("=\"");
                            out.push_str(&escape_html_text(&unescape_html_attr(val)));
                            out.push('"');
                        } else {
                            out.push(' ');
                            out.push_str(k);
                        }
                    }
                    out.push('>');
                } else {
                    skipped_images += 1;
                    out.push_str("<span class=\"img-missing\">이미지를 포함할 수 없음</span>");
                }
                pos = i + 1;
                continue;
            }
        }

        // 일반 HTML·SVG·KaTeX 태그 재조립 (이벤트 핸들러·금지 URL·내부 속성 제거)
        out.push('<');
        out.push_str(tag_name);
        for (k, v) in &attrs {
            let kl = k.to_ascii_lowercase();
            if kl.starts_with("on")
                || matches!(
                    kl.as_str(),
                    "data-sourcepos" | "data-src" | "data-math-raw" | "data-remote-src" | "data-mdv-img"
                )
            {
                continue;
            }
            if let Some(val) = v {
                let is_url_attr = matches!(kl.as_str(), "href" | "src" | "xlink:href" | "action" | "formaction");
                if is_url_attr && is_forbidden_url(val, grant, &root_str) {
                    continue;
                }
                // `style` 속성 내 `url(mdlocal...)` 또는 `expression(` 차단
                if kl == "style" {
                    let vl = val.to_ascii_lowercase();
                    if vl.contains("mdlocal") || vl.contains("javascript:") || vl.contains("expression(") {
                        continue;
                    }
                }
                if !grant.is_empty() && val.contains(grant) {
                    continue;
                }
                if !root_str.is_empty() && val.contains(root_str.as_ref()) {
                    continue;
                }
                out.push(' ');
                out.push_str(k);
                out.push_str("=\"");
                out.push_str(val);
                out.push('"');
            } else {
                out.push(' ');
                out.push_str(k);
            }
        }
        if self_closing {
            out.push_str(" /");
        }
        out.push('>');
        pos = i + 1;
    }

    (out, embedded_images, skipped_images)
}

fn try_inline_local_image(
    root: &Path,
    doc_dir: &Path,
    rel: &str,
    total_bytes: &mut usize,
) -> Option<String> {
    let canon = crate::paths::resolve_markdown_link(root, doc_dir, rel).ok()?;
    let mime = crate::paths::image_mime(&canon)?;
    let meta = std::fs::metadata(&canon).ok()?;
    if !meta.is_file() || meta.len() as usize > MAX_SINGLE_IMG_BYTES {
        return None;
    }
    if *total_bytes + meta.len() as usize > MAX_TOTAL_IMG_BYTES {
        return None;
    }
    let mut bytes = std::fs::read(&canon).ok()?;
    if bytes.len() > MAX_SINGLE_IMG_BYTES || *total_bytes + bytes.len() > MAX_TOTAL_IMG_BYTES {
        return None;
    }
    // SVG 파일은 방어적으로 `<script>` 제거
    if mime == "image/svg+xml" {
        if let Ok(svg_txt) = std::str::from_utf8(&bytes) {
            bytes = strip_paired_tag(svg_txt, "script").into_bytes();
        }
    }
    *total_bytes += bytes.len();
    Some(format!("data:{mime};base64,{}", encode_base64(&bytes)))
}

/// KaTeX CSS의 `url(fonts/*.woff2)`를 `data:font/woff2;base64,...`로 치환하고 `.woff`/`.ttf` 외부 참조를 제거한다.
fn inline_katex_css<F>(katex_css: &str, mut load_font: F) -> String
where
    F: FnMut(&str) -> Option<Vec<u8>>,
{
    let mut out = String::with_capacity(katex_css.len() + 380_000);
    let mut pos = 0usize;
    while pos < katex_css.len() {
        let Some(rel) = katex_css[pos..].find("@font-face{") else {
            out.push_str(&katex_css[pos..]);
            break;
        };
        let start = pos + rel;
        out.push_str(&katex_css[pos..start]);
        let Some(end_rel) = katex_css[start..].find('}') else {
            out.push_str(&katex_css[start..]);
            break;
        };
        let block = &katex_css[start..=start + end_rel];
        pos = start + end_rel + 1;

        if let Some(src_idx) = block.find("src:") {
            let src_part = &block[src_idx + 4..block.len() - 1];
            // `url(fonts/KaTeX_Main-Regular.woff2)` 추출
            if let Some(u_idx) = src_part.find("url(fonts/") {
                let after = &src_part[u_idx + "url(fonts/".len()..];
                if let Some(rp) = after.find(')') {
                    let fname = after[..rp].trim_matches(|c| c == '"' || c == '\'');
                    if fname.ends_with(".woff2") {
                        if let Some(font_bytes) = load_font(fname) {
                            let b64 = encode_base64(&font_bytes);
                            out.push_str(&block[..src_idx]);
                            out.push_str("src:url(data:font/woff2;base64,");
                            out.push_str(&b64);
                            out.push_str(") format(\"woff2\")}");
                            continue;
                        }
                    }
                }
            }
        }
        // 폰트를 찾지 못하면 깨진 상대 URL을 남기지 않기 위해 @font-face 블록을 생략한다.
    }
    out
}

#[cfg(test)]
fn build_standalone_html_core<F>(
    root: &Path,
    doc_path: &Path,
    grant: &str,
    title: &str,
    body_html: &str,
    has_math: bool,
    load_asset: F,
) -> Result<PreparedHtml, CmdError>
where
    F: FnMut(&str) -> Option<Vec<u8>>,
{
    build_standalone_html_with_katex(root, doc_path, grant, title, body_html, has_math, None, load_asset)
}

fn build_standalone_html_with_katex<F>(
    root: &Path,
    doc_path: &Path,
    grant: &str,
    title: &str,
    body_html: &str,
    has_math: bool,
    cached_katex: Option<&str>,
    mut load_asset: F,
) -> Result<PreparedHtml, CmdError>
where
    F: FnMut(&str) -> Option<Vec<u8>>,
{
    let canon_doc = crate::paths::session_file(root, doc_path)
        .map_err(|_| CmdError::new("PathDenied", "문서 경로를 확인할 수 없습니다"))?;
    let doc_dir = canon_doc.parent().unwrap_or(root);

    let (clean_body, embedded_images, skipped_images) =
        sanitize_and_inline_body(body_html, root, doc_dir, grant);

    let owned_katex;
    let katex_style: &str = if has_math {
        if let Some(css) = cached_katex {
            css
        } else {
            owned_katex = load_asset("vendor/katex/katex.min.css")
                .and_then(|b| String::from_utf8(b).ok())
                .map(|css| inline_katex_css(&css, |fname| load_asset(&format!("vendor/katex/fonts/{fname}"))))
                .unwrap_or_default();
            &owned_katex
        }
    } else {
        ""
    };

    let safe_title = escape_html_text(if title.trim().is_empty() { "Glide" } else { title.trim() });
    let mut html = String::with_capacity(clean_body.len() + katex_style.len() + EXPORT_LIGHT_CSS.len() + 512);
    html.push_str("<!doctype html>\n<html lang=\"ko\">\n<head>\n<meta charset=\"utf-8\">\n");
    html.push_str("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n");
    html.push_str(
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;\">\n",
    );
    html.push_str("<title>");
    html.push_str(&safe_title);
    html.push_str("</title>\n");
    if !katex_style.is_empty() {
        html.push_str("<style>\n");
        html.push_str(&katex_style);
        html.push_str("\n</style>\n");
    }
    html.push_str("<style>\n");
    html.push_str(EXPORT_LIGHT_CSS);
    html.push_str("</style>\n</head>\n<body>\n<article class=\"doc\">\n");
    html.push_str(&clean_body);
    html.push_str("\n</article>\n</body>\n</html>\n");

    // 최종 불변식 검증 (SPEC §10 P5 ④): 스크립트·mdlocal·grant 미포함
    if contains_ascii_ci(&html, "<script")
        || contains_ascii_ci(&html, "mdlocal:")
        || contains_ascii_ci(&html, "mdlocal.localhost")
    {
        return Err(CmdError::new("InvalidInput", "내보내기 HTML 보안 검증에 실패했습니다"));
    }
    if !grant.is_empty() && html.contains(grant) {
        return Err(CmdError::new("InvalidInput", "내보내기 HTML에 내부 토큰이 남아 중단했습니다"));
    }

    Ok(PreparedHtml {
        html,
        embedded_images,
        skipped_images,
    })
}

/// 렌더링 결과를 스크립트 없는 단일 HTML(로컬 이미지 data URI·정화 SVG·KaTeX CSS/폰트·라이트 테마)로 조립한다.
#[tauri::command]
pub async fn prepare_export_html(
    doc_id: u64,
    title: String,
    body_html: String,
    has_math: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<PreparedHtml, CmdError> {
    let (root, doc_path, grant) = {
        let inner = state.0.lock().unwrap();
        let root = inner
            .root
            .clone()
            .ok_or_else(|| CmdError::new("PathDenied", "활성 루트 없음"))?;
        let doc = inner
            .docs
            .get(&doc_id)
            .ok_or_else(|| CmdError::new("NotFound", "열린 문서가 없습니다"))?;
        (root, doc.path.clone(), inner.grant.clone())
    };

    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let load_asset = |asset_path: &str| {
            app2.asset_resolver()
                .get(asset_path.to_string())
                .or_else(|| app2.asset_resolver().get(format!("/{asset_path}")))
                .map(|a| a.bytes)
        };
        let cached_katex = if has_math {
            static KATEX_CACHE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
            let css = KATEX_CACHE.get_or_init(|| {
                load_asset("vendor/katex/katex.min.css")
                    .and_then(|b| String::from_utf8(b).ok())
                    .map(|css| inline_katex_css(&css, |fname| load_asset(&format!("vendor/katex/fonts/{fname}"))))
                    .unwrap_or_default()
            });
            Some(css.as_str())
        } else {
            None
        };
        build_standalone_html_with_katex(
            &root,
            &doc_path,
            &grant,
            &title,
            &body_html,
            has_math,
            cached_katex,
            load_asset,
        )
    })
    .await
    .map_err(|e| CmdError::new("IoError", e.to_string()))?
}

/// PNG Base64를 디코드해 시스템 클립보드에 RGBA 이미지로 쓴다 (SPEC §2.5).
#[tauri::command]
pub async fn copy_png(png_base64: String) -> Result<(), CmdError> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = decode_base64(&png_base64)?;
        let (width, height, rgba) = decode_png_rgba(&bytes)?;
        let mut cb = arboard::Clipboard::new()
            .map_err(|e| CmdError::new("ClipboardUnavailable", format!("클립보드에 접근할 수 없습니다: {e}")))?;
        cb.set_image(arboard::ImageData {
            width,
            height,
            bytes: Cow::Owned(rgba),
        })
        .map_err(|e| CmdError::new("ClipboardUnavailable", format!("클립보드에 PNG를 쓰지 못했습니다: {e}")))?;
        Ok(())
    })
    .await
    .map_err(|e| CmdError::new("IoError", e.to_string()))?
}

/// 사용자 저장 대화상자를 거쳐 SVG, PNG, 또는 단일 HTML을 내보낸다 (SPEC §2.5, §2.6.3, §10 P5 ④).
#[tauri::command]
pub async fn export_file(
    app: AppHandle,
    kind: String,
    suggested_name: String,
    data_base64: String,
) -> Result<Exported, CmdError> {
    let (ext, filter_label) = match kind.as_str() {
        "svg" => ("svg", "SVG 이미지"),
        "png" => ("png", "PNG 이미지"),
        "html" => ("html", "HTML 문서"),
        _ => return Err(CmdError::new("InvalidInput", "지원하지 않는 내보내기 형식입니다")),
    };
    let file_name = sanitize_suggested_name(&suggested_name, ext);
    tauri::async_runtime::spawn_blocking(move || {
        // Base64 디코딩과 형식 검증을 블로킹 풀에서 수행하고, 대화상자를 열기 전에 원본 Base64 문자열을 해제한다.
        let bytes = decode_base64(&data_base64)?;
        drop(data_base64);
        if ext == "png" {
            if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Err(CmdError::new("InvalidInput", "PNG 형식이 아닙니다"));
            }
        } else if ext == "svg" {
            let text = std::str::from_utf8(&bytes).map_err(|_| CmdError::new("InvalidInput", "SVG는 UTF-8이어야 합니다"))?;
            let trimmed = text.trim_start();
            if !(trimmed.starts_with("<svg") || trimmed.starts_with("<?xml")) {
                return Err(CmdError::new("InvalidInput", "SVG 형식이 아닙니다"));
            }
        } else if ext == "html" {
            let text = std::str::from_utf8(&bytes).map_err(|_| CmdError::new("InvalidInput", "HTML은 UTF-8이어야 합니다"))?;
            let trimmed = text.trim_start();
            if !(starts_with_ascii_ci(trimmed, "<!doctype html") || starts_with_ascii_ci(trimmed, "<html")) {
                return Err(CmdError::new("InvalidInput", "HTML 형식이 아닙니다"));
            }
            if contains_ascii_ci(trimmed, "<script")
                || contains_ascii_ci(trimmed, "mdlocal:")
                || contains_ascii_ci(trimmed, "mdlocal.localhost")
            {
                return Err(CmdError::new("InvalidInput", "허용되지 않는 요소가 포함된 HTML입니다"));
            }
        }
        let dest = app
            .dialog()
            .file()
            .add_filter(filter_label, &[ext])
            .set_file_name(&file_name)
            .blocking_save_file()
            .and_then(|p| p.into_path().ok())
            .ok_or_else(|| CmdError::new("Cancelled", "내보내기를 취소했습니다"))?;
        std::fs::write(&dest, &bytes).map_err(|_| CmdError::new("IoError", "파일 저장에 실패했습니다"))?;
        let saved_name = dest
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or(file_name);
        Ok(Exported { name: saved_name })
    })
    .await
    .map_err(|e| CmdError::new("IoError", e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let d = std::env::temp_dir().join(format!("mdv-export-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&d).unwrap();
            Self(d.canonicalize().unwrap())
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn base64_roundtrip_and_rejects_bad() {
        assert_eq!(encode_base64(b"Hello"), "SGVsbG8=");
        assert_eq!(encode_base64(b"ab"), "YWI=");
        assert_eq!(encode_base64(b"a"), "YQ==");
        assert_eq!(decode_base64("SGVsbG8=").unwrap(), b"Hello");
        assert_eq!(decode_base64("YWJj").unwrap(), b"abc");
        assert_eq!(decode_base64("YWI=\n").unwrap(), b"ab");
        assert!(decode_base64("").is_err());
        assert!(decode_base64("abc").is_err());
        assert!(decode_base64("!!!!").is_err());
    }

    #[test]
    fn png_roundtrip_decodes_to_rgba() {
        let mut png_bytes = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut png_bytes, 2, 1);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            let mut w = enc.write_header().unwrap();
            w.write_image_data(&[10, 20, 30, 255, 40, 50, 60, 128]).unwrap();
            w.finish().unwrap();
        }
        let (w, h, rgba) = decode_png_rgba(&png_bytes).unwrap();
        assert_eq!((w, h), (2, 1));
        assert_eq!(rgba, vec![10, 20, 30, 255, 40, 50, 60, 128]);
    }

    #[test]
    fn sanitize_suggested_name_strips_paths() {
        assert_eq!(sanitize_suggested_name("../../evil/out", "svg"), "out.svg");
        assert_eq!(sanitize_suggested_name("chart.png", "png"), "chart.png");
        assert_eq!(sanitize_suggested_name("", "html"), "document.html");
    }

    #[test]
    fn standalone_html_inlines_images_and_katex_fonts_and_strips_scripts_tokens_and_abs_paths() {
        let outer = TempDir::new();
        let ws = outer.0.join("ws");
        fs::create_dir_all(ws.join("images")).unwrap();
        fs::write(outer.0.join("secret.png"), b"\x89PNG\r\n\x1a\nsecret").unwrap();
        let png_bytes = b"\x89PNG\r\n\x1a\nfake-png-body";
        fs::write(ws.join("images/logo.png"), png_bytes).unwrap();
        let doc = ws.join("sample.md");
        fs::write(&doc, "# sample\n").unwrap();

        let grant = "secret-grant-token-123456";
        let root_str = ws.to_string_lossy().into_owned();
        let body = format!(
            concat!(
                "<h1 id=\"h-sample\" data-sourcepos=\"1:1-1:8\">샘플</h1>",
                "<script>alert(1)</script>",
                "<img data-mdv-img=\"images/logo.png\" alt=\"로고\" onerror=\"alert(1)\">",
                "<img data-mdv-img=\"../secret.png\" alt=\"루트밖\">",
                "<a href=\"javascript:alert(1)\" onclick=\"evil()\">bad</a>",
                "<a href=\"mdlocal://localhost/{grant}/images/logo.png\">leak1</a>",
                "<a href=\"file://{root_str}/sample.md\">leak2</a>",
                "<div class=\"mermaid-export\"><svg viewBox=\"0 0 10 10\"><rect width=\"10\" height=\"10\"/></svg></div>",
                "<span class=\"katex\"><span class=\"katex-html\">x</span></span>",
            ),
            grant = grant,
            root_str = root_str,
        );

        let ui_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../ui");
        let prepared = build_standalone_html_core(&ws, &doc, grant, "테스트 <문서>", &body, true, |p| {
            fs::read(ui_dir.join(p)).ok()
        })
        .unwrap();

        assert_eq!(prepared.embedded_images, 1);
        assert_eq!(prepared.skipped_images, 1, "루트 밖 이미지는 거부·제외되어야 함");

        let html = &prepared.html;
        let lower = html.to_ascii_lowercase();
        assert!(!lower.contains("<script"), "script 태그 금지");
        assert!(!lower.contains("onerror"), "이벤트 핸들러 금지");
        assert!(!lower.contains("onclick"), "이벤트 핸들러 금지");
        assert!(!lower.contains("javascript:"), "javascript URL 금지");
        assert!(!lower.contains("mdlocal"), "mdlocal 스킴 금지");
        assert!(!html.contains(grant), "grant 토큰 금지");
        assert!(!html.contains(&root_str), "절대 경로 금지");
        assert!(html.contains(&format!("data:image/png;base64,{}", encode_base64(png_bytes))), "로컬 PNG data URI 포함");
        assert!(html.contains("<svg viewBox=\"0 0 10 10\">"), "Mermaid SVG 포함");
        assert!(html.contains("data:font/woff2;base64,"), "KaTeX woff2 폰트 data URI 포함");
        assert!(!html.contains("url(fonts/"), "상대 폰트 URL이 남지 않아야 함");
        assert!(html.contains("<title>테스트 &lt;문서&gt;</title>"), "제목 이스케이프 확인");
    }
}
