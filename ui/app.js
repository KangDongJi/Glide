// md-viewer 뷰어와 편집 UI. npm 없이 window.__TAURI__ 사용 (withGlobalTauri).
'use strict';

const T = window.__TAURI__;
const invoke = T.core.invoke;
const listen = T.event.listen;
const $ = (s) => document.querySelector(s);

const state = {
  localBase: '',
  platform: 'other',
  selftest: false,
  doc: null,                 // DocLoaded + 갱신분 { docId, name, rel, dirRel, grant, html, frontmatter, diskHash, textInfo }
  missing: false,
  remoteImagesAllowed: false,
};

/* ---------- 단축키: Cmd(macOS)와 Ctrl(Windows) 모두 (SPEC §7) ---------- */
function mod(e) { return e.metaKey || e.ctrlKey; }
function shortcutLabel(key) {
  const k = key === '\\' && state.platform === 'windows' ? '\\(₩)' : key;
  if (state.platform === 'macos') return `⌘${k}`;
  return `Ctrl+${k.replace('⇧', 'Shift+')}`;
}
function applyTooltips() {
  for (const el of document.querySelectorAll('[data-shortcut]')) {
    el.title = `${el.title} (${shortcutLabel(el.dataset.shortcut)})`;
  }
}
document.addEventListener('keydown', (e) => {
  if (!mod(e) || $('#choiceDialog').open) return;   // 확인 대화상자가 열려 있으면 전역 단축키 무시
  const k = e.key.toLowerCase();
  if (k === 'o' && e.shiftKey) { e.preventDefault(); invoke('pick_folder'); }
  else if (k === 'o') { e.preventDefault(); invoke('pick_open'); }
  else if (k === '\\') { e.preventDefault(); toggleSidebar(); }
  else if (k === 'p') { e.preventDefault(); printDoc(); }
});
function toggleSidebar() {
  const hidden = $('#layout').classList.toggle('no-side');
  $('#btnSidebar').setAttribute('aria-expanded', String(!hidden));
}

/* 인쇄: WKWebView는 window.print()를 무시하므로 네이티브 명령 사용 */
function printDoc() {
  invoke('print_doc').catch((err) => setStatus(`인쇄 실패: ${errText(err)}`));
}

/* 테마: 시스템(기본) → 라이트 → 다크. 선택은 이 기기에만 저장 */
const THEMES = ['system', 'light', 'dark'];
const THEME_LABEL = { system: '테마: 시스템 설정 따름', light: '테마: 라이트', dark: '테마: 다크' };
const THEME_ICON = { system: '#i-system', light: '#i-sun', dark: '#i-moon' };
function applyTheme(t) {
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.dataset.theme = t;
  const btn = $('#btnTheme');
  btn.querySelector('use').setAttribute('href', THEME_ICON[t]);
  btn.title = `${THEME_LABEL[t]} (클릭해 전환)`;
  btn.setAttribute('aria-label', THEME_LABEL[t]);
  try { localStorage.setItem('mdv.theme', t); } catch {}
}
function cycleTheme() {
  const cur = document.documentElement.dataset.theme || 'system';
  applyTheme(THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length]);
}

/* ---------- 문서 열기 ---------- */
// 열기 요청마다 번호를 매기고, 가장 마지막 요청의 응답만 채택한다 (늦게 온 이전 응답 무시).
let openSeq = 0;

/** OS·대화상자 요청: Rust가 보관한 일회성 요청 ID로만 연다 (루트 전환 가능) */
function openRequest(req) {
  return Editing.transition(() => req.folder ? openFolder(req) : loadDoc('open_doc', { requestId: req.requestId }, req.name));
}
/** 문서 안 상대 링크: 현재 루트 안에서만 (루트 전환 불가) */
function openLink(href) { const id = state.doc.docId; return Editing.transition(() => loadDoc('open_link', { docId:id, href }, href)); }
/** 트리에서 선택 */
function openInRoot(rel) { return Editing.transition(() => loadDoc('open_in_root', { rel }, rel)); }

