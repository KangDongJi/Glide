//! 앱 상태: 워크스페이스 루트, grant 토큰, 문서 세션, 열기 요청 (SPEC §2.4, §2.7, §8.1).

use crate::open_queue::OpenRequest;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, atomic::AtomicU64};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_OPEN_GRANTS: usize = 128;

#[derive(Clone)]
pub struct DocSession {
    pub path: PathBuf,
    /// 마지막으로 확인한 디스크 바이트 해시
    pub disk_hash: String,
    /// LF 정규화한 마지막 정상본 (줄 대응표 계산용, Timeline과 Arc 공유)
    pub text: Arc<str>,
    pub gate: Arc<Mutex<()>>,
    pub saves: Arc<Mutex<crate::edit::SaveQueue>>,
    pub saved_rev: u64,
    pub edited_rev: u64,
    pub version: u64,
    pub save_gen: u64,
    /// 직전 디스크 변경이 앱 자체 저장이었는지 (연속 저장 대기열의 baseHash 연결용)
    pub last_change_by_self: bool,
    pub info: crate::fileio::TextInfo,
    /// 마지막으로 확인한 디스크 원본 파일의 실제 형식 (keepMine 시 형식 차이 판별용, SPEC §2.7, §6.3)
    pub disk_info: crate::fileio::TextInfo,
    /// 감시자가 파일 삭제/이름 변경을 감지한 상태인지 (같은 바이트 재생성 시 Missing 해제용)
    pub missing: bool,
    /// 충돌 해결("내 변경 유지") 등으로 내용·형식과 무관하게 디스크 덮어쓰기가 필요한지
    pub must_write: bool,
    /// 사용자가 이 문서 세션에서 "원격 이미지 보기"를 눌렀는지 (SPEC §2.4, 새 세션마다 false)
    pub allow_remote: bool,
    pub editing: bool,
    pub timeline: Arc<Mutex<crate::timeline::Timeline>>,
    pub writing: crate::watcher::WritingTracker,
    /// 마지막으로 접수된 미리보기 rev (더 최신 요청이 들어오면 이전 요청의 파싱을 건너뜀)
    pub preview_rev: Arc<AtomicU64>,
}

/// 디스크에서 읽은 새 내용을 세션에 반영할 때, 저장 형식(`info`)을 바꿀지 정한다.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum InfoPolicy {
    /// 디스크본의 인코딩·BOM·개행·읽기 전용 정보를 그대로 채택 (편집본이 없거나 디스크본을 받아들일 때)
    AdoptDisk,
    /// 편집본의 저장 형식을 유지 (편집 중 외부 변경 = 충돌, 또는 "내 변경 유지")
    KeepSession,
}

impl DocSession {
    pub fn is_dirty(&self) -> bool {
        self.edited_rev > self.saved_rev
    }

    /// 디스크의 새 내용을 기준본으로 기록한다. 해시·기준 텍스트·버전은 항상 갱신하지만,
    /// `info`는 정책에 따른다. 외부 파일이 UTF-16·CP949·CRLF 등으로 바뀌어도
    /// 사용자가 편집 중인 문서의 저장 형식이 조용히 바뀌지 않게 하기 위함이다 (SPEC §6.1.3, §6.3).
    pub fn observe_disk(&mut self, hash: String, text: impl Into<Arc<str>>, info: crate::fileio::TextInfo, policy: InfoPolicy) {
        self.disk_hash = hash;
        self.text = text.into();
        self.disk_info = info.clone();
        self.last_change_by_self = false;
        self.missing = false;
        self.version += 1;
        if policy == InfoPolicy::AdoptDisk {
            self.info = info;
            self.must_write = false;
        }
    }
}

#[derive(Clone, Debug)]
pub struct OpenGrant {
    pub path: PathBuf,
    /// CLI `--root <dir>`로 명시한 워크스페이스 루트 (SPEC §8.2, §10 P3a+)
    pub root: Option<PathBuf>,
}

