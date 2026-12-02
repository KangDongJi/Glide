//! 다이어그램 내보내기(`export_file`)와 PNG 클립보드 복사(`copy_png`) (SPEC §2.5, §4.4).

use crate::commands::CmdError;
use serde::Serialize;
use std::borrow::Cow;
use std::io::Cursor;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

const MAX_EXPORT_BYTES: usize = 50 * 1024 * 1024;
const MAX_PNG_DIM: u32 = 8192;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exported {
    name: String,
}

/// 표준 Base64(RFC 4648) 디코더 (외부 크레이트 추가 없이 50MB 상한 적용).
pub fn decode_base64(input: &str) -> Result<Vec<u8>, CmdError> {
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if clean.is_empty() || clean.len() % 4 != 0 {
        return Err(CmdError::new("InvalidInput", "잘못된 Base64 데이터입니다"));
    }
    let estimated = (clean.len() / 4) * 3;
    if estimated > MAX_EXPORT_BYTES + 3 {
        return Err(CmdError::new("TooLarge", "데이터가 50MB를 넘습니다"));
    }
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
    let mut out = Vec::with_capacity(estimated);
    for (idx, chunk) in clean.chunks_exact(4).enumerate() {
        let is_last = (idx + 1) * 4 == clean.len();
        let a = val(chunk[0]).ok_or_else(|| CmdError::new("InvalidInput", "잘못된 Base64 문자"))?;
        let b = val(chunk[1]).ok_or_else(|| CmdError::new("InvalidInput", "잘못된 Base64 문자"))?;
        let pad2 = chunk[2] == b'=';
        let pad3 = chunk[3] == b'=';
        if (pad2 || pad3) && !is_last {
            return Err(CmdError::new("InvalidInput", "잘못된 Base64 패딩"));
        }
        if pad2 && !pad3 {
            return Err(CmdError::new("InvalidInput", "잘못된 Base64 패딩"));
        }
        out.push((a << 2) | (b >> 4));
        if !pad2 {
            let c = val(chunk[2]).ok_or_else(|| CmdError::new("InvalidInput", "잘못된 Base64 문자"))?;
            out.push((b << 4) | (c >> 2));
            if !pad3 {
                let d = val(chunk[3]).ok_or_else(|| CmdError::new("InvalidInput", "잘못된 Base64 문자"))?;
                out.push((c << 6) | d);
            }
        }
    }
    if out.len() > MAX_EXPORT_BYTES {
        return Err(CmdError::new("TooLarge", "데이터가 50MB를 넘습니다"));
    }
    Ok(out)
}

/// PNG 바이트를 RGBA8 픽셀 버퍼로 디코드한다.
pub fn decode_png_rgba(bytes: &[u8]) -> Result<(usize, usize, Vec<u8>), CmdError> {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(CmdError::new("InvalidInput", "PNG 형식이 아닙니다"));
    }
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16 | png::Transformations::ALPHA);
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
    let raw = &buf[..out_info.buffer_size()];
    let rgba = match out_info.color_type {
        png::ColorType::Rgba => raw.to_vec(),
        png::ColorType::Rgb => {
            let mut v = Vec::with_capacity((w as usize) * (h as usize) * 4);
            for px in raw.chunks_exact(3) {
                v.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
            v
        }
        png::ColorType::GrayscaleAlpha => {
            let mut v = Vec::with_capacity((w as usize) * (h as usize) * 4);
            for px in raw.chunks_exact(2) {
                v.extend_from_slice(&[px[0], px[0], px[0], px[1]]);
            }
            v
        }
        png::ColorType::Grayscale => {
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
    let base = std::path::Path::new(suggested)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let cleaned: String = base
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '\0') && !c.is_control())
        .take(80)
        .collect();
    if cleaned.is_empty() {
        return format!("diagram.{ext}");
    }
    if cleaned.to_ascii_lowercase().ends_with(&format!(".{ext}")) {
        cleaned
    } else {
        format!("{cleaned}.{ext}")
    }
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

/// 사용자 저장 대화상자를 거쳐 SVG 또는 PNG를 내보낸다 (SPEC §2.5, §2.6.3).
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
        _ => return Err(CmdError::new("InvalidInput", "지원하지 않는 내보내기 형식입니다")),
    };
    let bytes = decode_base64(&data_base64)?;
    if ext == "png" {
        if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err(CmdError::new("InvalidInput", "PNG 형식이 아닙니다"));
        }
    } else {
        let text = std::str::from_utf8(&bytes).map_err(|_| CmdError::new("InvalidInput", "SVG는 UTF-8이어야 합니다"))?;
        let trimmed = text.trim_start();
        if !(trimmed.starts_with("<svg") || trimmed.starts_with("<?xml")) {
            return Err(CmdError::new("InvalidInput", "SVG 형식이 아닙니다"));
        }
    }
    let file_name = sanitize_suggested_name(&suggested_name, ext);
    tauri::async_runtime::spawn_blocking(move || {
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

    #[test]
    fn base64_decodes_valid_and_rejects_bad() {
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
        assert_eq!(sanitize_suggested_name("", "png"), "diagram.png");
    }
}