async function openFolder(req) {
  const seq = ++openSeq;
  try {
    await invoke('open_folder', { requestId: req.requestId });
    if (seq !== openSeq) return;
    Editing.adopt(null);
    $('#writing').hidden = true;
    showEmpty('왼쪽 목록에서 문서를 선택하세요.');
    setStatus('');
  } catch (err) {
    if (seq === openSeq) setStatus(`폴더 열기 실패: ${errText(err)}`);
  }
}

async function loadDoc(cmd, args, label) {
  const seq = ++openSeq;
  setStatus(`여는 중… ${label}`);
  try {
    const d = await invoke(cmd, args);
    if (seq !== openSeq) return;           // 더 최근 열기 요청이 있음
    Editing.adopt(d);
    $('#writing').hidden = true;   // 이전 문서의 '작성 중' 표시가 남지 않게
    state.missing = false;
    state.remoteImagesAllowed = false;
    Viewer.resetAnchor();
    renderDoc(null);
    $('#content').scrollTop = 0;
    DocTree.setActive(d.rel);
    setStatus('');
    if (state.p2Case) P2SelfTest.run(state.p2Case);
    else if (state.selftest) SelfTest.onOpen();
  } catch (err) {
    if (seq !== openSeq) return;
    state.lastError = err;
    setStatus(`열기 실패: ${errText(err)}`);
  }
}

/** 본문만 교체한다 (location.reload 없음). anchor가 있으면 줄 대응표로 스크롤 복원 */
function renderDoc(anchorInfo) {
  const d = state.doc;
  Editing.refresh();

  // template에서 먼저 파싱: 이미지가 잘못된 주소로 먼저 요청되지 않도록 src를 바꾼 뒤 삽입
  const tpl = document.createElement('template');
  tpl.innerHTML = d.html;
  const remote = rewriteImages(tpl.content, d);

  const banners = $('#docBanners');
  banners.replaceChildren();
  if (state.missing) banners.appendChild(banner('파일이 삭제되었거나 이름이 바뀌었습니다. 마지막으로 읽은 내용을 표시합니다.'));
  if (d.textInfo.readOnly) banners.appendChild(banner(`읽기 전용: ${d.textInfo.readOnly}`));
  if (remote > 0) banners.appendChild(remoteBanner(remote));

  $('#docMeta').replaceChildren(...[Viewer.frontmatterNode(d.frontmatter)].filter(Boolean));
  $('#docBody').replaceChildren(tpl.content);
  renderStatusbar();
  if (anchorInfo) return Viewer.restoreAnchor(anchorInfo.anchor, anchorInfo.lineMap);
  return null;
}

function showEmpty(msg) {
  $('#docTitle').textContent = 'md-viewer';
  $('#docCrumb').textContent = '';
  document.title = 'md-viewer';
  $('#docBanners').replaceChildren();
  $('#docMeta').replaceChildren();
  const div = document.createElement('div');
  div.className = 'empty';
  const p = document.createElement('p');
  p.textContent = msg;
  div.appendChild(p);
  $('#docBody').replaceChildren(div);
  $('#statusbar').replaceChildren();
  DocTree.setActive('');
}

function renderStatusbar() {
  const d = state.doc;
  const bar = $('#statusbar');
  bar.replaceChildren();
  if (!d) return;
  const add = (text, cls) => { const s = document.createElement('span'); s.textContent = text; if (cls) s.className = cls; bar.appendChild(s); };
  const ti = d.textInfo;
  const enc = ti.encoding === 'CP949' ? 'CP949 (추정)' : ti.encoding === 'unknown' ? '인코딩 알 수 없음' : ti.encoding;
  add(`${enc}${ti.bom ? ' BOM' : ''}`, ti.encoding === 'UTF-8' ? '' : 'warn');
  add(ti.eol === 'mixed' ? '개행 혼합' : ti.eol === 'none' ? '개행 없음' : ti.eol, ti.eol === 'mixed' ? 'warn' : '');
  if (ti.readOnly) add('읽기 전용', 'warn');
  add(d.rel);
}

