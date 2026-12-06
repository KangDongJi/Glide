//! 설정에서 요청한 사용자 글꼴만 설치한다 (SPEC §2.5, §6.5).

use crate::commands::CmdError;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
#[cfg(target_os = "macos")]
use tauri::Manager;
use tempfile::NamedTempFile;
use url::Url;

const MAX_FONT_BYTES: u64 = 8 * 1024 * 1024;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_REDIRECTS: usize = 3;
#[cfg(any(target_os = "macos", test))]
const MACOS_FONT_SUBDIR: &str = "Library/Fonts";
#[cfg(any(windows, test))]
const WINDOWS_FONT_SUBDIR: &str = "Microsoft/Windows/Fonts";
static INSTALL_LOCK: Mutex<()> = Mutex::new(());

struct FontFile {
    name: &'static str,
    url: &'static str,
    size: u64,
    sha256: &'static str,
    #[cfg(windows)]
    display_name: &'static str,
}

const NANUM_GOTHIC: [FontFile; 2] = [
    FontFile {
        name: "NanumGothic.ttf",
        url: "https://hangeul.pstatic.net/hangeul_static/webfont/NanumGothic/NanumGothic.ttf",
        size: 3_410_172,
        sha256: "10dc859dc65fe34a9e41ce55755605ca76f46170d4e829e17501038981bb2084",
        #[cfg(windows)]
        display_name: "NanumGothic",
    },
    FontFile {
        name: "NanumGothicBold.ttf",
        url: "https://hangeul.pstatic.net/hangeul_static/webfont/NanumGothic/NanumGothicBold.ttf",
        size: 4_642_244,
        sha256: "454eb3f503f377782a99eb84fc4bb7dde22a0f075d41b47427737f2985053bc9",
        #[cfg(windows)]
        display_name: "NanumGothic Bold",
    },
];

const NANUM_SQUARE: [FontFile; 2] = [
    FontFile {
        name: "NanumSquareNeoTTF-bRg.ttf",
        url: "https://hangeul.pstatic.net/hangeul_static/webfont/NanumSquareNeo/NanumSquareNeoTTF-bRg.ttf",
        size: 2_189_832,
        sha256: "febd47394486a7dade8980461238fed53c5cbf4b9cb2791957d56f58feacdff7",
        #[cfg(windows)]
        display_name: "NanumSquare Neo TTF Regular",
    },
    FontFile {
        name: "NanumSquareNeoTTF-cBd.ttf",
        url: "https://hangeul.pstatic.net/hangeul_static/webfont/NanumSquareNeo/NanumSquareNeoTTF-cBd.ttf",
        size: 2_173_448,
        sha256: "1bfcb932c60974155d2e30bf8be9b0dd36f6a4a1868e24e2af2ccde2790c3140",
        #[cfg(windows)]
        display_name: "NanumSquare Neo TTF Bold",
    },
];

const NANUM_MYEONGJO: [FontFile; 2] = [
    FontFile {
        name: "NanumMyeongjo.ttf",
        url: "https://hangeul.pstatic.net/hangeul_static/webfont/NanumMyeongjo/NanumMyeongjo.ttf",
        size: 2_536_032,
        sha256: "eb4a9de3022ed2744c062a4c45332e87715462bf72f35edc34fe84529b4ac13d",
        #[cfg(windows)]
        display_name: "NanumMyeongjo",
    },
    FontFile {
        name: "NanumMyeongjoBold.ttf",
        url: "https://hangeul.pstatic.net/hangeul_static/webfont/NanumMyeongjo/NanumMyeongjoBold.ttf",
        size: 4_638_736,
        sha256: "cf4e037a3b0f179715a7d8563d507f952858bc6e00092c5c69ef81af2e3be1f1",
        #[cfg(windows)]
        display_name: "NanumMyeongjo Bold",
    },
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontInstalled {
    files: Vec<String>,
    already_installed: bool,
    registered: bool,
}

fn font_files(font: &str) -> Result<&'static [FontFile], CmdError> {
    match font {
        "nanum-gothic" => Ok(&NANUM_GOTHIC),
        "nanum-square" => Ok(&NANUM_SQUARE),
        "nanum-myeongjo" => Ok(&NANUM_MYEONGJO),
        _ => Err(CmdError::new("InvalidChoice", "설치할 수 없는 글꼴입니다.")),
    }
}

#[cfg(any(target_os = "macos", windows, test))]
fn install_dir(base: Option<PathBuf>, subdir: &str) -> Result<PathBuf, CmdError> {
    base.filter(|path| path.is_absolute())
        .map(|path| path.join(subdir))
        .ok_or_else(|| write_error("사용자 글꼴 폴더를 찾을 수 없습니다."))
}