#[derive(Default)]
pub struct Inner {
    /// canonicalize된 활성 루트
    pub root: Option<PathBuf>,
    /// 루트가 바뀔 때마다 1씩 증가. 지연된 스캔·감시자 스레드가 이전 루트로 되돌리는 것을 막는다.
    pub root_gen: u64,
    /// 루트를 바꿀 때마다 새로 발급. 바뀌면 이전 mdlocal URL은 모두 거부된다.
    pub grant: String,
    pub docs: HashMap<u64, DocSession>,
    pub doc_paths: HashMap<PathBuf, u64>,
    pub active_doc: Option<u64>,
    pub next_doc_id: u64,
    /// OS·대화상자가 승인한 경로. 요청 ID로 한 번만 꺼낼 수 있다 (상한 초과 시 가장 오래된 항목 제거).
    pub open_grants: BTreeMap<u64, OpenGrant>,
    pub next_request_id: u64,
    /// UI가 app_ready를 부르기 전에 들어온 열기 요청
    pub pending_opens: Vec<OpenRequest>,
    pub ui_ready: bool,
    /// 트리에 숨김 폴더 표시 여부 (`.git`은 항상 제외, `.claude`·`.github`·`.cursor`는 기본 표시)
    pub show_hidden: bool,
}

#[derive(Default)]
pub struct AppState(pub Mutex<Inner>);

impl Inner {
    pub fn grant_open_with_root(&mut self, path: PathBuf, root: Option<PathBuf>) -> OpenRequest {
        self.next_request_id += 1;
        let id = self.next_request_id;
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let folder = path.is_dir();
        self.open_grants.insert(id, OpenGrant { path, root });
        while self.open_grants.len() > MAX_OPEN_GRANTS {
            self.open_grants.pop_first();
        }
        OpenRequest { request_id: id, name, folder }
    }

    pub fn take_open(&mut self, request_id: u64) -> Option<OpenGrant> {
        self.open_grants.remove(&request_id)
    }

    /// 루트를 바꾸고 grant를 재발급한다. 바뀌었으면 true (감시자·트리 갱신 필요).
    pub fn set_root(&mut self, root: PathBuf) -> bool {
        if self.root.as_deref() == Some(root.as_path()) {
            return false;
        }
        self.root = Some(root);
        self.root_gen += 1;
        self.grant = new_grant();
        self.docs.clear();
        self.doc_paths.clear();
        self.active_doc = None;
        true
    }

    /// 주어진 루트와 세대 번호가 여전히 현재 활성 루트인지 확인한다.
    pub fn is_current_root(&self, root: &Path, gen: u64) -> bool {
        self.root_gen == gen && self.root.as_deref() == Some(root)
    }

    /// OS·대화상자가 승인한 문서가 현재 루트 밖이면 문서 폴더를 새 루트로 삼는다 (SPEC §2.6.3 루트 전환).
    pub fn ensure_root_for(&mut self, doc: &Path) -> bool {
        let inside = self.root.as_deref().is_some_and(|r| crate::paths::is_within(r, doc));
        match (inside, doc.parent()) {
            (false, Some(parent)) => self.set_root(parent.to_path_buf()),
            _ => false,
        }
    }

    pub fn close_doc(&mut self, id: u64) {
        if let Some(doc) = self.docs.remove(&id) {
            self.doc_paths.remove(&doc.path);
        }
        if self.active_doc == Some(id) {
            self.active_doc = None;
        }
    }

    pub fn new_doc(&mut self, path: PathBuf, disk_hash: String, text: impl Into<Arc<str>>, info: crate::fileio::TextInfo, byte_len: usize) -> u64 {
        self.next_doc_id += 1;
        let id = self.next_doc_id;
        self.doc_paths.insert(path.clone(), id);
        self.active_doc = Some(id);
        let disk_info = info.clone();
        let text: Arc<str> = text.into();
        let timeline = crate::timeline::Timeline::opened(id, &disk_hash, text.clone(), byte_len);
        self.docs.insert(id, DocSession {
            path, disk_hash, text, info, disk_info,
            gate: Default::default(),
            saves: Default::default(),
            saved_rev: 0,
            edited_rev: 0,
            save_gen: 0,
            version: 0,
            last_change_by_self: false,
            missing: false,
            must_write: false,
            allow_remote: false,
            editing: false,
            timeline: Arc::new(Mutex::new(timeline)),
            writing: Default::default(),
            preview_rev: Arc::new(AtomicU64::new(0)),
        });
        id
    }
}

/// 추측하기 어려운 토큰. 위협 모델상 비밀값이 아니라 "이전 루트 무효화"용이므로
/// 시간·프로세스·주소를 섞은 BLAKE3 해시로 충분하다.
fn new_grant() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let marker = Box::new(0u8);
    let addr = &*marker as *const u8 as usize;
    let mut h = blake3::Hasher::new();
    h.update(&nanos.to_le_bytes());
    h.update(&std::process::id().to_le_bytes());
    h.update(&addr.to_le_bytes());
    h.finalize().to_hex()[..24].to_string()
}

