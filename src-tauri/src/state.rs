//! 앱 상태: 워크스페이스 루트, grant 토큰, 문서 세션, 열기 요청 (SPEC §2.4, §2.7, §8.1).

use crate::open_queue::OpenRequest;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone)]
pub struct DocSession {
    pub path: PathBuf,
    /// 마지막으로 확인한 디스크 바이트 해시
    pub disk_hash: String,
    /// LF 정규화한 마지막 정상본 (줄 대응표 계산용)
    pub text: String,
    pub gate: std::sync::Arc<Mutex<()>>,
    pub saves: std::sync::Arc<Mutex<crate::edit::SaveQueue>>,
    pub saved_rev: u64,
    pub edited_rev: u64,
    pub version: u64,
    pub save_gen: u64,
    pub last_save: Option<(std::time::Instant, String)>,
    pub info: crate::fileio::TextInfo,
}

#[derive(Default)]
pub struct Inner {
    /// canonicalize된 활성 루트
    pub root: Option<PathBuf>,
    /// 루트를 바꿀 때마다 새로 발급. 바뀌면 이전 mdlocal URL은 모두 거부된다.
    pub grant: String,
    pub docs: HashMap<u64, DocSession>,
    pub next_doc_id: u64,
    /// OS·대화상자가 승인한 경로. 요청 ID로 한 번만 꺼낼 수 있다.
    pub open_grants: HashMap<u64, PathBuf>,
    pub next_request_id: u64,
    /// UI가 app_ready를 부르기 전에 들어온 열기 요청
    pub pending_opens: Vec<OpenRequest>,
    pub ui_ready: bool,
}

#[derive(Default)]
pub struct AppState(pub Mutex<Inner>);

impl Inner {
    pub fn grant_open(&mut self, path: PathBuf) -> OpenRequest {
        self.next_request_id += 1;
        let id = self.next_request_id;
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let folder = path.is_dir();
        self.open_grants.insert(id, path);
        OpenRequest { request_id: id, name, folder }
    }

    pub fn take_open(&mut self, request_id: u64) -> Option<PathBuf> {
        self.open_grants.remove(&request_id)
    }

    /// 루트를 바꾸고 grant를 재발급한다. 바뀌었으면 true (감시자·트리 갱신 필요).
    pub fn set_root(&mut self, root: PathBuf) -> bool {
        if self.root.as_deref() == Some(root.as_path()) {
            return false;
        }
        self.root = Some(root);
        self.grant = new_grant();
        self.docs.clear();
        true
    }

    /// OS·대화상자가 승인한 문서가 현재 루트 밖이면 문서 폴더를 새 루트로 삼는다 (SPEC §2.6.3 루트 전환).
    pub fn ensure_root_for(&mut self, doc: &Path) -> bool {
        let inside = self.root.as_deref().is_some_and(|r| crate::paths::is_within(r, doc));
        match (inside, doc.parent()) {
            (false, Some(parent)) => self.set_root(parent.to_path_buf()),
            _ => false,
        }
    }

    pub fn new_doc(&mut self, path: PathBuf, disk_hash: String, text: String, info: crate::fileio::TextInfo) -> u64 {
        self.next_doc_id += 1;
        let id = self.next_doc_id;
        // 전환을 확인한 뒤에는 새 문서만 활성 상태로 유지한다.
        self.docs.clear();
        self.docs.insert(id, DocSession {
            path, disk_hash, text, info,
            gate: Default::default(),
            saves: Default::default(),
            saved_rev: 0,
            edited_rev: 0,
            save_gen: 0,
            version: 0,
            last_save: None,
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