fn write_error(message: impl Into<String>) -> CmdError {
    CmdError::new("FontWrite", message)
}

fn temp_write_error(spec: &FontFile) -> CmdError {
    write_error(format!("{}의 임시 파일을 쓸 수 없습니다.", spec.name))
}

fn network_error(spec: &FontFile) -> CmdError {
    CmdError::new(
        "FontNetwork",
        format!(
            "{} 다운로드에 실패했습니다. 네트워크 연결을 확인해 주세요.",
            spec.name
        ),
    )
}

fn check_size_limit(size: u64) -> Result<(), CmdError> {
    if size > MAX_FONT_BYTES {
        return Err(CmdError::new(
            "FontSize",
            "글꼴 파일이 8MB 상한을 초과했습니다.",
        ));
    }
    Ok(())
}

fn verify_size(size: u64, spec: &FontFile) -> Result<(), CmdError> {
    check_size_limit(size)?;
    if size != spec.size {
        return Err(CmdError::new(
            "FontSize",
            format!("{}의 크기가 예상과 다릅니다.", spec.name),
        ));
    }
    Ok(())
}

fn verify_hash(digest: Sha256, spec: &FontFile) -> Result<(), CmdError> {
    use std::fmt::Write as _;

    let mut actual = String::with_capacity(64);
    for byte in digest.finalize() {
        write!(actual, "{byte:02x}").expect("문자열에 해시를 기록할 수 있어야 합니다");
    }
    if actual != spec.sha256 {
        return Err(CmdError::new(
            "FontHash",
            format!("{}의 SHA-256이 일치하지 않습니다.", spec.name),
        ));
    }
    Ok(())
}

fn download_response(agent: &ureq::Agent, spec: &FontFile) -> Result<ureq::Response, CmdError> {
    let source = Url::parse(spec.url).map_err(|_| network_error(spec))?;
    let mut current = source.clone();
    for _ in 0..=MAX_REDIRECTS {
        let response = agent
            .get(current.as_str())
            .call()
            .map_err(|_| network_error(spec))?;
        match response.status() {
            200 => return Ok(response),
            301 | 302 | 303 | 307 | 308 => {
                current = response
                    .header("Location")
                    .and_then(|location| current.join(location).ok())
                    .filter(|next| {
                        next.origin() == source.origin()
                            && next.username().is_empty()
                            && next.password().is_none()
                    })
                    .ok_or_else(|| network_error(spec))?;
            }
            _ => return Err(network_error(spec)),
        }
    }
    Err(network_error(spec))
}

fn copy_verified(
    reader: impl Read,
    mut writer: impl Write,
    spec: &FontFile,
    read_error: impl Fn() -> CmdError,
) -> Result<(), CmdError> {
    let mut reader = reader.take(MAX_FONT_BYTES + 1);
    let mut digest = Sha256::new();
    let mut size = 0;
    let mut buffer = [0; 16 * 1024];
    loop {
        let read = reader.read(&mut buffer).map_err(|_| read_error())?;
        if read == 0 {
            break;
        }
        size += read as u64;
        check_size_limit(size)?;
        writer
            .write_all(&buffer[..read])
            .map_err(|_| temp_write_error(spec))?;
        digest.update(&buffer[..read]);
    }
    verify_size(size, spec)?;
    verify_hash(digest, spec)
}

fn download_file(
    agent: &ureq::Agent,
    dir: &Path,
    spec: &FontFile,
) -> Result<NamedTempFile, CmdError> {
    let response = download_response(agent, spec)?;
    if let Some(size) = response
        .header("Content-Length")
        .and_then(|value| value.parse().ok())
    {
        verify_size(size, spec)?;
    }
    let mut temp = NamedTempFile::new_in(dir).map_err(|_| temp_write_error(spec))?;
    copy_verified(response.into_reader(), &mut temp, spec, || {
        network_error(spec)
    })?;
    temp.as_file()
        .sync_all()
        .map_err(|_| temp_write_error(spec))?;
    Ok(temp)
}

fn verify_existing(path: &Path, spec: &FontFile) -> Result<bool, CmdError> {
    let cannot_read = || write_error(format!("기존 {} 파일을 확인할 수 없습니다.", spec.name));
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err(cannot_read()),
    };
    if !meta.is_file() {
        return Err(cannot_read());
    }
    verify_size(meta.len(), spec)?;
    let file = File::open(path).map_err(|_| cannot_read())?;
    copy_verified(file, io::sink(), spec, cannot_read)?;
    Ok(true)
}

