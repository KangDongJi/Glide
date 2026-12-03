//! 원격 이미지 Rust 프록시 (SPEC §2.4, §13 #8 결정: 안 A).
//!
//! 사용자가 문서 배너에서 "원격 이미지 보기"를 누른 문서 세션에서만, Rust가 이미지를 받아
//! `mdlocal` 주소로 다시 제공한다. WebView는 외부로 직접 요청하지 않으므로 CSP(`img-src`)는 바뀌지 않는다.
//!
//! SSRF 방어 (SPEC §14.10 규칙을 MVP에 적용):
//! - 연결할 **모든 해석 주소**가 공인 주소일 때만 연결한다(루프백·사설·링크로컬·클라우드 메타데이터·
//!   CGNAT·멀티캐스트 등 차단). 해석 단계에서 검사하므로 DNS 재바인딩도 막는다.
//! - 리다이렉트는 직접 따라가며 매번 URL과 주소를 다시 검사한다(최대 3회).
//! - 시간 제한 10초, 크기 상한 10MB, 응답 본문의 **매직 바이트**로 이미지 종류를 판정(서버의 Content-Type은 믿지 않음).
//! - 쿠키·인증 헤더·Referer를 보내지 않는다(ureq 기본 동작 + 쿠키 기능 비활성). URL 안 사용자 정보는 거부.

use std::io::{self, Read};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs};
use std::time::Duration;

pub const MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
pub const MAX_URL_LEN: usize = 4096;
const MAX_REDIRECTS: u32 = 3;
const TIMEOUT: Duration = Duration::from_secs(10);
const BLOCKED_MARK: &str = "mdv-blocked-address";

#[derive(Debug, PartialEq, Eq)]
pub enum RemoteError {
    /// http/https가 아니거나, 사용자 정보가 있거나, 너무 긴 URL
    BadUrl,
    /// 공인 주소가 아닌 곳으로의 연결(SSRF 방어)
    Blocked,
    TooLarge,
    NotImage,
    TooManyRedirects,
    Http(u16),
    Network,
}

/// 공인 유니캐스트 주소인지. 아니면 연결하지 않는다.
pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => {
            // IPv4 매핑·호환 주소(::ffff:a.b.c.d, ::a.b.c.d)와 NAT64(64:ff9b::/96)는 안쪽 IPv4로 판정
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public_v4(v4);
            }
            let s = v6.segments();
            if s[0] == 0x0064 && s[1] == 0xff9b && s[2..6] == [0, 0, 0, 0] {
                return is_public_v4(Ipv4Addr::new((s[6] >> 8) as u8, s[6] as u8, (s[7] >> 8) as u8, s[7] as u8));
            }
            if s[..6] == [0, 0, 0, 0, 0, 0] {
                // ::, ::1, ::a.b.c.d (IPv4 호환, 폐기됨)
                return false;
            }
            let first = s[0];
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (first & 0xfe00) == 0xfc00 // fc00::/7 고유 로컬
                || (first & 0xffc0) == 0xfe80 // fe80::/10 링크 로컬
                || (first & 0xffc0) == 0xfec0 // fec0::/10 사이트 로컬(폐기)
                || first == 0x2001 && s[1] == 0x0db8 // 2001:db8::/32 문서용
                || first == 0x0100 && s[1..4] == [0, 0, 0]) // 100::/64 폐기 접두사
        }
    }
}

fn is_public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_private()            // 10/8, 172.16/12, 192.168/16
        || ip.is_loopback()      // 127/8
        || ip.is_link_local()    // 169.254/16 (클라우드 메타데이터 169.254.169.254 포함)
        || ip.is_unspecified()   // 0.0.0.0
        || ip.is_broadcast()
        || ip.is_multicast()     // 224/4
        || ip.is_documentation()
        || a == 0                // 0/8
        || (a == 100 && (64..=127).contains(&b)) // 100.64/10 CGNAT
        || (a == 192 && b == 0 && c == 0)        // 192.0.0/24
        || (a == 198 && (b == 18 || b == 19))    // 198.18/15 벤치마크
        || a >= 240) // 240/4 예약
}