/** 상대 이미지 → mdlocal URL, 원격 이미지는 기본 차단 (SPEC §2.4). 차단한 원격 이미지 수를 반환 */
function rewriteImages(root, d) {
  const base = `${state.localBase}/${d.grant}/${d.dirRel ? d.dirRel.split('/').map(encodeURIComponent).join('/') + '/' : ''}`;
  let remote = 0;
  for (const img of root.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    if (/^https?:/i.test(src)) {
      if (!state.remoteImagesAllowed) {
        img.dataset.remoteSrc = src;
        img.removeAttribute('src');
        img.classList.add('blocked');
        img.alt = `원격 이미지 차단됨: ${src}`;
        remote++;
      }
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) {
      img.removeAttribute('src');            // data:, file:, 기타 스킴은 쓰지 않음
      continue;
    }
    try {
      img.src = new URL(src, base).href;
    } catch { img.removeAttribute('src'); }
    img.addEventListener('error', () => {
      const ph = document.createElement('span');
      ph.className = 'img-missing';
      ph.textContent = `이미지를 표시할 수 없음: ${src}`;
      img.replaceWith(ph);
    }, { once: true });
  }
  return remote;
}

function banner(text) {
  const b = document.createElement('div');
  b.className = 'banner';
  b.textContent = text;
  return b;
}
function remoteBanner(n) {
  const b = banner(`이 문서의 원격 이미지 ${n}개를 차단했습니다. `);
  const btn = document.createElement('button');
  btn.textContent = '원격 이미지 보기';
  btn.onclick = () => setStatus('원격 이미지 허용은 P3a에서 지원합니다');
  b.appendChild(btn);
  return b;
}

/* ---------- 외부 변경 (SPEC §5.3, §6.1) ---------- */
function onExternalChange(ch) {
  if (!state.doc || ch.docId !== state.doc.docId) return;   // 다른 문서의 늦은 이벤트
  if (!Editing.external(ch)) return;
  const receivedAt = Date.now() / 1000;
  const anchor = Viewer.captureAnchor();
  Object.assign(state.doc, { html: ch.html, frontmatter: ch.frontmatter, diskHash: ch.diskHash, textInfo: ch.textInfo });
  state.missing = false;
  const el = renderDoc({ anchor, lineMap: ch.lineMap });
  const renderedAt = Date.now() / 1000;
  setStatus(`외부 변경 반영 ${new Date().toLocaleTimeString()}`);
  if (state.selftest && !state.p2Case) SelfTest.onChange(anchor, el, { emittedAt: ch.emittedAt ?? null, receivedAt, renderedAt });
}