fn install(files: &[FontFile], dir: &Path) -> Result<FontInstalled, CmdError> {
    let _guard = INSTALL_LOCK
        .lock()
        .map_err(|_| write_error("글꼴 설치를 준비할 수 없습니다."))?;
    fs::create_dir_all(dir).map_err(|_| write_error("사용자 글꼴 폴더를 만들 수 없습니다."))?;

    let mut missing = Vec::new();
    for spec in files {
        if !verify_existing(&dir.join(spec.name), spec)? {
            missing.push(spec);
        }
    }
    let already_installed = missing.is_empty();

    // 한 묶음의 다운로드를 모두 검증한 뒤 설치 이름을 붙인다.
    let agent = ureq::AgentBuilder::new()
        .https_only(true)
        .redirects(0)
        .timeout(DOWNLOAD_TIMEOUT)
        .user_agent("md-viewer")
        .build();
    let mut staged = Vec::new();
    for spec in missing {
        staged.push((spec, download_file(&agent, dir, spec)?));
    }
    for (spec, temp) in staged {
        let dest = dir.join(spec.name);
        if let Err(err) = temp.persist_noclobber(&dest) {
            // 다른 프로세스가 먼저 설치했다면 같은 파일인지 다시 확인한다.
            if err.error.kind() != io::ErrorKind::AlreadyExists || !verify_existing(&dest, spec)? {
                return Err(write_error(format!(
                    "{}을(를) 글꼴 폴더에 쓸 수 없습니다.",
                    spec.name
                )));
            }
        }
    }

    Ok(FontInstalled {
        files: files.iter().map(|spec| spec.name.to_owned()).collect(),
        already_installed,
        registered: register_fonts(dir, files),
    })
}

#[tauri::command]
pub async fn font_install(font: String, app: tauri::AppHandle) -> Result<FontInstalled, CmdError> {
    let files = font_files(&font)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = user_font_dir(&app)?;
        install(files, &dir)
    })
    .await
    .map_err(|_| write_error("글꼴 설치 작업을 마칠 수 없습니다."))?
}

#[cfg(target_os = "macos")]
fn user_font_dir(app: &tauri::AppHandle) -> Result<PathBuf, CmdError> {
    install_dir(app.path().home_dir().ok(), MACOS_FONT_SUBDIR)
}

#[cfg(windows)]
fn user_font_dir(_app: &tauri::AppHandle) -> Result<PathBuf, CmdError> {
    install_dir(
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from),
        WINDOWS_FONT_SUBDIR,
    )
}

#[cfg(not(any(target_os = "macos", windows)))]
fn user_font_dir(_app: &tauri::AppHandle) -> Result<PathBuf, CmdError> {
    Err(write_error(
        "이 운영체제에서는 앱에서 글꼴을 설치할 수 없습니다.",
    ))
}

#[cfg(target_os = "macos")]
fn register_fonts(dir: &Path, files: &[FontFile]) -> bool {
    use std::ffi::c_void;
    use std::os::unix::ffi::OsStrExt;
    use std::ptr;

    const PROCESS_SCOPE: u32 = 1;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFURLCreateFromFileSystemRepresentation(
            allocator: *const c_void,
            buffer: *const u8,
            length: isize,
            is_directory: u8,
        ) -> *const c_void;
        fn CFRelease(object: *const c_void);
    }

    #[link(name = "CoreText", kind = "framework")]
    extern "C" {
        fn CTFontManagerRegisterFontsForURL(
            url: *const c_void,
            scope: u32,
            error: *mut *const c_void,
        ) -> bool;
    }

    let mut registered = true;
    for spec in files {
        let path = dir.join(spec.name);
        let bytes = path.as_os_str().as_bytes();
        // 경로 바이트는 URL 생성 호출 동안 유효하고, 생성한 URL은 등록 후 해제한다.
        let ok = unsafe {
            let url = CFURLCreateFromFileSystemRepresentation(
                ptr::null(),
                bytes.as_ptr(),
                bytes.len() as isize,
                0,
            );
            if url.is_null() {
                false
            } else {
                let result = CTFontManagerRegisterFontsForURL(url, PROCESS_SCOPE, ptr::null_mut());
                CFRelease(url);
                result
            }
        };
        registered &= ok;
    }
    registered
}

