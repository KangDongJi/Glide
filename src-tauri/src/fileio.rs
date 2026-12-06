//! 인코딩·개행·BOM을 보존하는 읽기 (SPEC §6.3). 쓰기는 save 모듈에서 처리한다.
//!
//! 판정 순서: BOM → 엄격한 UTF-8 → CP949(오류 없을 때만, "추정") → 읽기 전용.
//! 편집·렌더링용 텍스트는 개행을 LF로 정규화하고, 원래 개행 정보는 따로 보존한다.

use serde::Serialize;
use std::path::Path;
use std::time::Duration;

/// 이보다 큰 문서는 열지 않는다 (렌더링·DOM 비용).
pub const MAX_DOC_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum TextEncoding {
    #[serde(rename = "UTF-8")]
    Utf8,
    #[serde(rename = "UTF-16LE")]
    Utf16Le,
    #[serde(rename = "UTF-16BE")]
    Utf16Be,
    /// UTF-8이 아니고 CP949로 오류 없이 디코딩됨 (확정이 아니라 추정)
    #[serde(rename = "CP949")]
    Cp949,
    /// 어떤 인코딩으로도 오류 없이 읽지 못함 (대체 문자로 표시, 읽기 전용)
    #[serde(rename = "unknown")]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Eol {
    #[serde(rename = "LF")]
    Lf,
    #[serde(rename = "CRLF")]
    Crlf,
    #[serde(rename = "mixed")]
    Mixed,
    /// 개행이 없는 한 줄 문서
    #[serde(rename = "none")]
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextInfo {
    pub encoding: TextEncoding,
    pub bom: bool,
    pub eol: Eol,
    pub trailing_newline: bool,
    /// Some이면 읽기 전용 (사유)
    pub read_only: Option<String>,
}

pub struct Decoded {
    /// LF로 정규화한 텍스트
    pub text: String,
    pub info: TextInfo,
}

pub fn decode(bytes: &[u8]) -> Decoded {
    let (raw, encoding, bom, read_only): (String, TextEncoding, bool, Option<String>) =
        if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
            match std::str::from_utf8(rest) {
                Ok(s) => (s.to_owned(), TextEncoding::Utf8, true, None),
                Err(_) => (
                    String::from_utf8_lossy(rest).into_owned(),
                    TextEncoding::Unknown,
                    true,
                    Some("UTF-8 BOM이 있지만 잘못된 바이트가 있습니다".into()),
                ),
            }
        } else if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
            utf16(encoding_rs::UTF_16LE, rest, TextEncoding::Utf16Le)
        } else if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
            utf16(encoding_rs::UTF_16BE, rest, TextEncoding::Utf16Be)
        } else if let Ok(s) = std::str::from_utf8(bytes) {
            (s.to_owned(), TextEncoding::Utf8, false, None)
        } else if let Some(s) = encoding_rs::EUC_KR.decode_without_bom_handling_and_without_replacement(bytes) {
            // WHATWG "EUC-KR"은 CP949(UHC) 상위 호환
            (s.into_owned(), TextEncoding::Cp949, false, None)
        } else {
            (
                String::from_utf8_lossy(bytes).into_owned(),
                TextEncoding::Unknown,
                false,
                Some("인코딩을 판별할 수 없습니다 (UTF-8·CP949 아님)".into()),
            )
        };

    let (eol, trailing_newline) = detect_eol_bytes(raw.as_bytes());
    let text = normalize_eol(raw);
    Decoded { text, info: TextInfo { encoding, bom, eol, trailing_newline, read_only } }
}

/// 소유한 바이트 버퍼를 디코딩한다. BOM 없는 UTF-8·LF 문서는 버퍼를 복사 없이 그대로 `String`으로 전환한다.
pub fn decode_owned(bytes: Vec<u8>) -> Decoded {
    if !bytes.starts_with(&[0xEF, 0xBB, 0xBF])
        && !bytes.starts_with(&[0xFF, 0xFE])
        && !bytes.starts_with(&[0xFE, 0xFF])
    {
        match String::from_utf8(bytes) {
            Ok(raw) => {
                let (eol, trailing_newline) = detect_eol_bytes(raw.as_bytes());
                let text = normalize_eol(raw);
                return Decoded {
                    text,
                    info: TextInfo {
                        encoding: TextEncoding::Utf8,
                        bom: false,
                        eol,
                        trailing_newline,
                        read_only: None,
                    },
                };
            }
            Err(err) => return decode(err.as_bytes()),
        }
    }
    decode(&bytes)
}

fn normalize_eol(raw: String) -> String {
    if raw.contains('\r') {
        let step = raw.replace("\r\n", "\n");
        if step.contains('\r') { step.replace('\r', "\n") } else { step }
    } else {
        raw
    }
}