/// ureq가 모든 연결에서 부르는 주소 해석기. 해석된 주소 중 하나라도 공인 주소가 아니면 거부한다.
fn checked_resolve(netloc: &str) -> io::Result<Vec<SocketAddr>> {
    let addrs: Vec<SocketAddr> = netloc.to_socket_addrs()?.collect();
    if addrs.is_empty() || addrs.iter().any(|a| !is_public_ip(a.ip())) {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, BLOCKED_MARK));
    }
    Ok(addrs)
}

/// http/https, 호스트 있음, 사용자 정보 없음, 길이 제한.
pub fn validate_url(raw: &str) -> Result<url::Url, RemoteError> {
    if raw.len() > MAX_URL_LEN {
        return Err(RemoteError::BadUrl);
    }
    let u = url::Url::parse(raw).map_err(|_| RemoteError::BadUrl)?;
    if !matches!(u.scheme(), "http" | "https") || u.host_str().is_none_or(str::is_empty) {
        return Err(RemoteError::BadUrl);
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err(RemoteError::BadUrl);
    }
    Ok(u)
}

/// 응답 본문의 매직 바이트로 이미지 MIME을 정한다. 이미지가 아니면 None.
pub fn sniff_image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" && matches!(&bytes[8..12], b"avif" | b"avis") {
        return Some("image/avif");
    }
    if bytes.starts_with(b"BM") && bytes.len() > 26 {
        return Some("image/bmp");
    }
    if bytes.starts_with(&[0, 0, 1, 0]) && bytes.len() > 6 {
        return Some("image/x-icon");
    }
    if looks_like_svg(bytes) {
        return Some("image/svg+xml");
    }
    None
}

fn looks_like_svg(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(4096)];
    let Ok(mut s) = std::str::from_utf8(head).or_else(|e| std::str::from_utf8(&head[..e.valid_up_to()])) else {
        return false;
    };
    s = s.trim_start_matches('\u{feff}');
    loop {
        s = s.trim_start();
        if let Some(rest) = s.strip_prefix("<?xml") {
            let Some(end) = rest.find("?>") else { return false };
            s = &rest[end + 2..];
        } else if let Some(rest) = s.strip_prefix("<!--") {
            let Some(end) = rest.find("-->") else { return false };
            s = &rest[end + 3..];
        } else if s.len() >= 9 && s[..9].eq_ignore_ascii_case("<!doctype") {
            let Some(end) = s.find('>') else { return false };
            s = &s[end + 1..];
        } else {
            break;
        }
    }
    s.starts_with("<svg")
}