/* ---------- 링크 처리: WebView 안 이동은 하지 않는다 (SPEC §6.4) ---------- */
document.addEventListener('click', (e) => {
  const a = e.target.closest('#doc a[href]');
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute('href');
  if (href.startsWith('#')) {
    let id = href.slice(1);
    try { id = decodeURIComponent(id); } catch { /* 잘못된 퍼센트 인코딩은 원문 그대로 */ }
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (/^(https?|mailto):/i.test(href)) { invoke('open_external', { url: href }); return; }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return;           // 그 밖의 스킴은 무시
  const [relPath] = href.split('#');
  if (/\.(md|markdown)$/i.test(relPath) && state.doc) openLink(relPath);
});

function setStatus(t) { $('#status').textContent = t; }
function errText(err) { return err && err.message ? err.message : String(err); }

/* ---------- 디버그 빌드 전용 자체 검증 (MDV_SELFTEST) ---------- */
const SelfTest = (() => {
  let changes = 0;
  let missingCount = 0;
  let lastTiming = null;
  let settleTimer = null;
  let reference = null;   // 앵커 시험 기준: 화면 최상단 블록의 텍스트

  const topBlock = () => {
    const a = Viewer.captureAnchor();
    if (!a) return null;
    const el = Viewer.blockAtOrAfter(a.line);
    return { line: a.line, ratio: Math.round(a.ratio * 100) / 100, text: (el?.textContent || '').trim().slice(0, 60) };
  };

  async function onOpen() {
    const d = state.doc;
    if (d.name.startsWith('anchor')) {
      // 앵커 시험: 60번째 문단으로 스크롤한 뒤 기준을 기록
      await new Promise((r) => setTimeout(r, 300));
      const target = Viewer.blocks().find((b) => (b.textContent || '').includes('문단 60 '));
      if (target) Viewer.scrollToBlock(target, 0.5);
      await new Promise((r) => setTimeout(r, 200));
      reference = topBlock();
      await invoke('debug_report', { report: { phase: 'ready', changes, top: reference } });
      return;
    }
    await securityReport();
  }

  let lastCapture = null;
  function changeReport() {
    const blocks = Viewer.blocks();
    return {
      phase: 'change', changes, reference, top: topBlock(), captured: lastCapture,
      tail: (blocks[blocks.length - 1]?.textContent || '').trim().slice(-60),
      writing: !$('#writing').hidden, status: $('#status').textContent,
      missing: state.missing, missingCount,
      emittedAt: lastTiming?.emittedAt ?? null,
      receivedAt: lastTiming?.receivedAt ?? null,
      renderedAt: lastTiming?.renderedAt ?? null,
      encoding: state.doc.textInfo,
    };
  }

  async function onChange(anchor, el, timing) {
    changes++;
    lastTiming = timing || { emittedAt: null, receivedAt: null, renderedAt: Date.now() / 1000 };
    lastCapture = { anchor, restoredStart: el ? Viewer.startLine(el) : null, scrollTop: $('#content').scrollTop };
    const n = changes;
    clearTimeout(settleTimer);
    // 즉시 한 번(수렴 시간 측정), 보정(rAF·300ms) 이후 한 번 더(최종 스크롤 위치)
    await invoke('debug_report', { report: changeReport() });
    settleTimer = setTimeout(() => {
      if (n === changes) invoke('debug_report', { report: changeReport() });
    }, 400);
  }

  async function onMissing() {
    missingCount++;
    await invoke('debug_report', { report: changeReport() });
  }

  async function onWriting() {
    if (changes > 0) await invoke('debug_report', { report: changeReport() });
  }

  function probeImage(url) {
    return new Promise((resolve) => {
      const img = new Image();
      const done = (ok) => resolve({ url, loaded: ok, width: img.naturalWidth });
      img.onload = () => done(true);
      img.onerror = () => done(false);
      img.src = url;
      setTimeout(() => done(false), 3000);
    });
  }

  async function securityReport() {
    await new Promise((r) => setTimeout(r, 1500));
    const doc = $('#doc');
    const d = state.doc;
    const base = `${state.localBase}/${d.grant}/`;
    const unpermitted = await invoke('debug_unpermitted').then((v) => ({ allowed: true, v }), (e) => ({ allowed: false, error: String(e) }));
    const newWindow = (() => { try { return window.open('https://example.com/') === null ? 'blocked' : 'opened'; } catch { return 'threw'; } })();
    const before = location.href;
    try { location.assign(`${base}images/logo.png`); } catch {}
    await new Promise((r) => setTimeout(r, 500));
    const linkEscape = await invoke('open_link', { docId: d.docId, href: '../outside.md' }).then(() => 'opened', (e) => e.code);
    const forgedRequest = await invoke('open_doc', { requestId: 999999 }).then(() => 'opened', (e) => e.code);
    const report = {
      platform: state.platform,
      documentTitle: document.title,
      docName: d.name,
      textInfo: d.textInfo,
      treeRows: document.querySelectorAll('.tree-row').length,
      treeActive: $('.tree-row.active')?.title ?? null,
      frontmatterTable: [...doc.querySelectorAll('.frontmatter dt')].map((dt) => dt.textContent),
      security: {
        unpermittedCommand: unpermitted,
        newWindow,
        topLevelMdlocalNavigation: location.href === before ? 'blocked' : `navigated:${location.href}`,
        linkOutsideRoot: linkEscape,
        forgedOpenRequest: forgedRequest,
      },
      scriptElementsInDoc: doc.querySelectorAll('script').length,
      elementsWithOnAttrs: [...doc.querySelectorAll('*')].filter((el) => [...el.attributes].some((a) => /^on/i.test(a.name))).length,
      javascriptHrefs: [...doc.querySelectorAll('a[href]')].filter((a) => /^\s*javascript:/i.test(a.getAttribute('href'))).length,
      images: [...doc.querySelectorAll('img')].map((i) => ({ alt: i.alt, loaded: i.complete && i.naturalWidth > 0 })),
      placeholders: [...doc.querySelectorAll('.img-missing')].map((e) => e.textContent),
      probes: (await Promise.all([
        probeImage(`${base}images/logo.png`),
        probeImage(`${base}%2E%2E/outside-secret.png`),
        probeImage(`${base}images/escape-link.png`),
        probeImage(`${state.localBase}/wrong-grant/images/logo.png`),
        probeImage(`${base}security.md`),
      ])).map((p) => p.loaded),
    };
    await invoke('debug_report', { report });
  }

  return { onOpen, onChange, onMissing, onWriting };
})();

/* ---------- 시작 ---------- */
(async function init() {
  $('#btnOpen').onclick = () => invoke('pick_open');
  $('#btnFolder').onclick = () => invoke('pick_folder');
  $('#emptyOpen')?.addEventListener('click', () => invoke('pick_open'));
  $('#emptyFolder')?.addEventListener('click', () => invoke('pick_folder'));
  $('#btnSidebar').onclick = toggleSidebar;
  $('#btnPrint').onclick = printDoc;
  $('#btnTheme').onclick = cycleTheme;
  let savedTheme = 'system';
  try { savedTheme = localStorage.getItem('mdv.theme') || 'system'; } catch {}
  applyTheme(THEMES.includes(savedTheme) ? savedTheme : 'system');
  await Editing.init();
  DocTree.init({ onOpen: openInRoot });

  // 리스너를 먼저 등록한 뒤 app_ready를 부른다: 준비 전 요청은 응답으로, 이후 요청은 이벤트로 정확히 한 번 (SPEC §8.1)
  await listen('open://request', (ev) => openRequest(ev.payload));
  await listen('workspace://tree', (ev) => DocTree.setData(ev.payload));
  await listen('workspace://status', (ev) => setStatus(ev.payload));
  await listen('doc://conflict', (ev) => onExternalChange(ev.payload));
  await listen('doc://external-change', (ev) => onExternalChange(ev.payload));
  await listen('doc://status', (ev) => { if (state.doc && ev.payload.docId === state.doc.docId) setStatus(ev.payload.message); });
  await listen('doc://missing', (ev) => {
    if (!state.doc || ev.payload.docId !== state.doc.docId) return;
    state.missing = true;
    const anchor = Viewer.captureAnchor();
    renderDoc({ anchor, lineMap: null });
    if (state.selftest && !state.p2Case) SelfTest.onMissing();
  });
  await listen('doc://writing', (ev) => {
    if (state.doc && ev.payload.docId === state.doc.docId) $('#writing').hidden = !ev.payload.active;
    if (state.selftest && !state.p2Case) SelfTest.onWriting();
  });

  const info = await invoke('app_ready');
  state.localBase = info.localBase;
  state.platform = info.platform;
  state.selftest = info.selftest;
  state.p2Case = info.p2Case;
  if (info.recoveries.length) Editing.ask('복구 사본', info.recoveries.join('\n'), [['','확인']]);
  applyTooltips();
  $('#emptyHint').textContent = `${shortcutLabel('O')} 파일 열기 · ${shortcutLabel('⇧O')} 폴더 열기`;
  if (info.pending.length) openRequest(info.pending[0]);   // 나머지 대기 목록 표시는 P4
})();
