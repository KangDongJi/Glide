//! 원본 형식 보존, 교체 직전 재검사, 복구 사본 (SPEC §6.1, §6.3).

use crate::commands::CmdError;
use crate::fileio::{self, Eol, TextEncoding, TextInfo};
use crate::paths;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub(crate) type Result<T> = std::result::Result<T, CmdError>;

impl From<io::Error> for CmdError {
    fn from(e: io::Error) -> Self { Self::new("IoError", e.to_string()) }
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    pub utf8: bool,
    pub eol: Option<String>,
}

pub fn encode(text: &str, info: &TextInfo, options: &Options) -> Result<Vec<u8>> {
    if info.read_only.is_some() && !(options.utf8 && matches!(info.encoding, TextEncoding::Utf16Le | TextEncoding::Utf16Be)) {
        return Err(CmdError::new("ReadOnly", "읽기 전용 문서입니다"));
    }
    let crlf = match info.eol {
        Eol::Mixed => match options.eol.as_deref() {
            Some("CRLF") => true,
            Some("LF") => false,
            _ => return Err(CmdError::new("MixedEol", "저장할 때 사용할 개행을 선택하세요")),
        },
        eol => eol == Eol::Crlf,
    };
    let raw = if crlf {
        std::borrow::Cow::Owned(text.replace('\n', "\r\n"))
    } else {
        std::borrow::Cow::Borrowed(text)
    };
    if info.encoding == TextEncoding::Cp949 && !options.utf8 {
        let (bytes, _, errors) = encoding_rs::EUC_KR.encode(&raw);
        if errors {
            let mut chars = std::collections::BTreeSet::new();
            for c in raw.chars().filter(|c| !c.is_ascii()) {
                if encoding_rs::EUC_KR.encode(c.encode_utf8(&mut [0; 4])).2 { chars.insert(c); }
            }
            return Err(CmdError::new("EncodingUnrepresentable", format!("CP949로 표현할 수 없는 문자: {}", chars.into_iter().collect::<String>())));
        }
        return Ok(bytes.into_owned());
    }
    let has_bom = info.bom && info.encoding == TextEncoding::Utf8;
    let mut bytes = Vec::with_capacity(raw.len() + if has_bom { 3 } else { 0 });
    if has_bom { bytes.extend_from_slice(b"\xef\xbb\xbf"); }
    bytes.extend_from_slice(raw.as_bytes());
    Ok(bytes)
}

pub fn disk_bytes(root: &Path, path: &Path) -> Result<Vec<u8>> {
    let path = paths::session_file(root, path)?;
    fileio::read_stable(&path, 4)?.ok_or_else(|| CmdError::new("IoError", "파일이 계속 바뀌고 있습니다"))
}

pub fn check_hash(root: &Path, path: &Path, expected: &str) -> Result<Vec<u8>> {
    let bytes = disk_bytes(root, path)?;
    if blake3::hash(&bytes).to_hex().as_str() != expected {
        return Err(CmdError::new("ConflictDisk", "디스크의 문서가 변경되었습니다"));
    }
    Ok(bytes)
}

/// 복구 사본 메타데이터. 전체 파일 경로는 WebView에 노출하지 않는다 (SPEC §2.5, §6.1.2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryItem {
    /// `<날짜>/<파일명>` 상대 식별자 (`reveal_recovery` 명령에 전달)
    pub id: String,
    pub name: String,
    pub date: String,
}