#[cfg(windows)]
fn register_fonts(dir: &Path, files: &[FontFile]) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::Graphics::Gdi::AddFontResourceW;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY_CURRENT_USER, KEY_SET_VALUE,
        REG_OPTION_NON_VOLATILE, REG_SZ,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_FONTCHANGE,
    };

    let subkey: Vec<u16> = r"Software\Microsoft\Windows NT\CurrentVersion\Fonts"
        .encode_utf16()
        .chain([0])
        .collect();
    let mut key = ptr::null_mut();
    // 문자열은 널로 끝나며 호출 동안 유효하다. 반환된 키는 등록 후 닫는다.
    let opened = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            ptr::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            ptr::null(),
            &mut key,
            ptr::null_mut(),
        )
    } == ERROR_SUCCESS;
    let mut registered = opened;
    for spec in files {
        let path: Vec<u16> = dir
            .join(spec.name)
            .as_os_str()
            .encode_wide()
            .chain([0])
            .collect();
        let name: Vec<u16> = format!("{} (TrueType)", spec.display_name)
            .encode_utf16()
            .chain([0])
            .collect();
        // 유효한 키에만 UTF-16 문자열과 널을 포함한 바이트 길이를 넘긴다.
        if opened {
            registered &= unsafe {
                RegSetValueExW(
                    key,
                    name.as_ptr(),
                    0,
                    REG_SZ,
                    path.as_ptr().cast(),
                    (path.len() * 2) as u32,
                )
            } == ERROR_SUCCESS;
        }
        registered &= unsafe { AddFontResourceW(path.as_ptr()) } > 0;
    }
    if opened {
        unsafe { RegCloseKey(key) };
    }
    let notified = unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_FONTCHANGE,
            0,
            0,
            SMTO_ABORTIFHUNG,
            100,
            ptr::null_mut(),
        )
    } != 0;
    registered && notified
}

#[cfg(not(any(target_os = "macos", windows)))]
fn register_fonts(_dir: &Path, _files: &[FontFile]) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accepts_installable_font_ids() {
        assert_eq!(
            font_files("nanum-gothic").unwrap()[0].name,
            "NanumGothic.ttf"
        );
        assert_eq!(
            font_files("nanum-square").unwrap()[0].name,
            "NanumSquareNeoTTF-bRg.ttf"
        );
        let myeongjo = font_files("nanum-myeongjo").unwrap();
        assert_eq!(myeongjo[0].name, "NanumMyeongjo.ttf");
        assert_eq!(myeongjo[1].name, "NanumMyeongjoBold.ttf");
        for invalid in [
            "system",
            "system-serif",
            "d2coding",
            "NanumGothic",
            "../nanum-gothic",
            "",
        ] {
            assert_eq!(font_files(invalid).err().unwrap().code, "InvalidChoice");
        }
    }

    #[test]
    fn verifies_sha256() {
        let spec = FontFile {
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            ..NANUM_GOTHIC[0]
        };
        assert!(verify_hash(Sha256::new_with_prefix(b"abc"), &spec).is_ok());
        assert_eq!(
            verify_hash(Sha256::new_with_prefix(b"def"), &spec)
                .unwrap_err()
                .code,
            "FontHash"
        );
    }

    #[test]
    fn enforces_size_limit_and_expected_size() {
        assert!(check_size_limit(MAX_FONT_BYTES).is_ok());
        assert_eq!(
            check_size_limit(MAX_FONT_BYTES + 1).unwrap_err().code,
            "FontSize"
        );
        for spec in NANUM_GOTHIC.iter().chain(&NANUM_SQUARE).chain(&NANUM_MYEONGJO) {
            assert!(verify_size(spec.size, spec).is_ok());
            assert_eq!(
                verify_size(spec.size - 1, spec).unwrap_err().code,
                "FontSize"
            );
        }
    }

    #[test]
    fn joins_user_font_directory_only_to_an_absolute_base() {
        #[cfg(not(windows))]
        let base = PathBuf::from("/users/test");
        #[cfg(windows)]
        let base = PathBuf::from(r"C:\Users\test");
        assert_eq!(
            install_dir(Some(base.clone()), MACOS_FONT_SUBDIR).unwrap(),
            base.join("Library").join("Fonts")
        );
        assert_eq!(
            install_dir(Some(base.clone()), WINDOWS_FONT_SUBDIR).unwrap(),
            base.join("Microsoft").join("Windows").join("Fonts")
        );
        assert!(install_dir(Some(PathBuf::from("relative")), MACOS_FONT_SUBDIR).is_err());
        assert!(install_dir(None, WINDOWS_FONT_SUBDIR).is_err());
    }
}