/// OS별 mdlocal base URL (SPEC §2.4). `useHttpsScheme`은 기본값 false로 고정한다.
/// Windows WebView2는 커스텀 스킴을 http://<scheme>.localhost로 바꾸고, 핸들러에는 원래 형태로 넘긴다.
pub fn local_base() -> &'static str {
    if cfg!(windows) {
        "http://mdlocal.localhost"
    } else {
        "mdlocal://localhost"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fileio::{decode, Eol, TextEncoding};

    fn session(bytes: &[u8]) -> DocSession {
        let d = decode(bytes);
        DocSession {
            path: PathBuf::from("/w/a.md"), disk_hash: "h0".into(), text: Arc::from(d.text), disk_info: d.info.clone(), info: d.info,
            gate: Default::default(), saves: Default::default(),
            saved_rev: 0, edited_rev: 0, save_gen: 0, version: 0, last_change_by_self: false, missing: false, must_write: false, allow_remote: false,
            editing: false, timeline: Default::default(), writing: Default::default(), preview_rev: Arc::new(AtomicU64::new(0)),
        }
    }

    #[test]
    fn conflict_keeps_draft_save_format() {
        // UTF-8·LF 문서를 편집하는 중에, 외부 프로그램이 UTF-16으로 다시 저장한 상황
        let mut s = session(b"# a\n");
        s.edited_rev = 3;
        let mut utf16 = vec![0xFF, 0xFE];
        for u in "# 외부\r\n".encode_utf16() { utf16.extend_from_slice(&u.to_le_bytes()); }
        let disk = decode(&utf16);
        assert!(disk.info.read_only.is_some());
        let policy = if s.is_dirty() { InfoPolicy::KeepSession } else { InfoPolicy::AdoptDisk };
        s.observe_disk("h1".into(), Arc::from(disk.text.clone()), disk.info, policy);
        assert_eq!(s.disk_hash, "h1", "충돌 판정용 해시는 디스크 기준으로 갱신");
        assert_eq!(&*s.text, disk.text);
        assert_eq!(s.info.encoding, TextEncoding::Utf8, "편집본의 저장 인코딩 유지");
        assert_eq!(s.info.eol, Eol::Lf);
        assert!(s.info.read_only.is_none(), "외부 파일의 읽기 전용 상태가 편집본 저장을 막지 않음");
        assert_eq!(s.version, 1);
    }

    #[test]
    fn clean_document_adopts_disk_format() {
        let mut s = session(b"# a\n");
        let (cp, _, _) = encoding_rs::EUC_KR.encode("# 한글\r\n");
        let disk = decode(&cp);
        s.observe_disk("h1".into(), Arc::from(disk.text), disk.info, InfoPolicy::AdoptDisk);
        assert_eq!(s.info.encoding, TextEncoding::Cp949, "편집본이 없으면 디스크 형식을 따름");
        assert_eq!(s.info.eol, Eol::Crlf);
    }

    #[test]
    fn csp_allows_non_https_mdlocal_only() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let img_src = conf["app"]["security"]["csp"]["img-src"].as_str().unwrap();
        let tokens: Vec<&str> = img_src.split_whitespace().collect();
        assert!(tokens.contains(&"mdlocal:"), "macOS용 mdlocal 스킴 필요: {img_src}");
        assert!(tokens.contains(&"http://mdlocal.localhost"), "Windows용 http://mdlocal.localhost 필요: {img_src}");
        assert!(!tokens.contains(&"https://mdlocal.localhost"), "useHttpsScheme=false 고정이라 https://mdlocal.localhost는 불필요: {img_src}");
    }

    #[test]
    fn open_grant_with_explicit_root_is_one_time() {
        let mut inner = Inner::default();
        let req = inner.grant_open_with_root(PathBuf::from("/ws/docs/a.md"), Some(PathBuf::from("/ws")));
        assert!(!req.folder);
        assert_eq!(req.name, "a.md");
        let g = inner.take_open(req.request_id).expect("최초 1회 소비 성공");
        assert_eq!(g.path, PathBuf::from("/ws/docs/a.md"));
        assert_eq!(g.root, Some(PathBuf::from("/ws")));
        assert!(inner.take_open(req.request_id).is_none(), "같은 요청 ID 재사용 거부");
    }
}