/// 원격 이미지를 받아 (MIME, 바이트)를 돌려준다. 네트워크를 쓰므로 블로킹 스레드에서 호출한다.
pub fn fetch_image(raw: &str) -> Result<(&'static str, Vec<u8>), RemoteError> {
    static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
    let agent = AGENT.get_or_init(|| {
        ureq::AgentBuilder::new()
            .resolver(checked_resolve)
            .redirects(0)
            .timeout(TIMEOUT)
            .user_agent("md-viewer")
            .build()
    });
    let mut current = validate_url(raw)?;
    for _ in 0..=MAX_REDIRECTS {
        let result = agent.get(current.as_str()).set("Accept", "image/*").call();
        let resp = match result {
            Ok(r) => r,
            Err(ureq::Error::Status(code, r)) if (300..400).contains(&code) => r,
            Err(ureq::Error::Status(code, _)) => return Err(RemoteError::Http(code)),
            Err(ureq::Error::Transport(t)) => {
                return Err(if format!("{t}").contains(BLOCKED_MARK) { RemoteError::Blocked } else { RemoteError::Network });
            }
        };
        let status = resp.status();
        if (300..400).contains(&status) {
            let loc = resp.header("Location").ok_or(RemoteError::Http(status))?;
            // 다음 주소도 처음과 같은 검사를 받는다(스킴·사용자 정보, 연결 시 주소 검사)
            let next = current.join(loc).map_err(|_| RemoteError::BadUrl)?;
            current = validate_url(next.as_str())?;
            continue;
        }
        if !(200..300).contains(&status) {
            return Err(RemoteError::Http(status));
        }
        if resp.header("Content-Length").and_then(|v| v.parse::<u64>().ok()).is_some_and(|n| n > MAX_IMAGE_BYTES) {
            return Err(RemoteError::TooLarge);
        }
        let mut body = Vec::new();
        resp.into_reader()
            .take(MAX_IMAGE_BYTES + 1)
            .read_to_end(&mut body)
            .map_err(|_| RemoteError::Network)?;
        if body.len() as u64 > MAX_IMAGE_BYTES {
            return Err(RemoteError::TooLarge);
        }
        let mime = sniff_image(&body).ok_or(RemoteError::NotImage)?;
        return Ok((mime, body));
    }
    Err(RemoteError::TooManyRedirects)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_non_public_addresses() {
        for s in [
            "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.10", "169.254.169.254",
            "0.0.0.0", "100.64.0.1", "100.127.255.255", "192.0.0.8", "198.18.0.1", "224.0.0.1",
            "240.0.0.1", "255.255.255.255", "192.0.2.1",
            "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1", "2001:db8::1",
            "::ffff:127.0.0.1", "::ffff:169.254.169.254", "64:ff9b::a9fe:a9fe", "::7f00:1",
        ] {
            let ip: IpAddr = s.parse().unwrap();
            assert!(!is_public_ip(ip), "공인 주소로 오판: {s}");
        }
        for s in ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"] {
            let ip: IpAddr = s.parse().unwrap();
            assert!(is_public_ip(ip), "비공인으로 오판: {s}");
        }
    }

    #[test]
    fn resolver_rejects_private_and_literal_hosts() {
        for netloc in ["127.0.0.1:80", "localhost:80", "[::1]:443", "169.254.169.254:80", "10.0.0.1:443"] {
            let err = checked_resolve(netloc).unwrap_err();
            assert_eq!(err.to_string(), BLOCKED_MARK, "{netloc}");
        }
    }

    #[test]
    fn fetch_refuses_loopback_server_before_any_request() {
        // 실제로 듣는 로컬 서버가 있어도 연결 자체를 하지 않는다 (SSRF)
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        assert_eq!(fetch_image(&format!("http://127.0.0.1:{port}/a.png")), Err(RemoteError::Blocked));
        assert_eq!(fetch_image(&format!("http://localhost:{port}/a.png")), Err(RemoteError::Blocked));
        assert!(listener.accept().is_err(), "차단된 주소로 연결이 들어옴");
    }

    #[test]
    fn validate_url_rules() {
        assert!(validate_url("https://example.com/a.png").is_ok());
        assert!(validate_url("http://example.com/a.png").is_ok());
        for bad in ["file:///etc/passwd", "ftp://example.com/a.png", "javascript:alert(1)", "https://user:pw@example.com/a.png",
                    "https://user@example.com/a.png", "data:image/png;base64,AAAA", "not a url"] {
            assert_eq!(validate_url(bad).unwrap_err(), RemoteError::BadUrl, "{bad}");
        }
        assert_eq!(validate_url(&format!("https://example.com/{}", "a".repeat(MAX_URL_LEN))).unwrap_err(), RemoteError::BadUrl);
    }

    /// 네트워크가 필요해 기본 실행에서 제외: `cargo test remote -- --ignored`
    #[test]
    #[ignore]
    fn live_fetch_public_png_and_reject_html() {
        let (mime, bytes) = fetch_image("https://www.rust-lang.org/logos/rust-logo-512x512.png").expect("공인 PNG");
        assert_eq!(mime, "image/png");
        assert!(bytes.len() > 1000);
        assert_eq!(fetch_image("https://www.rust-lang.org/").unwrap_err(), RemoteError::NotImage, "HTML은 이미지로 넘기지 않음");
    }

    #[test]
    fn sniff_by_magic_bytes_not_content_type() {
        assert_eq!(sniff_image(b"\x89PNG\r\n\x1a\nrest"), Some("image/png"));
        assert_eq!(sniff_image(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("image/jpeg"));
        assert_eq!(sniff_image(b"GIF89a...."), Some("image/gif"));
        assert_eq!(sniff_image(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(sniff_image(b"\xef\xbb\xbf<?xml version=\"1.0\"?>\n<!-- c --><!DOCTYPE svg>\n<svg xmlns=\"x\"/>"), Some("image/svg+xml"));
        assert_eq!(sniff_image(b"<html><script>alert(1)</script>"), None);
        assert_eq!(sniff_image(b"{\"json\":true}"), None);
        assert_eq!(sniff_image(b""), None);
    }
}