/// 변경 없는 문서의 원본 바이트는 재인코딩하지 않는다.
/// 단, `must_write`(충돌 뒤 내 변경 유지)이거나 세션 형식(`doc.info`)과 디스크 형식(`doc.disk_info`)이 다르면
/// 정규화 텍스트가 같더라도 실제 디스크 교체를 수행한다 (SPEC §6.3).
pub fn persist(
    root: &Path, doc: &crate::state::DocSession, base: &str, text: &str,
    options: &Options, checkpoint: impl Fn(u8),
) -> Result<(String, TextInfo, Option<usize>)> {
    if !doc.must_write
        && text == &*doc.text
        && doc.info == doc.disk_info
        && !options.utf8
        && options.eol.is_none()
    {
        check_hash(root, &doc.path, base)?;
        return Ok((base.to_owned(), doc.info.clone(), None));
    }
    let bytes = encode(text, &doc.info, options)?;
    replace(root, &doc.path, base, &bytes, checkpoint)?;
    // 저장 직후 바이트 전체를 다시 String으로 디코딩하지 않고 인코딩·BOM·개행 정보만 직접 산출한다.
    let cp949 = doc.info.encoding == TextEncoding::Cp949 && !options.utf8;
    let bom = !cp949 && bytes.starts_with(&[0xEF, 0xBB, 0xBF]);
    let (eol, trailing_newline) = fileio::detect_eol_bytes(&bytes);
    let info = TextInfo {
        encoding: if cp949 { TextEncoding::Cp949 } else { TextEncoding::Utf8 },
        bom,
        eol,
        trailing_newline,
        read_only: None,
    };
    Ok((blake3::hash(&bytes).to_hex().to_string(), info, Some(bytes.len())))
}

/// 반드시 방금 배타 생성한 파일만 실패 시 정리한다.
pub fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)] {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    let result = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    if result.is_err() { let _ = fs::remove_file(path); }
    result
}