fn utf16(
    enc: &'static encoding_rs::Encoding,
    rest: &[u8],
    tag: TextEncoding,
) -> (String, TextEncoding, bool, Option<String>) {
    // UTF-16은 encoding_rs로 다시 쓸 수 없으므로 편집하지 않는다 (SPEC §6.3)
    let note = Some("UTF-16 문서는 읽기 전용입니다 (편집하려면 UTF-8로 변환)".to_string());
    match enc.decode_without_bom_handling_and_without_replacement(rest) {
        Some(s) => (s.into_owned(), tag, true, note),
        None => (
            enc.decode_without_bom_handling(rest).0.into_owned(),
            TextEncoding::Unknown,
            true,
            Some("UTF-16 BOM이 있지만 잘못된 바이트가 있습니다".into()),
        ),
    }
}

/// UTF-8·CP949 바이트열에서 개행 형식과 끝 개행 여부를 추가 할당 없이 판별한다.
/// (`\r`=0x0D, `\n`=0x0A는 UTF-8·CP949 다중 바이트 문자의 후속 바이트로 나타나지 않는다.)
pub(crate) fn detect_eol_bytes(b: &[u8]) -> (Eol, bool) {
    let (mut crlf, mut lf, mut cr) = (0usize, 0usize, 0usize);
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'\r' if b.get(i + 1) == Some(&b'\n') => {
                crlf += 1;
                i += 1;
            }
            b'\r' => cr += 1,
            b'\n' => lf += 1,
            _ => {}
        }
        i += 1;
    }
    let eol = match (crlf > 0, lf > 0 || cr > 0) {
        (false, false) => Eol::None,
        (true, false) => Eol::Crlf,
        (false, true) if cr == 0 => Eol::Lf,
        _ => Eol::Mixed,
    };
    let trailing = matches!(b.last(), Some(b'\n' | b'\r'));
    (eol, trailing)
}

/// 감시 이벤트 뒤 "완성된" 파일을 읽는다 (SPEC §6.2).
/// 읽는 동안 크기·수정 시각이 바뀌면 100ms 간격으로 다시 읽는다. 끝까지 불안정하면 None.
pub fn read_stable(path: &Path, attempts: u32) -> std::io::Result<Option<Vec<u8>>> {
    for i in 0..attempts {
        if i > 0 {
            std::thread::sleep(Duration::from_millis(100));
        }
        let before = match std::fs::metadata(path) {
            Ok(m) => m,
            // 원자적 교체 중 잠시 없는 상태일 수 있다
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && i + 1 < attempts => continue,
            Err(e) => return Err(e),
        };
        if before.len() > MAX_DOC_BYTES {
            return Err(std::io::Error::other("문서가 너무 큽니다 (32MB 초과)"));
        }
        let bytes = match std::fs::read(path) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && i + 1 < attempts => continue,
            Err(e) => return Err(e),
        };
        let after = std::fs::metadata(path)?;
        if before.len() == after.len()
            && after.len() == bytes.len() as u64
            && before.modified().ok() == after.modified().ok()
        {
            return Ok(Some(bytes));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_plain_and_bom() {
        let d = decode("# 제목\n본문\n".as_bytes());
        assert_eq!(d.info.encoding, TextEncoding::Utf8);
        assert!(!d.info.bom);
        assert_eq!(d.info.eol, Eol::Lf);
        assert!(d.info.trailing_newline);

        let mut b = vec![0xEF, 0xBB, 0xBF];
        b.extend_from_slice("# 제목\r\n본문".as_bytes());
        let d = decode(&b);
        assert_eq!(d.info.encoding, TextEncoding::Utf8);
        assert!(d.info.bom);
        assert_eq!(d.info.eol, Eol::Crlf);
        assert!(!d.info.trailing_newline);
        assert_eq!(d.text, "# 제목\n본문");
        assert!(d.info.read_only.is_none());
    }

    #[test]
    fn cp949_is_guessed_not_confirmed() {
        let (bytes, _, had_errors) = encoding_rs::EUC_KR.encode("# 한글 문서\r\n똠방각하\r\n");
        assert!(!had_errors);
        let d = decode(&bytes);
        assert_eq!(d.info.encoding, TextEncoding::Cp949);
        assert_eq!(d.info.eol, Eol::Crlf);
        assert_eq!(d.text, "# 한글 문서\n똠방각하\n");
        assert!(d.info.read_only.is_none());
    }

    #[test]
    fn utf16_is_read_only() {
        let mut b = vec![0xFF, 0xFE];
        for u in "# hi\n".encode_utf16() {
            b.extend_from_slice(&u.to_le_bytes());
        }
        let d = decode(&b);
        assert_eq!(d.info.encoding, TextEncoding::Utf16Le);
        assert_eq!(d.text, "# hi\n");
        assert!(d.info.read_only.is_some());
    }

    #[test]
    fn mixed_eol_and_garbage() {
        assert_eq!(decode(b"a\r\nb\nc").info.eol, Eol::Mixed);
        assert_eq!(decode(b"one line").info.eol, Eol::None);
        // 0x80 단독, 0xFF 등: UTF-8도 CP949도 아님
        let d = decode(&[0x23, 0x20, 0xFF, 0xFF, 0x80, 0x0A]);
        assert_eq!(d.info.encoding, TextEncoding::Unknown);
        assert!(d.info.read_only.is_some());
    }
}