pub fn replace(
    root: &Path, path: &Path, base: &str, bytes: &[u8], checkpoint: impl Fn(u8),
) -> Result<()> {
    checkpoint(3);
    check_hash(root, path, base)?;
    let permissions = fs::metadata(path)?.permissions();
    if permissions.readonly() { return Err(CmdError::new("ReadOnly", "파일에 쓰기 권한이 없습니다")); }
    if bytes.len() as u64 > fileio::MAX_DOC_BYTES { return Err(CmdError::new("TooLarge", "문서가 32MB를 넘습니다")); }
    // 원본 파일명 길이와 무관하게 255바이트 한도를 넘지 않도록 고정 길이 임시 이름을 쓴다 (SPEC §6.1.1).
    let tmp = temp_path(path);
    write_new(&tmp, bytes)?;
    let result = (|| {
        fs::set_permissions(&tmp, permissions)?;
        checkpoint(5);
        check_hash(root, path, base)?;
        #[cfg(not(windows))]
        fs::rename(&tmp, path)?;
        #[cfg(windows)]
        replace_windows(root, path, base, &tmp)?;
        Ok(())
    })();
    if result.as_ref().is_err_and(|e: &CmdError| e.code != "ReplacePartial") {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[cfg(windows)]
fn replace_windows(root: &Path, path: &Path, base: &str, tmp: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;
    let backup = tmp.with_extension("bak");
    let wide = |p: &Path| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
    let (dest, src, bak) = (wide(path), wide(tmp), wide(&backup));
    for attempt in 0..=3 {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            check_hash(root, path, base)?;
        }
        // 세 버퍼는 호출이 끝날 때까지 살아 있는 NUL 종단 UTF-16 경로다.
        if unsafe { ReplaceFileW(dest.as_ptr(), src.as_ptr(), bak.as_ptr(), 0, std::ptr::null(), std::ptr::null()) } != 0 {
            let _ = fs::remove_file(&backup);
            return Ok(());
        }
        let e = io::Error::last_os_error();
        if backup.exists() || !path.exists() || !tmp.exists() {
            // 부분 실패라면 유일한 사본을 삭제하지 않는다. 원본 이름이 사라졌을 때만
            // 원본 해시와 일치하는 사본을 배타적으로 다시 연결한다.
            if !path.exists() {
                for candidate in [&backup, tmp] {
                    if fs::read(candidate).is_ok_and(|b| blake3::hash(&b).to_hex().as_str() == base) {
                        if fs::hard_link(candidate, path).is_ok() { break; }
                    }
                }
            }
            eprintln!(
                "[md-viewer] ReplaceFileW 부분 실패: {e} | 원본={} | 임시={} | 백업={}",
                path.display(), tmp.display(), backup.display()
            );
            return Err(CmdError::new(
                "ReplacePartial",
                "파일 교체 중 일부 실패가 발생해 임시·백업 사본을 보존했습니다. 문서를 닫기 전에 폴더를 확인하세요",
            ));
        }
        if attempt == 3 || !matches!(e.raw_os_error(), Some(32 | 33)) {
            return Err(e.into());
        }
    }
    unreachable!()
}

/// 복구 사본 파일명 stem의 UTF-8 바이트 상한 (`-{doc_id}-{n}.md`를 붙여도 255바이트 이하).
const RECOVERY_STEM_MAX_BYTES: usize = 100;

fn temp_path(path: &Path) -> PathBuf {
    path.with_file_name(format!(".mdv-{}.tmp", uuid::Uuid::new_v4()))
}

/// UTF-8 문자 경계를 지키면서 `max_bytes` 이하의 접두사를 반환한다.
fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

pub fn recovery(data_dir: &Path, path: &Path, doc_id: u64, text: &str) -> Result<RecoveryItem> {
    let date = chrono::Local::now().format("%Y-%m-%d").to_string();
    let dir = data_dir.join("recovery").join(&date);
    fs::create_dir_all(&dir)?;
    let raw_stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let stem = truncate_utf8_bytes(&raw_stem, RECOVERY_STEM_MAX_BYTES);
    // 다시 실행해도 이전 복구 사본을 덮어쓰지 않는다.
    for n in 0.. {
        let suffix = if n == 0 { String::new() } else { format!("-{n}") };
        let name = format!("{stem}-{doc_id}{suffix}.md");
        let target = dir.join(&name);
        match write_new(&target, text.as_bytes()) {
            Ok(()) => {
                let id = format!("{date}/{name}");
                return Ok(RecoveryItem { id, name, date });
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    unreachable!()
}

pub fn recovery_list(data_dir: &Path) -> Vec<RecoveryItem> {
    let rec_root = data_dir.join("recovery");
    let mut entries: Vec<(String, String)> = fs::read_dir(&rec_root).into_iter().flatten().flatten()
        .filter(|d| d.file_type().is_ok_and(|t| t.is_dir()))
        .flat_map(|d| {
            let date = d.file_name().to_string_lossy().into_owned();
            fs::read_dir(d.path()).into_iter().flatten().flatten()
                .filter(|f| f.file_type().is_ok_and(|t| t.is_file()) && paths::is_markdown(&f.path()))
                .map(move |f| (date.clone(), f.file_name().to_string_lossy().into_owned()))
        })
        .collect();
    entries.sort_by(|a, b| b.cmp(a));
    entries
        .into_iter()
        .map(|(date, name)| RecoveryItem { id: format!("{date}/{name}"), name, date })
        .collect()
}

/// 복구 식별자(`<날짜>/<파일명>`)를 `data_dir/recovery` 안의 실제 파일 경로로 안전하게 해석한다.
pub fn resolve_recovery_path(data_dir: &Path, id: &str) -> Result<PathBuf> {
    let rel = Path::new(id);
    let parts: Vec<_> = rel.components().collect();
    if parts.len() != 2 || !parts.iter().all(|c| matches!(c, std::path::Component::Normal(_))) {
        return Err(CmdError::new("PathDenied", "허용되지 않은 복구 사본 식별자입니다"));
    }
    let rec_root = data_dir
        .join("recovery")
        .canonicalize()
        .map_err(|_| CmdError::new("NotFound", "복구 폴더를 찾을 수 없습니다"))?;
    let resolved = paths::resolve_existing(&rec_root, &rec_root, id).map_err(|e| match e {
        paths::PathDenied::NotFound => CmdError::new("NotFound", "복구 사본을 찾을 수 없습니다"),
        _ => CmdError::new("PathDenied", "허용되지 않은 복구 사본 식별자입니다"),
    })?;
    if !paths::is_markdown(&resolved) {
        return Err(CmdError::new("PathDenied", "허용되지 않은 복구 사본 형식입니다"));
    }
    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Workspace(PathBuf);
    impl Workspace {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("mdv-save-{}",uuid::Uuid::new_v4()));
            fs::create_dir(&dir).unwrap();
            Self(dir.canonicalize().unwrap())
        }
    }
    impl Drop for Workspace {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }
    #[test]
    fn unchanged_documents_skip_replacement_and_keep_original_bytes() {
        let ws = Workspace::new();
        let path = ws.0.join("문서.md");
        let cp = encoding_rs::EUC_KR.encode("한글\r\n").0;
        for bytes in [b"abc\n".as_slice(), b"\xef\xbb\xbfabc", b"a\r\nb", &cp, b"a\nb\r\nc", b"\xff\xfeA\0"] {
            fs::write(&path, bytes).unwrap();
            let hash = blake3::hash(bytes).to_hex().to_string();
            let decoded = fileio::decode(bytes);
            let mut state = crate::state::Inner::default();
            let id = state.new_doc(path.clone(), hash.clone(), decoded.text.clone(), decoded.info, bytes.len());
            let (saved, _, changed) = persist(&ws.0, &state.docs[&id], &hash, &decoded.text, &Options::default(), |_| panic!("무편집 교체 시도")).unwrap();
            assert!(changed.is_none());
            assert_eq!(saved, hash);
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
    }
    #[test]
    fn conflicts_at_both_checkpoints_keep_disk_and_draft() {
        let ws = Workspace::new();
        let path = ws.0.join("설계.md");
        for step in [3,5] {
            fs::write(&path,b"base").unwrap();
            let hash = blake3::hash(b"base").to_hex();
            let e = replace(&ws.0,&path,&hash,b"mine",|i| if step == i { fs::write(&path,b"theirs").unwrap(); }).unwrap_err();
            assert_eq!(e.code, "ConflictDisk");
            assert_eq!(fs::read(&path).unwrap(), b"theirs");
            let recovered = recovery(&ws.0,&path,1,"mine").unwrap();
            let rec_path = resolve_recovery_path(&ws.0, &recovered.id).unwrap();
            assert_eq!(fs::read(rec_path).unwrap(), b"mine");
            assert!(fs::read_dir(&ws.0).unwrap().flatten().all(|f| f.path().extension().map_or(true, |ext| ext != "tmp")));
        }
        assert_eq!(recovery_list(&ws.0).len(),2);
    }
    #[test]
    fn encoding_bom_eol_and_explicit_conversion() {
        let cp = fileio::decode(&encoding_rs::EUC_KR.encode("기준\r\n").0);
        let opts = Options::default();
        assert_eq!(encode("새 문서\n",&cp.info,&opts).unwrap(),encoding_rs::EUC_KR.encode("새 문서\r\n").0.as_ref());
        assert_eq!(encode("😀",&cp.info,&opts).unwrap_err().code,"EncodingUnrepresentable");
        assert_eq!(encode("😀",&cp.info,&Options{utf8:true,eol:None}).unwrap(),"😀".as_bytes());
        let utf16 = fileio::decode(b"\xff\xfeA\x00");
        assert_eq!(encode("B",&utf16.info,&opts).unwrap_err().code,"ReadOnly");
        assert_eq!(encode("B",&utf16.info,&Options{utf8:true,eol:None}).unwrap(),b"B");
        let bom = fileio::decode(b"\xef\xbb\xbfA\r\nB\n");
        assert_eq!(encode("C\nD",&bom.info,&opts).unwrap_err().code,"MixedEol");
        assert_eq!(encode("C\nD",&bom.info,&Options{utf8:false,eol:Some("CRLF".into())}).unwrap(),b"\xef\xbb\xbfC\r\nD");
    }
    #[test]
    fn read_only_and_exclusive_creation_preserve_existing_bytes() {
        let ws = Workspace::new();
        let path = ws.0.join("locked.md");
        write_new(&path,b"base").unwrap();
        assert_eq!(write_new(&path,b"new").unwrap_err().kind(),io::ErrorKind::AlreadyExists);
        let original = fs::metadata(&path).unwrap().permissions();
        let mut ro = original.clone();
        ro.set_readonly(true);
        fs::set_permissions(&path,ro).unwrap();
        let result = replace(&ws.0,&path,&blake3::hash(b"base").to_hex(),b"edit",|_| ());
        fs::set_permissions(&path,original).unwrap();
        assert_eq!(result.unwrap_err().code,"ReadOnly");
        assert_eq!(fs::read(&path).unwrap(),b"base");
    }
    #[test]
    fn successive_replacements_preserve_permissions() {
        let ws = Workspace::new();
        let path = ws.0.join("A.md");
        fs::write(&path,b"a").unwrap();
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path,fs::Permissions::from_mode(0o640)).unwrap();
        }
        for (base, next) in [(b"a",b"b"),(b"b",b"c")] {
            replace(&ws.0,&path,&blake3::hash(base).to_hex(),next,|_| ()).unwrap();
        }
        assert_eq!(fs::read(&path).unwrap(),b"c");
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o640);
        }
    }
    #[test]
    fn simultaneous_png_names_are_unique_and_symlink_escape_is_denied() {
        let ws = Workspace::new();
        let path = ws.0.join("괄호 (문서).md");
        fs::write(&path,b"").unwrap();
        let image = || arboard::ImageData {width:1,height:1,bytes:vec![123,45,67,255].into()};
        let store = || crate::paste::store(&ws.0,&path,image(),"20261202-100000").unwrap();
        let (left,right) = std::thread::scope(|s| { let left = s.spawn(store); (store(),left.join().unwrap()) });
        assert_ne!(left,right);
        for f in fs::read_dir(ws.0.join("assets")).unwrap().flatten() {
            let decoder = png::Decoder::new(std::io::BufReader::new(fs::File::open(f.path()).unwrap()));
            let mut reader = decoder.read_info().unwrap();
            let mut pixel = [0;4];
            reader.next_frame(&mut pixel).unwrap();
            assert_eq!(pixel,[123,45,67,255]);
        }
        #[cfg(unix)] {
            let outside = Workspace::new();
            fs::remove_dir_all(ws.0.join("assets")).unwrap();
            std::os::unix::fs::symlink(&outside.0,ws.0.join("assets")).unwrap();
            assert!(crate::paste::store(&ws.0,&path,image(),"20261202-100000").is_err());
            assert_eq!(fs::read_dir(&outside.0).unwrap().count(),0);
        }
    }
    #[test]
    fn long_filename_saves_and_recovers_within_255_bytes() {
        let ws = Workspace::new();
        // 1) ASCII 220자 + ".md" = 223바이트: 모든 OS에서 유효하지만, 접미사(+46바이트)가 붙으면 255 초과
        // 2) 한글 80자(240바이트) + ".md" = 243바이트: UTF-8 바이트 상한(255) 기준 초과
        for long_name in [format!("{}.md", "a".repeat(220)), format!("{}.md", "가".repeat(80))] {
            let path = ws.0.join(&long_name);
            fs::write(&path, b"base\n").unwrap();
            let hash = blake3::hash(b"base\n").to_hex().to_string();

            replace(&ws.0, &path, &hash, b"updated\n", |_| ()).unwrap();
            assert_eq!(fs::read(&path).unwrap(), b"updated\n");

            let recovered = recovery(&ws.0, &path, 987654321, "draft\n").unwrap();
            let rec_path = resolve_recovery_path(&ws.0, &recovered.id).unwrap();
            assert_eq!(fs::read(&rec_path).unwrap(), b"draft\n");
            let rec_name = rec_path.file_name().unwrap().to_string_lossy();
            assert!(rec_name.len() <= 255, "복구 파일명이 255바이트를 넘음({}바이트): {rec_name}", rec_name.len());
            assert!(rec_name.ends_with("-987654321.md"), "복구 파일명 형식 불일치: {rec_name}");
            let tmp_name = temp_path(&path).file_name().unwrap().to_string_lossy().into_owned();
            assert_eq!(tmp_name.len(), 45, "임시 파일명은 고정 길이(.mdv-<uuid>.tmp): {tmp_name}");
        }
        // 멀티바이트(한글 3바이트, 이모지 4바이트) 경계 절단 검증
        assert_eq!(truncate_utf8_bytes("가나다", 5), "가");
        assert_eq!(truncate_utf8_bytes("a😀b", 4), "a");
        assert_eq!(truncate_utf8_bytes("a😀b", 5), "a😀");
    }

    #[test]
    fn keep_mine_with_same_normalized_text_but_different_format_rewrites_disk() {
        let ws = Workspace::new();
        let path = ws.0.join("fmt.md");
        // 원래 UTF-8 LF 문서로 열림
        let orig = b"# hello\nline2\n";
        fs::write(&path, orig).unwrap();
        let orig_dec = fileio::decode(orig);
        let mut state = crate::state::Inner::default();
        let id = state.new_doc(
            path.clone(),
            blake3::hash(orig).to_hex().to_string(),
            orig_dec.text.clone(),
            orig_dec.info,
            orig.len(),
        );

        // 외부 프로그램이 정규화 텍스트는 같고 형식만 다른 파일(UTF-8 BOM + CRLF)로 덮어씀
        let ext = b"\xef\xbb\xbf# hello\r\nline2\r\n";
        fs::write(&path, ext).unwrap();
        let ext_hash = blake3::hash(ext).to_hex().to_string();
        let ext_dec = fileio::decode(ext);
        assert_eq!(ext_dec.text, orig_dec.text, "LF 정규화 텍스트는 동일해야 함");

        // keepMine: 디스크 해시·텍스트·disk_info는 갱신하되 세션 저장 형식(UTF-8 LF)은 유지
        {
            let doc = state.docs.get_mut(&id).unwrap();
            doc.observe_disk(ext_hash.clone(), ext_dec.text.clone(), ext_dec.info, crate::state::InfoPolicy::KeepSession);
            doc.must_write = true;
        }
        let doc = &state.docs[&id];
        let (new_hash, saved_info, changed) = persist(&ws.0, doc, &ext_hash, &orig_dec.text, &Options::default(), |_| ()).unwrap();
        assert!(changed.is_some(), "형식이 다르면 텍스트가 같아도 쓰기를 생략하면 안 됨");
        assert_ne!(new_hash, ext_hash);
        assert_eq!(fs::read(&path).unwrap(), orig, "디스크 바이트가 세션 형식(UTF-8 LF, 무 BOM)으로 복원되어야 함");
        assert_eq!(saved_info.encoding, TextEncoding::Utf8);
        assert!(!saved_info.bom);
        assert_eq!(saved_info.eol, Eol::Lf);
    }

    #[test]
    fn recovery_items_hide_full_path_and_reject_traversal() {
        let ws = Workspace::new();
        let path = ws.0.join("secret-doc.md");
        let item = recovery(&ws.0, &path, 7, "draft").unwrap();
        let root_str = ws.0.to_string_lossy();
        assert!(!item.id.contains(root_str.as_ref()), "id에 전체 경로가 들어가면 안 됨: {}", item.id);
        assert!(!item.name.contains('/'), "name은 파일명만이어야 함: {}", item.name);
        assert!(resolve_recovery_path(&ws.0, &item.id).is_ok());
        assert_eq!(resolve_recovery_path(&ws.0, "../../etc/hosts").unwrap_err().code, "PathDenied");
    }
}
