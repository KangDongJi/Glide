// MarkGlide 뷰어와 편집 UI. npm 없이 window.__TAURI__ 사용 (withGlobalTauri).
'use strict';

const T = window.__TAURI__;
const invoke = T.core.invoke;
const listen = T.event.listen;
const $ = (s) => document.querySelector(s);
const APP_NAME = document.title;

const state = {
  localBase: '',
  platform: 'other',
  selftest: false,
  doc: null,                 // DocLoaded + 갱신분 { docId, name, rel, dirRel, grant, html, frontmatter, diskHash, textInfo }
  missing: false,
  writing: false,
  remoteImagesAllowed: false,
  cspViolations: [],
};
function modalOpen() { return !!$('dialog:modal'); }

document.addEventListener('securitypolicyviolation', (e) => {
  state.cspViolations.push({
    directive: e.violatedDirective || e.effectiveDirective,
    blockedURI: e.blockedURI,
    sourceFile: e.sourceFile,
    lineNumber: e.lineNumber,
  });
});

/* ---------- 단축키: Cmd(macOS)와 Ctrl(Windows) 모두 (SPEC §7) ---------- */
function mod(e) { return e.metaKey || e.ctrlKey; }
function shortcutLabel(key) {
  const k = key === '\\' && state.platform === 'windows' ? '\\(₩)' : key;
  if (state.platform === 'macos') return `⌘${k}`;
  return `Ctrl+${k.replace('⇧', 'Shift+')}`;
}
function applyTooltips() {
  for (const el of document.querySelectorAll('[data-shortcut]')) {
    el.dataset.baseTitle ??= el.title;
    el.title = `${el.dataset.baseTitle} (${shortcutLabel(el.dataset.shortcut)})`;
  }
}
function isBackslashKey(e) {
  return e.code === 'Backslash' || e.key === '\\' || e.key === '|' || e.key === '₩';
}
// 캡처 단계에서 앱 전역 단축키를 처리해 CM6 편집기 기본 바인딩(Cmd/Ctrl+Shift+\ 괄호 이동 등)과
// 충돌·중복 실행되지 않게 한다 (SPEC §7).
document.addEventListener('keydown', (e) => {
  if (modalOpen() || e.isComposing || e.keyCode === 229) return;
  if (e.key === 'F7') {
    e.preventDefault();
    e.stopPropagation();
    if (typeof Enhance !== 'undefined') Enhance.jumpChange(e.shiftKey ? -1 : 1);
    return;
  }
  // 문서 이동 히스토리: Alt+←/→는 어디서든, macOS Cmd+[/]는 편집기 포커스 밖에서만 (CM6 들여쓰기 보존, SPEC §7)
  if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    e.stopPropagation();
    if (typeof P4 !== 'undefined') (e.key === 'ArrowLeft' ? P4.goBack() : P4.goForward());
    return;
  }
  if (!mod(e)) return;
  const k = e.key.toLowerCase();
  const inEditor = $('#editor')?.contains(e.target);
  if (state.platform === 'macos' && e.metaKey && !e.shiftKey && !e.altKey && !inEditor && (e.key === '[' || e.key === ']')) {
    e.preventDefault();
    e.stopPropagation();
    if (typeof P4 !== 'undefined') (e.key === '[' ? P4.goBack() : P4.goForward());
    return;
  }
  if (k === 'k' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); if (typeof P4 !== 'undefined') P4.openQuickOpen(); }
  else if (k === 'w' && !e.shiftKey && state.platform === 'windows') { e.preventDefault(); e.stopPropagation(); closeAppWindow(); }
  else if (k === 'f' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); if (typeof P4 !== 'undefined') P4.openWorkspaceSearch(); }
  else if (k === 'o' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); invoke('pick_folder'); }
  else if (k === 'o' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); invoke('pick_open'); }
  else if (isBackslashKey(e) && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); toggleSidebar(); }
  else if (isBackslashKey(e) && e.shiftKey) { e.preventDefault(); e.stopPropagation(); if (typeof Enhance !== 'undefined') Enhance.toggleRightPanel(); }
  else if (k === 'e' && e.shiftKey && !e.altKey) { e.preventDefault(); e.stopPropagation(); openInEditor(); }
  else if (k === 'p' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); printDoc(); }
  else if (k === 'l' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); cycleDocWidth(); }
  else if (k === 'd' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); cycleTheme(); }
  else if (k === 'b' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); if (typeof Enhance !== 'undefined') Enhance.setTailFollow(!Enhance.isTailFollow()); }
  else if ((e.key === '.' || e.key === '>') && e.shiftKey) { e.preventDefault(); e.stopPropagation(); DocTree.toggleShowHidden(); }
}, true);
function setSidebarHidden(hidden, persist = true) {
  if (hidden && !$('#workspaceMenu').hidden) {
    closePopupMenu();
    $('#btnSidebar').focus({ preventScroll: true });
  }
  $('#layout').classList.toggle('no-side', !!hidden);
  $('#btnSidebar').setAttribute('aria-expanded', String(!hidden));
  $('#btnSidebar use').setAttribute('href', hidden ? '#i-sidebar-closed' : '#i-sidebar');
  if (persist && typeof P4 !== 'undefined') P4.saveSession({ sidebarHidden: !!hidden });
}
function toggleSidebar() {
  const hidden = !$('#layout').classList.contains('no-side');
  setSidebarHidden(hidden, true);
}

/* 본문 폭 3단계: 좁게(640px) · 보통(780px) · 넓게(1080px). 화면·인쇄 같은 규칙, 기기별 저장 (SPEC §6.5, §10 P3a+ ⑥) */
const DOC_WIDTHS = ['narrow', 'normal', 'wide'];
const DOC_WIDTH_LABEL = { narrow: '본문 폭: 좁게 (640px)', normal: '본문 폭: 보통 (780px)', wide: '본문 폭: 넓게 (1080px)' };
function applyDocWidth(w, persist = true) {
  const next = DOC_WIDTHS.includes(w) ? w : 'normal';
  document.documentElement.dataset.docWidth = next;
  const btn = $('#btnWidth');
  if (btn) {
    btn.dataset.baseTitle = DOC_WIDTH_LABEL[next];
    btn.title = btn.dataset.shortcut ? `${DOC_WIDTH_LABEL[next]} (${shortcutLabel(btn.dataset.shortcut)})` : DOC_WIDTH_LABEL[next];
    btn.setAttribute('aria-label', DOC_WIDTH_LABEL[next]);
  }
  if (persist) {
    try { localStorage.setItem('mdv.docWidth', next); } catch {}
    if (typeof P4 !== 'undefined') P4.saveSession({ docWidth: next });
  }
}
function cycleDocWidth() {
  const cur = document.documentElement.dataset.docWidth || 'normal';
  applyDocWidth(DOC_WIDTHS[(DOC_WIDTHS.indexOf(cur) + 1) % DOC_WIDTHS.length]);
}

/* 인쇄: WKWebView는 window.print()를 무시하므로 네이티브 명령 사용. 인쇄 전 다이어그램 줌 리셋 (SPEC §4.4) */
function printDoc() {
  if (!state.doc) return;
  if (typeof Diagram !== 'undefined') Diagram.resetAllZoom();
  invoke('print_doc').catch((err) => setStatus(`인쇄 실패: ${errText(err)}`));
}

const nativeMenuActions = new Map([
  ['open', () => invoke('pick_open')],
  ['folder', () => invoke('pick_folder')],
  ['save', () => Editing.save()],
  ['save-as', () => Editing.saveAs()],
  ['print', printDoc],
  ['close-tab', () => Editing.exclusive(Tabs.closeActive)],
  ['edit-mode', () => Editing.changeMode()],
  ['find', () => Editing.findInDocument()],
  ['search', () => P4.openWorkspaceSearch()],
  ['quick', () => P4.openQuickOpen()],
  ['sidebar', toggleSidebar],
  ['right', () => Enhance.toggleRightPanel()],
  ['width', cycleDocWidth],
  ['theme', cycleTheme],
]);

/* 테마: 시스템(기본) → 라이트 → 다크. 선택은 이 기기에만 저장 */
const THEMES = ['system', 'light', 'dark'];
const THEME_LABEL = { system: '테마: 시스템 설정 따름', light: '테마: 라이트', dark: '테마: 다크' };
const THEME_ICON = { system: '#i-system', light: '#i-sun', dark: '#i-moon' };
function applyTheme(t, persist = true) {
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.dataset.theme = t;
  const btn = $('#btnTheme');   // 툴바에서 문서 메뉴로 옮김(SPEC §6.5). 버튼이 없으면 건너뜀
  if (btn) {
    btn.querySelector('use').setAttribute('href', THEME_ICON[t]);
    btn.dataset.baseTitle = THEME_LABEL[t];
    btn.title = btn.dataset.shortcut ? `${THEME_LABEL[t]} (${shortcutLabel(btn.dataset.shortcut)})` : THEME_LABEL[t];
    btn.setAttribute('aria-label', THEME_LABEL[t]);
  }
  if (persist) {
    try { localStorage.setItem('mdv.theme', t); } catch {}
    if (typeof P4 !== 'undefined') P4.saveSession({ theme: t });
  }
  if (typeof Diagram !== 'undefined') Diagram.onThemeChange();
  Enhance.refreshSourceMinimap();
}
function cycleTheme() {
  const cur = document.documentElement.dataset.theme || 'system';
  applyTheme(THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length]);
}

/* 외부 편집기 선택과 문서 원문 이동 (SPEC §14.3–14.4) */
const EXTERNAL_EDITORS = Object.freeze({
  system: '시스템 기본 앱', vscode: 'VS Code', cursor: 'Cursor', zed: 'Zed',
});
let externalEditor = 'system';

function applyExternalEditor(editor, persist = false) {
  if (!Object.hasOwn(EXTERNAL_EDITORS, editor)) return;
  externalEditor = editor;
  if (persist) P4.saveSession({ editor });
}

async function chooseExternalEditor() {
  const choices = Object.entries(EXTERNAL_EDITORS).map(([editor, name]) =>
    [editor, editor === externalEditor ? name + ' (선택됨)' : name, editor === externalEditor ? 'primary' : '']);
  choices.push(['', '취소', '']);
  const editor = await Editing.ask('외부 편집기 선택', '이 기기에서 문서를 열 편집기를 선택하세요.', choices);
  if (editor) applyExternalEditor(editor, true);
}

async function openInEditor(line) {
  const doc = state.doc;
  if (!doc || state.missing) return;
  const target = line ?? (Editing.isEditing() ? Editor.getCursorLine() : Viewer.captureAnchor()?.line ?? 1);
  if (doc.rev !== doc.savedRev || doc.conflict || doc.confirmOverwrite) {
    const proceed = await Editing.ask('외부 편집기에서 열기',
      '저장하지 않은 변경은 외부 편집기에 보이지 않습니다.',
      [['save', '저장 후 열기'], ['disk', '그냥 열기'], ['', '취소']]);
    if (!proceed || state.doc !== doc) return;
    if (proceed === 'save' && (!await Editing.save() || doc.rev !== doc.savedRev || doc.conflict)) return;
  }
  if (state.doc !== doc || state.missing) return;
  const source = doc.baseText ?? doc.text;
  const lineCount = Math.max(1, source.split('\n').length - Number(source.endsWith('\n')));
  try {
    await invoke('open_in_editor', {
      docId: doc.docId, line: Math.max(1, Math.min(lineCount, target)), editor: externalEditor,
    });
  } catch (err) {
    if (state.doc === doc) setStatus(errText(err));
  }
}

async function openFlowSource(line, {external = false} = {}) {
  if (external) return openInEditor(line);
  const doc = state.doc;
  if (!doc) return;
  if (doc.textInfo.readOnly) {
    const block = Viewer.blockAtOrAfter(line);
    if (block) Viewer.scrollToBlock(block, 0.15);
    return;
  }
  try {
    await Editing.revealSource(line);
  } catch (err) {
    if (state.doc === doc) setStatus(errText(err));
  }
}

/* 문서 동작 메뉴: 아이콘 버튼과 숨은 섹션 동작의 메뉴 경로 (SPEC §10 P3a+ ⑧) */
let openMenu = null;

function closePopupMenu(restoreFocus = false) {
  if (!openMenu) return;
  const { menu, trigger, restore } = openMenu;
  openMenu = null;
  menu.hidden = true;
  trigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) restore();
}

function menuItems(menu) { return [...menu.querySelectorAll('[role="menuitem"]:not(:disabled)')]; }

function showPopupMenu(menu, trigger, { last = false, restore = () => trigger?.focus() } = {}) {
  closePopupMenu();
  openMenu = { menu, trigger, restore };
  menu.hidden = false;
  trigger?.setAttribute('aria-expanded', 'true');
  menuItems(menu.querySelector('.menu-categories') || menu).at(last ? -1 : 0)?.focus();
}

document.addEventListener('pointerdown', (e) => {
  if (openMenu && !openMenu.menu.contains(e.target) && !openMenu.trigger?.contains(e.target)) closePopupMenu();
});
document.addEventListener('focusin', (e) => {
  if (openMenu && !openMenu.menu.contains(e.target) && !openMenu.trigger?.contains(e.target)) closePopupMenu();
});
document.addEventListener('keydown', (e) => {
  if (!openMenu?.menu.contains(e.target)) return;
  if (e.key === 'Tab' || e.key === 'Escape') {
    closePopupMenu(true);
    if (e.key === 'Escape') e.preventDefault();
    return;
  }
  const categories = openMenu.menu.querySelector('.menu-categories');
  const actions = openMenu.menu.querySelector('.menu-actions');
  if (categories && e.key === 'ArrowRight' && categories.contains(e.target)) {
    e.preventDefault(); menuItems(actions)[0]?.focus(); return;
  }
  if (categories && e.key === 'ArrowLeft' && actions.contains(e.target)) {
    e.preventDefault(); categories.querySelector('[aria-expanded="true"]')?.focus(); return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const list = categories ? (categories.contains(e.target) ? categories : actions) : openMenu.menu;
  const items = menuItems(list);
  const index = items.indexOf(document.activeElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 :
    (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
});
function renderAppMenu() {
  const menu = $('#appMenu');
  if (!menu) return;
  const hasDoc = !!state.doc;
  const hasSec = hasDoc && !!Enhance.currentSectionHeading();
  const curWidth = document.documentElement.dataset.docWidth || 'normal';
  const curTheme = document.documentElement.dataset.theme || 'system';
  const groups = [
    ['파일', [
      ['파일 열기', () => invoke('pick_open'), 'O'],
      ['폴더 열기', () => invoke('pick_folder'), '⇧O'],
      ['외부 편집기에서 열기', () => openInEditor(), '⇧E', !hasDoc || state.missing],
      [`외부 편집기 선택 · ${EXTERNAL_EDITORS[externalEditor]}`, chooseExternalEditor],
      ['저장', () => Editing.save(), 'S', !hasDoc],
      ['다른 이름으로 저장', () => Editing.saveAs(), '⇧S', !hasDoc],
      ['인쇄 / PDF 저장', printDoc, 'P', !hasDoc],
      ['단일 HTML로 내보내기', () => P5.exportSingleHtml(), '', !hasDoc],
      ['탭 닫기', () => Editing.exclusive(Tabs.closeActive), 'W', !hasDoc],
      ['닫은 탭 다시 열기', () => Editing.exclusive(Tabs.reopen), '⇧T'],
      [Tabs.isAutoOpen() ? '새 문서 자동 열기 끄기' : '새 문서 자동 열기', () => Tabs.setAutoOpen(!Tabs.isAutoOpen(), true)],
      ['창 닫기', closeAppWindow],
    ]],
    ['편집', [
      ['읽기·편집 전환', () => Editing.changeMode(), 'E', !hasDoc],
      ['문서에서 찾기', () => Editing.findInDocument(), 'F', !hasDoc],
      ['빠른 열기', () => P4.openQuickOpen(), 'K'],
      ['폴더 내용 검색', () => P4.openWorkspaceSearch(), '⇧F'],
    ]],
    ['보기', [
      ['파일 트리 표시/숨기기', toggleSidebar, '\\'],
      [Enhance.isMinimapEnabled() ? '미니맵 숨기기' : '미니맵 표시', () => Enhance.toggleRightPanel(), '⇧\\'],
      [Editing.isSplitRequested() ? '원문만 보기' : '원문·미리보기 나란히 보기', () => Editing.toggleSplit(), '', !hasDoc],
      ['변경 기록', () => {
        $('#timelineDialog').showModal();
        AgentTools.refresh(true);
      }, '', !hasDoc],
      [DocTree.isShowHidden() ? '숨김 폴더 숨기기' : '숨김 폴더 표시', () => DocTree.toggleShowHidden(), '⇧.'],
      [`본문 폭 · ${DOC_WIDTH_LABEL[curWidth].replace('본문 폭: ', '')}`, cycleDocWidth, '⇧L'],
      [`테마 · ${THEME_LABEL[curTheme].replace('테마: ', '')}`, cycleTheme, '⇧D'],
      [Enhance.isTailFollow() ? '새 내용 따라가기 끄기' : '새 내용 따라가기', () => Enhance.setTailFollow(!Enhance.isTailFollow()), '⇧B', !hasDoc],
      [Editing.isSync() ? '스크롤 연동 끄기' : '스크롤 연동 켜기', () => Editing.toggleSync(), '⇧Y', !Editing.isEditing()],
    ]],
    ['이동', [
      ['뒤로', () => P4.goBack(), '', !P4.canGoBack()],
      ['앞으로', () => P4.goForward(), '', !P4.canGoForward()],
      ['현재 섹션 접기/펼치기', () => Enhance.toggleCurrentSectionFold(), '', !hasSec],
      ['현재 섹션을 외부 편집기에서 열기', () => {
        const heading = Enhance.currentSectionHeading();
        if (heading) return openInEditor(Viewer.startLine(heading));
      }, '', !hasSec || state.missing],
      ['현재 섹션 원문 복사', () => Enhance.copyCurrentSection(), '', !hasSec],
      ['현재 섹션 앵커 복사', () => Enhance.copyCurrentSectionAnchor(), '', !hasSec],
    ]],
  ];
  const categories = document.createElement('div');
  categories.className = 'menu-categories';
  categories.setAttribute('role', 'group');
  categories.setAttribute('aria-label', '메뉴 분류');
  const actions = document.createElement('div');
  actions.className = 'menu-actions';
  actions.id = 'appMenuActions';
  actions.setAttribute('role', 'group');
  menu.replaceChildren(categories, actions);

  function renderActions(category, label, commands) {
    categories.querySelector('[aria-expanded="true"]')?.setAttribute('aria-expanded', 'false');
    category.setAttribute('aria-expanded', 'true');
    actions.setAttribute('aria-label', label);
    actions.replaceChildren();
    for (const [command, run, key, disabled] of commands) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'app-menu-item';
      item.setAttribute('role', 'menuitem');
      item.tabIndex = -1;
      item.disabled = !!disabled;
      const text = document.createElement('span');
      text.textContent = command;
      item.appendChild(text);
      if (key) {
        const shortcut = document.createElement('kbd');
        shortcut.className = 'app-menu-kbd';
        shortcut.textContent = shortcutLabel(key);
        item.appendChild(shortcut);
      }
      item.onclick = () => { closePopupMenu(true); run(); };
      actions.appendChild(item);
    }
  }

  for (const [label, commands] of groups) {
    const category = document.createElement('button');
    category.type = 'button';
    category.className = 'app-menu-item';
    category.setAttribute('role', 'menuitem');
    category.setAttribute('aria-controls', actions.id);
    category.setAttribute('aria-expanded', 'false');
    category.tabIndex = -1;
    category.textContent = label;
    const select = () => renderActions(category, label, commands);
    category.addEventListener('pointerenter', select);
    category.addEventListener('focus', select);
    category.onclick = () => { select(); menuItems(actions)[0]?.focus(); };
    categories.appendChild(category);
  }

}
function toggleAppMenu(last = false) {
  const menu = $('#appMenu');
  const btn = $('#btnMenu');
  if (!menu || !btn) return;
  if (menu.hidden) {
    renderAppMenu();
    showPopupMenu(menu, btn, { last });
  } else {
    closePopupMenu(true);
  }
}

function setLinksOpen(open, restore = false) {
  const toggle = $('#btnLinks');
  const pane = $('#linksPane');
  pane.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  if (open) {
    pane.style.right = `${Math.max(8, innerWidth - toggle.getBoundingClientRect().right)}px`;
    P5.onLinksTabActivated();
  }
  if (restore) toggle.focus();
}

function closeAppWindow() {
  T.window.getCurrentWindow().close().catch((error) => setStatus(errText(error)));
}

function initWindowControls() {
  if (state.platform !== 'windows') return;
  const window = T.window.getCurrentWindow();
  const maximize = $('#btnMaximize');
  const update = async () => {
    const maximized = await window.isMaximized();
    const label = maximized ? '창 복원' : '창 최대화';
    maximize.title = label;
    maximize.setAttribute('aria-label', label);
    maximize.querySelector('use').setAttribute('href', maximized ? '#i-window-restore' : '#i-window-max');
  };
  const report = (error) => setStatus(errText(error));
  $('#windowControls').hidden = false;
  $('#btnMinimize').onclick = () => window.minimize().catch(report);
  maximize.onclick = () => window.toggleMaximize().then(update).catch(report);
  $('#btnWindowClose').onclick = closeAppWindow;
  window.onResized(() => update().catch(report)).catch(report);
  update().catch(report);
}

/* ---------- 문서 열기 ---------- */
// 열기 요청마다 번호를 매기고, 가장 마지막 요청의 응답만 채택한다 (늦게 온 이전 응답 무시).
let openSeq = 0;
let workspaceTree = null;
let folderView = null;

function setStartupStatus(message) {
  if (!$('#startupLoading').hidden) $('#startupStatus').textContent = message;
}

function finishStartup() {
  $('#startupLoading').hidden = true;
  $('#docBody').removeAttribute('aria-busy');
}

/** 루트 전환이 필요한 요청은 확인 전까지 Rust에 일회성 ID를 남긴다. */
function openRequest(req, opts = {}) {
  return Editing.exclusive(async () => {
    const { requestId, name, folder } = req;
    const run = async (allowRootSwitch) => folder
      ? openFolder({requestId, allowRootSwitch})
      : loadDoc('open_doc', {requestId, allowRootSwitch}, name, opts);
    const oldRoot = Tabs.getRoot();
    Tabs.suspendSession();
    try {
      try {
        await run(false);
      } catch (err) {
        if (err.code !== 'RootSwitchRequired') throw err;
        if (opts.sameRootOnly) {
          P4.enqueuePending([req]);
          return false;
        }
        if (!await Tabs.confirmAll()) return false;
        await Tabs.saveSession(true);
        await run(true);
      }
      if (oldRoot !== Tabs.getRoot()) {
        const session = await invoke('session_load');
        await Tabs.restore(session.tabs, state.doc?.rel);
      }
    } finally {
      Tabs.resumeSession();
      Tabs.saveSession();
    }
    return true;
  });
}
async function openBatch(requests) {
  if (requests.length === 0) return;
  if (requests.length === 1) return openRequest(requests[0]);
  await openRequest(requests[0], {newTab:true});
  for (const request of requests.slice(1)) {
    await openRequest(request, {newTab:true, sameRootOnly:true});
  }
}

function openLink(href, fragment = '', opts = {}) {
  const doc = state.doc;
  return Editing.exclusive(() => {
    if (doc !== state.doc) return false;
    return loadDoc('open_link', { docId: doc.docId, href }, fragment ? href + '#' + fragment : href, { ...opts, fragment });
  });
}
function openInRoot(rel, opts = {}) { return Editing.exclusive(() => loadDoc('open_in_root', { rel }, rel, opts)); }

async function openFolder(args) {
  setStartupStatus('작업 폴더를 여는 중…');
  try {
    const res = await invoke('open_folder', args);
    finishStartup();
    P4.onTreeRoot(res.rootName, res.rootGen);
    if (res.switched || !state.doc) {
      Tabs.reset(res.rootGen);
      state.writing = state.missing = false;
      $('#writing').hidden = true;
      folderView = res;
      if (workspaceTree?.rootGen !== res.rootGen) DocTree.setLoading(res.rootName);
      showEmpty();
      if (typeof P5 !== 'undefined') P5.onWorkspaceCleared();
    }
    P4.refreshSessionRecent();
    setStatus('');
    if (state.selftest && !state.p2Case) SelfTest.onFolderOpen(res);
    return true;
  } catch (err) {
    if (err.code === 'RootSwitchRequired') throw err;
    setStatus('폴더 열기 실패: ' + errText(err));
    return false;
  }
}

async function loadDoc(cmd, args, label, opts = {}) {
  const seq = ++openSeq;
  setStartupStatus('문서를 여는 중…');
  setStatus(`여는 중… ${label}`);
  try {
    const result = await invoke(cmd, { ...args, replaceDocId: Tabs.slot(!!opts.newTab) });
    if (seq !== openSeq) return false;
    finishStartup();
    const doc = await Tabs.opened(result, opts);
    if (doc === state.doc) {
      if (state.p2Case) P2SelfTest.run(state.p2Case);
      else if (state.selftest && !state.p11Case) SelfTest.onOpen();
    }
    return true;
  } catch (err) {
    if (err.code === 'RootSwitchRequired') throw err;
    if (seq !== openSeq) return false;
    state.lastError = err;
    if (!opts.quiet) setStatus('열기 실패: ' + errText(err));
    if (state.selftest && !state.p2Case) {
      invoke('debug_report', { report: { phase:'open-error', code:err?.code || null, message:errText(err), hasDoc:!!state.doc } });
    }
    return false;
  }
}

function showActiveDoc(d, opts = {}) {
  folderView = null;
  P4.closeWorkspaceSearch();
  setLinksOpen(false);
  $('#timelineDialog').close();
  d.externalBadge = false;
  state.writing = !!d.writing;
  $('#writing').hidden = !state.writing;
  state.missing = !!d.missing;
  state.remoteImagesAllowed = !!d.remoteAllowed;
  state.remoteBase = d.remoteBase ?? null;
  Enhance.setTailFollow(!!d.tailFollow);
  Viewer.resetAnchor();
  renderDoc(null, { resetDiff:true });
  if (opts.fragment && typeof Enhance !== 'undefined') {
      Enhance.navigateToFragment(opts.fragment, { instant: true, highlight: true });
      const targetDocId = d.docId;
      lastRenderTask.then(() => {
        if (state.doc?.docId === targetDocId) {
          Enhance.navigateToFragment(opts.fragment, { instant: true, highlight: false });
        }
      });
    } else if (opts.jumpLine) {
      const blk = Viewer.blockAtOrAfter(opts.jumpLine);
      if (Editing.isEditing()) Editor.revealLine(opts.jumpLine);
      if (blk) {
        Viewer.scrollToBlock(blk, 0.15);
        blk.classList.add('heading-arrived');
        setTimeout(() => blk.classList.remove('heading-arrived'), 1600);
      } else {
        $('#content').scrollTop = 0;
      }
    } else if (opts.restoreAnchor) {
      Viewer.restoreAnchor(opts.restoreAnchor, null);
    } else if (!state.selftest && typeof P4 !== 'undefined' && P4.savedAnchorFor(d.rel)) {
      Viewer.restoreAnchor(P4.savedAnchorFor(d.rel), null);
    } else {
      $('#content').scrollTop = 0;
    }
    if (typeof P4 !== 'undefined') P4.recordDocVisit(d, opts);
    if (typeof P5 !== 'undefined') P5.onDocLoaded();
    DocTree.setActive(d.rel);
    setStatus('');
}

/** 본문만 교체한다 (location.reload 없음). anchor가 있으면 줄 대응표로 스크롤 복원 */
let lastRenderTask = Promise.resolve();
let lastRemoteBlockedCount = 0;
function renderBanners(remoteCount = lastRemoteBlockedCount) {
  lastRemoteBlockedCount = remoteCount;
  const d = state.doc;
  const banners = $('#docBanners');
  if (!banners) return;
  banners.replaceChildren();
  if (!d) return;
  if (state.missing) banners.appendChild(banner('파일이 삭제되었거나 이름이 바뀌었습니다. 마지막으로 읽은 내용을 표시합니다.'));
  if (d.textInfo?.readOnly) banners.appendChild(banner(`읽기 전용: ${d.textInfo.readOnly}`));
  if (remoteCount > 0) banners.appendChild(remoteBanner(remoteCount));
}

function renderDoc(anchorInfo, opts = {}) {
  const d = state.doc;
  Editing.refresh();

  // template에서 먼저 파싱: 이미지가 잘못된 주소로 먼저 요청되지 않도록 src를 바꾼 뒤 삽입
  const tpl = document.createElement('template');
  tpl.innerHTML = d.html;
  const remote = rewriteImages(tpl.content, d);
  renderBanners(remote);

  const body = $('#docBody');
  const meta = $('#docMeta');
  const metadata = Viewer.frontmatterNode(d.frontmatter);
  const previous = meta.querySelector('details');
  if (metadata && previous?.open && anchorInfo) metadata.open = true;
  metadata?.addEventListener('toggle', () => {
    Enhance.refreshNavigation();
    Editing.refreshFind('preview');
  });
  meta.replaceChildren(...[metadata].filter(Boolean));
  meta.hidden = !metadata;
  body.replaceChildren(tpl.content);
  if (body.firstElementChild?.tagName === 'H1') body.firstElementChild.after(meta);
  else {
    body.before(meta);
    const title = d.frontmatter?.entries?.find(([key, value]) => key.toLowerCase() === 'title' && typeof value === 'string')?.[1];
    if (title && !body.querySelector('h1')) {
      const heading = document.createElement('h1');
      heading.textContent = title;
      body.prepend(heading);
      heading.after(meta);
    }
  }
  if (typeof Enhance !== 'undefined') {
    lastRenderTask = Enhance.apply($('#docBody'), {
      doc: d,
      isWriting: state.writing,
      changedRanges: opts.changedRanges || null,
      resetDiff: !!opts.resetDiff,
      isExternal: !!opts.isExternal,
      onDiagramsReady: () => {
        Editing.refreshFind('preview');
        if (anchorInfo && !(typeof Enhance !== 'undefined' && Enhance.isTailFollow())) {
          Viewer.restoreAnchor(anchorInfo.anchor, anchorInfo.lineMap);
        }
      },
    });
  }
  if (typeof P5 !== 'undefined') P5.applyGitMarkers();
  Editing.refreshFind('preview');
  if (typeof AgentTools !== 'undefined') AgentTools.refresh();
  renderStatusbar();
  if (anchorInfo && !(typeof Enhance !== 'undefined' && Enhance.isTailFollow())) {
    return Viewer.restoreAnchor(anchorInfo.anchor, anchorInfo.lineMap);
  }
  return null;
}

function updateEmptyMessage() {
  const message = $('#emptyMessage');
  if (!message) return;
  $('#emptyProductDescription').hidden = !!folderView;
  if (!folderView) {
    message.textContent = 'Markdown 파일이나 폴더를 열거나 창으로 끌어다 놓으세요.';
  } else if (workspaceTree?.rootGen !== folderView.rootGen) {
    message.textContent = '불러오는 중…';
  } else {
    message.textContent = workspaceTree.nodes.length ? '왼쪽 목록에서 문서를 선택하세요.' : '문서 없음';
  }
}

function showEmpty() {
  finishStartup();
  P4.closeWorkspaceSearch();
  setLinksOpen(false);
  $('#timelineDialog').close();
  $('#outlineRail').hidden = true;
  $('#docTitle').textContent = APP_NAME;
  $('#docTitle').removeAttribute('title');
  $('#docCrumb').textContent = '';
  $('#docCrumb').hidden = true;
  document.title = APP_NAME;
  $('#docBanners').replaceChildren();
  const meta = $('#docMeta');
  meta.replaceChildren();
  meta.hidden = true;
  $('#docBody').before(meta);
  $('#docBody').replaceChildren($('#emptyTemplate').content.cloneNode(true));
  $('#emptyOpen').onclick = () => invoke('pick_open');
  $('#emptyFolder').onclick = () => invoke('pick_folder');
  $('#emptyHint').textContent = `${shortcutLabel('O')} 파일 열기 · ${shortcutLabel('⇧O')} 폴더 열기 · ${shortcutLabel('K')} 빠른 열기`;
  updateEmptyMessage();
  P4.renderRecentDocs();
  $('#statusbar').replaceChildren();
  if (typeof AgentTools !== 'undefined') AgentTools.refresh();
  DocTree.setActive('');
}

function renderStatusbar() {
  const d = state.doc;
  const bar = $('#statusbar');
  bar.replaceChildren();
  if (!d) return;
  const add = (text, cls) => { if (!text) return; const s = document.createElement('span'); s.textContent = text; if (cls) s.className = cls; bar.appendChild(s); };
  const ti = d.textInfo;
  const enc = ti.encoding === 'CP949' ? 'CP949 (추정)' : ti.encoding === 'unknown' ? '인코딩 알 수 없음' : ti.encoding;
  add(`${enc}${ti.bom ? ' BOM' : ''}`, ti.encoding === 'UTF-8' ? '' : 'warn');
  add(ti.eol === 'mixed' ? '개행 혼합' : ti.eol === 'none' ? '개행 없음' : ti.eol, ti.eol === 'mixed' ? 'warn' : '');
  if (ti.readOnly) add('읽기 전용', 'warn');
  if (typeof P4 !== 'undefined') {
    const words = P4.countWords(d.previewText ?? d.text ?? '');
    add(`${words.toLocaleString()}단어`);
    add(P4.formatReadTime(words));
    if (d.modifiedAt) add(P4.formatModifiedAt(d.modifiedAt));
  }
  if (state.missing) add('파일 없음', 'warn');
  else if (state.writing) add('작성 중', 'warn');
}

/** 상대 이미지 → mdlocal URL, 원격 이미지는 기본 차단 (SPEC §2.4). 차단한 원격 이미지 수를 반환 */
function rewriteImages(root, d) {
  const base = `${state.localBase}/${d.grant}/${d.dirRel ? d.dirRel.split('/').map(encodeURIComponent).join('/') + '/' : ''}`;
  let remote = 0;
  for (const img of root.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    if (/^https?:/i.test(src)) {
      if (!state.remoteImagesAllowed || !state.remoteBase) {
        img.dataset.remoteSrc = src;
        img.removeAttribute('src');
        img.classList.add('blocked');
        img.alt = `원격 이미지 차단됨: ${src}`;
        remote++;
        continue;
      }
      // 허용한 문서: WebView가 직접 요청하지 않고 Rust 프록시(mdlocal)를 거친다 (SPEC §2.4, CSP 불변)
      img.dataset.remoteSrc = src;
      img.src = state.remoteBase + encodeURIComponent(src);
      img.addEventListener('error', () => {
        const ph = document.createElement('span');
        ph.className = 'img-missing';
        ph.textContent = `원격 이미지를 불러오지 못함: ${src}`;
        img.replaceWith(ph);
      }, { once: true });
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) {
      img.removeAttribute('src');            // data:, file:, 기타 스킴은 쓰지 않음
      continue;
    }
    try {
      img.dataset.origSrc = src;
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
  btn.onclick = async () => {
    const d = state.doc;
    if (!d) return;
    try {
      const res = await invoke('allow_remote_images', { docId: d.docId });
      if (state.doc !== d) return;
      state.remoteImagesAllowed = true;
      state.remoteBase = res.base;
      renderDoc({ anchor: Viewer.captureAnchor(), lineMap: null });
      setStatus('이 문서의 원격 이미지를 표시합니다 (앱이 대신 받아 전달)');
    } catch (err) {
      setStatus(`원격 이미지 허용 실패: ${errText(err)}`);
    }
  };
  b.appendChild(btn);
  return b;
}

/* ---------- 외부 변경 (SPEC §5.3, §6.1) ---------- */
function onExternalChange(ch, conflict = false) {
  if (!state.doc || ch.docId !== state.doc.docId) {
    Tabs.backgroundChange(ch, conflict);
    return;
  }
  const doc = state.doc;
  if (ch.html == null && !conflict && !Editing.dirty(doc) && !doc.saving) {
    doc.anchor = Viewer.captureAnchor();
    Tabs.backgroundChange(ch, false);
    void Editing.exclusive(async () => {
      if (doc !== state.doc || !doc.pendingExternal) return;
      const hash = doc.diskHash;
      await Tabs.prepare(doc);
      if (doc !== state.doc) return;
      state.missing = !!doc.missing;
      if (hash !== doc.diskHash) Editing.reloadFromDisk(doc);
      renderDoc({anchor:doc.anchor, lineMap:null});
      P5.onDocChanged();
    });
    return;
  }
  doc.missing = false;
  // 삭제 후 재생성된 Dirty 문서는 conflict 분기로 가므로, 먼저 state.missing을 해제하고 배너를 갱신한다 (SPEC §2.7).
  const wasMissing = state.missing;
  if (ch.version > state.doc.version && wasMissing) {
    state.missing = false;
    renderBanners();
  }
  if (!Editing.external(ch)) return;
  const receivedAt = Date.now() / 1000;
  const anchor = Viewer.captureAnchor();
  Object.assign(state.doc, { html: ch.html, frontmatter: ch.frontmatter, diskHash: ch.diskHash, textInfo: ch.textInfo, previewText: ch.text, modifiedAt: ch.modifiedAt ?? state.doc.modifiedAt });
  state.missing = false;
  const el = renderDoc({ anchor, lineMap: ch.lineMap }, { changedRanges: ch.changedRanges || ch.lineMap?.changedRanges || null, isExternal: true });
  if (typeof P5 !== 'undefined') P5.onDocChanged();
  const renderedAt = Date.now() / 1000;
  setStatus(`외부 변경 반영 ${new Date().toLocaleTimeString()}`);
  if (state.selftest && !state.p2Case) SelfTest.onChange(anchor, el, { emittedAt: ch.emittedAt ?? null, receivedAt, renderedAt });
}

/* ---------- 링크 처리: WebView 안 이동은 하지 않는다 (SPEC §6.4, §10 P3a+ ②④) ---------- */
function handleDocLink(e) {
  if (e.type === 'auxclick' && e.button !== 1) return;
  const a = e.target.closest('#doc a[href]');
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute('href');
  if (href.startsWith('#')) {
    if (typeof Enhance !== 'undefined') Enhance.navigateToFragment(href.slice(1));
    return;
  }
  if (/^(https?|mailto):/i.test(href)) { invoke('open_external', { url: href }); return; }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return;           // 그 밖의 스킴은 무시
  const hashIdx = href.indexOf('#');
  const relPath = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
  const fragment = hashIdx >= 0 ? href.slice(hashIdx + 1) : '';
  if (/\.(md|markdown)$/i.test(relPath) && state.doc) openLink(relPath, fragment, {newTab:mod(e) || e.button === 1});
  else if (relPath && state.doc) {
    // 그 밖의 로컬 파일은 WebView에서 열지 않고 OS 파일 탐색기에서 표시 (SPEC §6.4)
    const base = relPath.startsWith('/') ? '' : (state.doc.dirRel ? `${state.doc.dirRel}/` : '');
    const joined = relPath.startsWith('/') ? relPath.slice(1) : `${base}${relPath}`;
    invoke('reveal_path', { rel: joined }).catch((err) => setStatus(errText(err)));
  }
}
document.addEventListener('click', handleDocLink);
document.addEventListener('auxclick', handleDocLink);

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
    if (d.name === 'p3a-core.md') { await p3aCoreReport(); return; }
    if (d.name === 'p3a-minimap.md') { await p3aMinimapReport(); return; }
    if (d.name === 'p3a-diff.md') {
      await lastRenderTask;
      Enhance.setTailFollow(true);
      await invoke('debug_report', { report: p3aLiveReport('ready') });
      return;
    }
    if (d.name === 'p3a-perf.md') {
      const t0 = performance.now();
      const stats = await lastRenderTask;
      const initialMs = Math.round(performance.now() - t0);
      // SPEC §10 P3a ③: 1MB·다이어그램 30개 문서에서 CM6 편집 입력 지연(dispatch → rAF) 실측
      await Editing.toggle();
      await new Promise((r) => setTimeout(r, 200));
      const cmLoaded = Editor.isCM();
      const inputSamples = [];
      if (cmLoaded) {
        for (let i = 0; i < 10; i++) {
          const s0 = performance.now();
          Editor.insertAtCursor('a', 0);
          await new Promise((r) => requestAnimationFrame(() => r()));
          inputSamples.push(Math.round((performance.now() - s0) * 100) / 100);
        }
      }
      // 원래 내용 유지(dirty 해제) 후 읽기 모드로 복귀해 외부 변경 시험에 지장 없도록 함
      if (cmLoaded) {
        Editor.setValue(d.baseText);
        d.savedRev = d.rev;
      }
      await Editing.toggle();
      await new Promise((r) => setTimeout(r, 100));
      const sorted = [...inputSamples].sort((a, b) => a - b);
      const inputLatency = sorted.length
        ? {
            samples: inputSamples,
            medianMs: sorted[Math.floor(sorted.length / 2)],
            p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
            maxMs: sorted[sorted.length - 1],
          }
        : null;
      await invoke('debug_report', { report: { phase: 'ready', initialMs, stats, inputLatency, cacheSize: Diagram.cacheSize(), cspViolations: state.cspViolations } });
      return;
    }
    if (d.name === 'p3a-plus-hidden.md') { await p3aPlusHiddenReport(); return; }
    if (d.name === 'p3a-plus-race.md') {
      const blocks = Viewer.blocks();
      await invoke('debug_report', { report: { phase: 'race-ready', changes, tail: (blocks[blocks.length - 1]?.textContent || '').trim().slice(-60) } });
      return;
    }
    if (d.name === 'p3a-plus-ui.md') { await p3aPlusUiReport(); return; }
    if (d.name === 'p3a-plus-target.md') { await p3aPlusTargetReport(); return; }
    if (d.name === 'p3b-erd.md') { await p3bErdReport(); return; }
    if (d.name === 'p4-main.md' && !window.__p4MainDone) { await p4MainReport(); return; }
    if (d.name === 'p4-second.md' && !window.__p4MainRunning) {
      await new Promise((r) => setTimeout(r, 150));
      await invoke('debug_report', {
        report: {
          phase: 'p4-session-restore',
          docName: d.name,
          sidebarHidden: $('#layout').classList.contains('no-side'),
          rightWidth: $('#rightPanel').offsetWidth,
          cspViolations: state.cspViolations,
        },
      });
      return;
    }
    if (d.name === 'p4-third.md' && !window.__p4MainRunning) {
      await new Promise((r) => setTimeout(r, 150));
      await invoke('debug_report', {
        report: {
          phase: 'p4-explicit-priority',
          docName: d.name,
          sidebarHidden: $('#layout').classList.contains('no-side'),
          cspViolations: state.cspViolations,
        },
      });
      return;
    }
    if (d.name === 'p5-perf.md' && !window.__p5PerfDone) { await p5PerfReport(); return; }
    if (d.name === 'p5-links-b.md' && !window.__p5LinksDone) { await p5LinksReport(); return; }
    if (d.name === 'p5-git-tracked.md' && !window.__p5GitDone) { await p5GitReport(); return; }
    if (d.name === 'p5-nongit.md') { await p5NonGitReport(); return; }
    if (d.name === 'p5-export.md') { await p5ExportReport(); return; }
    await securityReport();
  }

  async function onFolderOpen(res) {
    await new Promise((r) => setTimeout(r, 350));
    const treeRels = [...document.querySelectorAll('#tree .tree-row')].map((el) => el.dataset.rel);
    await invoke('debug_report', {
      report: {
        phase: 'folder',
        rootName: res?.rootName || $('#treeRoot')?.textContent || '',
        hasDoc: !!state.doc,
        status: $('#status')?.textContent || '',
        treeRels,
      },
    });
  }

  async function p3aPlusHiddenReport() {
    // 트리 초기 스캔 도착 대기
    for (let i = 0; i < 40; i++) {
      if (document.querySelectorAll('#tree .tree-row').length > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const defaultTreeRels = [...document.querySelectorAll('#tree .tree-row')].map((el) => el.dataset.rel);
    const rootName = $('#treeRoot')?.textContent || '';
    // 숨김 폴더 표시 ON → .secret 표시, .git은 여전히 제외 확인
    DocTree.setShowHidden(true, true);
    await new Promise((r) => setTimeout(r, 350));
    const allTreeRels = [...document.querySelectorAll('#tree .tree-row')].map((el) => el.dataset.rel);
    // 다시 기본값 OFF 복원
    DocTree.setShowHidden(false, true);
    await new Promise((r) => setTimeout(r, 200));
    await invoke('debug_report', {
      report: {
        phase: 'p3a-plus-hidden-ready',
        docRel: state.doc.rel,
        rootName,
        defaultTreeRels,
        allTreeRels,
        changes,
      },
    });
  }

  async function p3aPlusUiReport() {
    await lastRenderTask;
    await new Promise((r) => setTimeout(r, 150));
    const body = $('#docBody');

    // 1. 목차 클릭 → 도착 제목 강조 & 현재 제목 목차 표시 (한글 포함)
    Enhance.openOutline();
    await new Promise((r) => setTimeout(r, 100));
    const tocBtns = [...document.querySelectorAll('#tocPane .toc-link')];
    const targetTocBtn = tocBtns.find((b) => b.textContent.includes('끝 한국어 제목'));
    targetTocBtn?.click();
    await new Promise((r) => setTimeout(r, 120));
    const targetHeading = body.querySelector('#h-끝-한국어-제목');
    const tocActiveText = $('#tocPane .toc-link.active')?.textContent || '';
    const tocActiveAria = $('#tocPane .toc-link.active')?.getAttribute('aria-current') || '';
    const headingArrived = !!targetHeading?.classList.contains('heading-arrived');

    // 2. Mermaid 휠 확대: 일반 휠은 통과, Ctrl+휠만 확대 + 원문은 요청 시에만
    const card = body.querySelector('.mermaid-card.mermaid-ok');
    let wheelNormalPrevented = null, wheelNormalZoomSame = false;
    let wheelCtrlPrevented = null, wheelCtrlZoomed = false;
    let mermaidSrcHiddenInit = false, mermaidSrcShownOnReq = false;
    if (card) {
      const stage = card.querySelector('.mermaid-stage');
      const srcBox = card.querySelector('.mermaid-source');
      mermaidSrcHiddenInit = !!srcBox?.hidden;
      const pz = Diagram.ensurePanZoom(card);
      const z0 = pz ? pz.getZoom() : 1;
      const evNormal = new WheelEvent('wheel', { deltaY: -120, cancelable: true, bubbles: true });
      stage.dispatchEvent(evNormal);
      wheelNormalPrevented = evNormal.defaultPrevented;
      const z1 = pz ? pz.getZoom() : 1;
      wheelNormalZoomSame = Math.abs(z1 - z0) < 0.001;
      const evCtrl = new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, cancelable: true, bubbles: true });
      stage.dispatchEvent(evCtrl);
      wheelCtrlPrevented = evCtrl.defaultPrevented;
      const z2 = pz ? pz.getZoom() : 1;
      wheelCtrlZoomed = z2 > z1 + 0.01;
      const srcBtn = [...card.querySelectorAll('.blk-btn')].find((b) => b.textContent === '원문');
      srcBtn?.click();
      mermaidSrcShownOnReq = !srcBox?.hidden;
      srcBtn?.click();
    }

    // 3. KaTeX 원문 보기는 요청(더블클릭) 시에만
    const mathEl = body.querySelector('[data-math-style="display"]');
    const katexSrcHiddenInit = !!mathEl && !mathEl.classList.contains('math-show-source') && !!mathEl.querySelector('.katex');
    mathEl?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const katexSrcShownOnReq = !!mathEl && mathEl.classList.contains('math-show-source') && (mathEl.textContent || '').includes('\\int');
    mathEl?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const katexRestored = !!mathEl && !mathEl.classList.contains('math-show-source') && !!mathEl.querySelector('.katex');

    // 4. 본문 폭 3단계 + 저장
    const prevWidth = document.documentElement.dataset.docWidth || 'normal';
    const widths = {};
    for (const w of DOC_WIDTHS) {
      applyDocWidth(w);
      widths[w] = {
        maxWidth: getComputedStyle($('#doc')).maxWidth,
        saved: (() => { try { return localStorage.getItem('mdv.docWidth'); } catch { return null; } })(),
      };
    }
    applyDocWidth(prevWidth);

    // 5. 라이트/다크 셸 vs 문서 층 분리
    const prevTheme = (() => { try { return localStorage.getItem('mdv.theme') || 'system'; } catch { return 'system'; } })();
    applyTheme('light');
    const lightLayers = {
      shell: getComputedStyle(document.documentElement).getPropertyValue('--shell-bg').trim(),
      doc: getComputedStyle(document.documentElement).getPropertyValue('--doc-bg').trim(),
    };
    applyTheme('dark');
    const darkLayers = {
      shell: getComputedStyle(document.documentElement).getPropertyValue('--shell-bg').trim(),
      doc: getComputedStyle(document.documentElement).getPropertyValue('--doc-bg').trim(),
    };
    applyTheme(prevTheme);

    // 6. UI 규칙: 아이콘 버튼 24×24 이상, aria-label, SVG만, 메뉴 항목, 상태바·읽기|편집 유지
    const iconBtns = [...document.querySelectorAll('.icon-btn, .sec-btn, .blk-btn.icon-sm')].filter((b) => !b.hidden && b.offsetParent !== null);
    const badHit = iconBtns
      .map((b) => ({ id: b.id || b.className, r: b.getBoundingClientRect(), aria: b.getAttribute('aria-label') || '' }))
      .filter((x) => x.r.width < 24 || x.r.height < 24 || !x.aria);
    const nonSvgIconBtns = [...document.querySelectorAll('.icon-btn, .sec-btn.sec-fold, .blk-btn.icon-sm')]
      .filter((b) => !b.querySelector('svg'))
      .map((b) => b.id || b.className);
    toggleAppMenu();
    const menuCount = document.querySelectorAll('#appMenu .app-menu-item').length;
    closePopupMenu(true);

    // 6-b. A6+: 편집기 포커스 중 Cmd/Ctrl+Shift+\ 1회 실행 & 편집 미리보기 줄 추가 후 섹션 원문 복사 검증
    const h2Ui = body.querySelector('h2[data-sourcepos]');
    const copiedAnchor = h2Ui ? Enhance.formatSectionAnchor(h2Ui, state.doc) : '';
    await Editing.toggle();
    await new Promise((r) => setTimeout(r, 150));
    const rightBeforeKey = !$('#layout').classList.contains('no-right');
    const cmTarget = $('#editor .cm-content') || $('#editor');
    cmTarget.dispatchEvent(new KeyboardEvent('keydown', {
      key: '|', code: 'Backslash', shiftKey: true,
      metaKey: state.platform === 'macos', ctrlKey: state.platform !== 'macos',
      bubbles: true, cancelable: true,
    }));
    const rightAfterKey = !$('#layout').classList.contains('no-right');
    // 원래 패널 상태 복구
    if (rightAfterKey !== rightBeforeKey) Enhance.toggleRightPanel();

    // 편집 모드에서 제목 앞에 3줄 추가 → 미리보기 갱신 → 섹션 원문 복사가 새 줄 번호와 일치하는지 확인
    Editor.insertAtCursor('\n\n\n', 0);
    await new Promise((r) => setTimeout(r, 320));
    const h2AfterEdit = $('#docBody').querySelector('h2[data-sourcepos]');
    const secMdAfterEdit = h2AfterEdit ? Enhance.sectionMarkdown(h2AfterEdit, state.doc.previewText) : '';
    // 원복 후 읽기 모드 복귀 (링크 클릭 시 미저장 확인 방해 없게)
    Editor.setValue(state.doc.baseText);
    state.doc.savedRev = state.doc.rev;
    await Editing.toggle();
    await new Promise((r) => setTimeout(r, 100));

    // 7. 상대 링크 #fragment 클릭 준비 완료 → 보고 후 링크 클릭으로 p3a-plus-target.md로 이동
    window.__p3aPlusUiPart = {
      toc: { headingArrived, tocActiveText, tocActiveAria },
      wheel: { wheelNormalPrevented, wheelNormalZoomSame, wheelCtrlPrevented, wheelCtrlZoomed },
      rawOnReq: { mermaidSrcHiddenInit, mermaidSrcShownOnReq, katexSrcHiddenInit, katexSrcShownOnReq, katexRestored },
      widths,
      layers: { lightLayers, darkLayers },
      a6plus: {
        copiedAnchor,
        rightToggledInEditor: rightBeforeKey !== rightAfterKey,
        secMdAfterEditStart: secMdAfterEdit.slice(0, 24),
      },
      ui: {
        checkedIconBtns: iconBtns.length,
        badHit,
        nonSvgIconBtns,
        menuCount,
        hasStatusbar: !!$('#statusbar'),
        hasReadEditSeg: !!$('#btnRead') && !!$('#btnEdit'),
      },
      cspViolations: state.cspViolations,
    };

    const crossLink = body.querySelector('a[href*="p3a-plus-target.md#"]');
    if (crossLink) {
      crossLink.click();
    } else {
      await invoke('debug_report', { report: { phase: 'p3a-plus-ui', ...window.__p3aPlusUiPart, fragmentNav: null } });
    }
  }

  async function p3aPlusTargetReport() {
    await lastRenderTask;
    await new Promise((r) => setTimeout(r, 150));
    const target = document.getElementById('h-도착-목표-제목');
    const content = $('#content');
    const cRect = content.getBoundingClientRect();
    const tRect = target ? target.getBoundingClientRect() : null;
    await invoke('debug_report', {
      report: {
        phase: 'p3a-plus-ui',
        ...(window.__p3aPlusUiPart || {}),
        fragmentNav: {
          docName: state.doc?.name || '',
          scrollTop: content.scrollTop,
          targetFound: !!target,
          relTop: tRect ? Math.round(tRect.top - cRect.top) : null,
          arrivedClass: !!target?.classList.contains('heading-arrived'),
          tocActiveText: $('#tocPane .toc-link.active')?.textContent || '',
        },
        cspViolations: state.cspViolations,
      },
    });
  }

  async function p4MainReport() {
    window.__p4MainRunning = true;
    window.__p4MainDone = true;
    await lastRenderTask;
    // 트리 초기 스캔 도착 대기
    for (let i = 0; i < 60; i++) {
      if (DocTree.allFiles().length >= 3) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 150));

    // 1. 오프라인(빈 캐시) 내장 기능: Mermaid, KaTeX(+폰트), highlight.js, CM6
    const body = $('#docBody');
    const mermaidOk = body.querySelectorAll('.mermaid-card.mermaid-ok svg').length >= 1;
    const katexOk = body.querySelectorAll('[data-math-style] .katex').length >= 1;
    let katexFontLoaded = false;
    try {
      await document.fonts.ready;
      for (const f of document.fonts) {
        if (/katex/i.test(f.family) && f.status === 'loaded') { katexFontLoaded = true; break; }
      }
    } catch {}
    const hljsOk = body.querySelectorAll('.code-card .hljs-keyword').length >= 1;

    // 2. 복수 파일 열기 대기 목록
    const queueNames = P4.getOpenQueue().map((q) => q.name);
    const queueVisible = !$('#openQueueBox').hidden;

    // 3. 상태 바 보강 확인
    const statusbarText = $('#statusbar').textContent || '';

    // 4. 전체 검색 + 요청 교체·취소 (이전 reqId 결과 0건, 2MB 초과 제외)
    P4.openWorkspaceSearch();
    const staleReqId = P4.startWorkspaceSearch('검색대상_이전');
    const activeReqId = P4.startWorkspaceSearch('멱등키_고유토큰');
    for (let i = 0; i < 80; i++) {
      const st = P4.getSearchState();
      if (st.done && st.done.reqId === activeReqId) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const searchAfterReplace = P4.getSearchState();
    const searchHitsRels = searchAfterReplace.hits.map((h) => h.rel).sort();
    const hugeExcluded = !searchHitsRels.some((r) => r.includes('huge'));

    // 취소 시험
    P4.startWorkspaceSearch('멱등키_고유토큰');
    P4.cancelWorkspaceSearch();
    await new Promise((r) => setTimeout(r, 150));
    const searchAfterCancel = P4.getSearchState();
    P4.closeWorkspaceSearch();

    // 5. 네이티브 메뉴 이벤트로 빠른 열기 → 방향키 → 필터 → Enter로 p4-second.md 열기
    await T.event.emitTo('main', 'menu://action', 'quick');
    const qoInput = $('#wsSearchInput');
    for (let i = 0; i < 30 && !$('#workspaceSearchDialog').open; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const menuOpenedQuick = $('#workspaceSearchDialog').open && document.activeElement === qoInput;
    const firstOption = qoInput.getAttribute('aria-activedescendant');
    qoInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    const nextOption = document.getElementById(qoInput.getAttribute('aria-activedescendant'));
    const quickMovedSelection = !!nextOption && nextOption.id !== firstOption
      && nextOption.getAttribute('aria-selected') === 'true' && document.activeElement === qoInput;
    qoInput.value = 'p4-second';
    qoInput.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 60));
    qoInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    for (let i = 0; i < 60; i++) {
      if (state.doc?.name === 'p4-second.md') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await lastRenderTask;
    const quickOpenedDoc = state.doc?.name || '';
    await T.event.emitTo('main', 'menu://action', 'find');
    for (let i = 0; i < 30 && $('#findBar').hidden; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const menuOpenedFind = !$('#findBar').hidden && document.activeElement === $('#findText');
    const findText = $('#findText');
    const findRegex = $('[data-find-option="regexp"]');
    async function checkFind(query, expected) {
      findText.value = query;
      findText.dispatchEvent(new Event('input'));
      for (let i = 0; i < 45 && $('#findCount').textContent === '검색 중…'; i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      return $('#findCount').textContent === expected;
    }
    findRegex.click();
    const findRegexWorks = await checkFind('^P4.+문서$', '1 / 1');
    const invalidRegexShown = await checkFind('[', '정규식 형식이 올바르지 않습니다.') && findText.getAttribute('aria-invalid') === 'true';
    await checkFind('', '');
    $('#findClose').click();

    // 6. CM6 로드 + 편집기 포커스 중 Cmd+[ 비충돌(뒤로 가지 않음) + Alt+←/→ 히스토리 이동
    await Editing.toggle();
    await new Promise((r) => setTimeout(r, 180));
    const cmLoaded = Editor.isCM();
    await T.event.emitTo('main', 'menu://action', 'find');
    for (let i = 0; i < 30 && $('#findBar').hidden; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const menuOpenedEditorFind = !$('#findBar').hidden && document.activeElement === $('#findText');
    const editorRegexWorks = await checkFind('^# P4.+문서$', '1 / 1');
    await checkFind('', '');
    findRegex.click();
    $('#findClose').click();
    Editor.focus();
    const cmContent = $('#editor .cm-content') || $('#editor');
    cmContent.dispatchEvent(new KeyboardEvent('keydown', {
      key: '[', metaKey: state.platform === 'macos', ctrlKey: state.platform !== 'macos', bubbles: true, cancelable: true,
    }));
    await new Promise((r) => setTimeout(r, 120));
    const stayedInSecondOnCmdBracket = state.doc?.name === 'p4-second.md';
    await Editing.toggle();

    // Alt+← 뒤로 → p4-main.md
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true }));
    for (let i = 0; i < 60; i++) {
      if (state.doc?.name === 'p4-main.md') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const afterBackDoc = state.doc?.name || '';

    // Alt+→ 앞으로 → p4-second.md
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
    for (let i = 0; i < 60; i++) {
      if (state.doc?.name === 'p4-second.md') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const afterForwardDoc = state.doc?.name || '';

    // 7. 미저장 취소 뒤 같은 대기 요청을 다시 열고, 실패한 요청 ID는 목록에서 제거한다.
    const queueItem = (name) => [...document.querySelectorAll('#openQueueList button')]
      .find((button) => button.textContent === name);
    const queuedDocName = 'p4-second.md';
    const missingDocName = 'p4-missing.md';
    const dirtyDocId = state.doc?.docId;
    await Editing.toggle();
    Editor.insertAtCursor('미저장 대기 목록 시험\n');
    const unsavedText = Editing.value(state.doc);
    const cancelledOpen = queueItem(queuedDocName)?.onclick();
    for (let i = 0; i < 40 && !$('#choiceDialog').open; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const cancelButton = $('#choiceButtons button:last-child');
    const prompted = $('#choiceDialog').open && cancelButton?.textContent === '취소';
    cancelButton?.click();
    await cancelledOpen;
    const keptOnCancel = prompted && !!queueItem(queuedDocName) && state.doc?.docId === dirtyDocId
      && $('#saveState').textContent === '미저장' && Editing.value(state.doc) === unsavedText;

    const retriedOpen = queueItem(queuedDocName)?.onclick();
    for (let i = 0; i < 40 && !$('#choiceDialog').open; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    [...$('#choiceButtons').children].find((button) => button.textContent === '저장 안 함')?.click();
    await retriedOpen;
    const removedOnSuccess = !queueItem(queuedDocName) && state.doc?.docId !== dirtyDocId
      && state.doc?.name === queuedDocName;

    const currentDocId = state.doc?.docId;
    await queueItem(missingDocName)?.onclick();
    const removedOnFailure = !queueItem(missingDocName) && !!queueItem('p4-third.md')
      && state.doc?.docId === currentDocId && $('#status').textContent.startsWith('열기 실패:');
    if (Editing.isEditing()) await Editing.toggle();

    // 8. 우측 구분선 키로 너비를 바꾸고 사이드바 숨김과 함께 세션에 저장한다.
    const widthBefore = $('#rightPanel').offsetWidth;
    $('#rightResize').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    const chosenRightWidth = $('#rightPanel').offsetWidth;
    setSidebarHidden(true, true);
    await new Promise((r) => setTimeout(r, 200));

    window.__p4MainRunning = false;
    await invoke('debug_report', {
      report: {
        phase: 'p4-main',
        offline: { mermaidOk, katexOk, katexFontLoaded, hljsOk, cmLoaded },
        queue: { queueVisible, queueNames, keptOnCancel, removedOnSuccess, removedOnFailure },
        statusbarText,
        search: {
          staleReqId,
          activeReqId,
          hitCount: searchAfterReplace.hits.length,
          hitsRels: searchHitsRels,
          hugeExcluded,
          doneReqId: searchAfterReplace.done?.reqId ?? null,
          cancelHitCount: searchAfterCancel.hits.length,
        },
        quickOpen: { quickOpenedDoc, menuOpenedQuick, quickMovedSelection },
        nativeUi: { menuOpenedFind, menuOpenedEditorFind, findRegexWorks, invalidRegexShown, editorRegexWorks, widthBefore, chosenRightWidth },
        history: { stayedInSecondOnCmdBracket, afterBackDoc, afterForwardDoc },
        cspViolations: state.cspViolations,
      },
    });
  }

  async function p5PerfReport() {
    window.__p5PerfDone = true;
    await lastRenderTask;

    // 1) UI 응답성 측정(MessageChannel 메인 스레드 이벤트 루프 틱 + rAF 틱)과 함께
    //    1,000문서·100MB 초기 인덱스 구축 + 검색 시간 실측 (창 가림 시 WebKit setTimeout/rAF 절전과 무관하게
    //    메인 스레드 블로킹 여부를 정확히 측정)
    let monitorRunning = true;
    let rafTicks = 0;
    let uiTicks = 0;
    let maxUiGapMs = 0;
    let lastUiTick = performance.now();
    const rafTick = () => {
      if (!monitorRunning) return;
      rafTicks++;
      requestAnimationFrame(rafTick);
    };
    requestAnimationFrame(rafTick);
    const mc = new MessageChannel();
    mc.port1.onmessage = () => {
      if (!monitorRunning) return;
      const now = performance.now();
      uiTicks++;
      const gap = now - lastUiTick;
      if (gap > maxUiGapMs) maxUiGapMs = gap;
      lastUiTick = now;
      mc.port2.postMessage(0);
    };
    mc.port2.postMessage(0);

    const t0 = performance.now();
    const reqId = P4.startWorkspaceSearch('P5_PERF_TARGET_999');
    for (let i = 0; i < 400; i++) {
      const st = P4.getSearchState();
      if (st.done && st.done.reqId === reqId) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const buildSearchMs = Math.round(performance.now() - t0);
    monitorRunning = false;
    mc.port1.close();
    mc.port2.close();
    const firstSearch = P4.getSearchState();

    // 2) 취소 가능성 검증 (검색 취소 + 깨진 링크 검사 취소)
    P4.startWorkspaceSearch('architecture');
    P4.cancelWorkspaceSearch();
    const linkCancelPromise = P5.runBrokenLinksCheck();
    P5.cancelBrokenLinksCheck();
    await linkCancelPromise;
    await new Promise((r) => setTimeout(r, 120));
    const afterCancelSearch = P4.getSearchState();

    // 3) 외부 파일 증분 갱신 대기 리스너 등록
    await listen('workspace://links-updated', async () => {
      if (window.__p5PerfIncDone) return;
      const tInc0 = performance.now();
      const incReq = P4.startWorkspaceSearch('P5_INC_TOKEN_999');
      for (let i = 0; i < 100; i++) {
        const st = P4.getSearchState();
        if (st.done && st.done.reqId === incReq) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      const incSearch = P4.getSearchState();
      const bl = await P5.refreshBacklinks();
      const incSearchMs = Math.round(performance.now() - tInc0);
      if (incSearch.hits.length > 0 && bl.items.some((x) => x.sourceRel.includes('doc-0500.md'))) {
        window.__p5PerfIncDone = true;
        await invoke('debug_report', {
          report: {
            phase: 'p5-perf-incremental',
            incSearchMs,
            incHitCount: incSearch.hits.length,
            incHitRel: incSearch.hits[0]?.rel || '',
            backlinkCount: bl.items.length,
            backlinkFrom500: bl.items.some((x) => x.sourceRel.includes('doc-0500.md')),
            ts: Date.now() / 1000,
          },
        });
      }
    });

    await invoke('debug_report', {
      report: {
        phase: 'p5-perf-ready',
        buildSearchMs,
        uiTicks,
        maxUiGapMs: Math.round(maxUiGapMs),
        rafTicks,
        hitCount: firstSearch.hits.length,
        hitRels: firstSearch.hits.map((h) => h.rel),
        cancelSearchHits: afterCancelSearch.hits.length,
        cspViolations: state.cspViolations,
      },
    });
  }

  async function p5LinksReport() {
    window.__p5LinksDone = true;
    await lastRenderTask;
    $('#btnLinks').click();

    const blInit = await P5.refreshBacklinks();
    const brokenInit = await P5.runBrokenLinksCheck();

    // 깨진 링크 항목 클릭 → 해당 문서·줄로 이동 검증
    const firstBrokenBtn = $('#brokenLinksList .p5-broken-item');
    const firstBrokenText = firstBrokenBtn?.textContent || '';
    if (firstBrokenBtn) {
      firstBrokenBtn.click();
      for (let i = 0; i < 60; i++) {
        if (state.doc?.rel === 'docs/a.md') break;
        await new Promise((r) => setTimeout(r, 40));
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    const jumpedDoc = state.doc?.rel || '';
    const arrivedCount = $('#docBody .heading-arrived') ? 1 : 0;

    // c.md로 이동해 이름 변경 전 백링크 확인 후 대기
    await openInRoot('c.md');
    await lastRenderTask;
    const blCBefore = await P5.refreshBacklinks();

    // 파일 이름 변경(b.md → b-renamed.md) 감시 이벤트 수신 시 기대 목록 재측정
    let renameTimer = null;
    await listen('workspace://links-updated', () => {
      clearTimeout(renameTimer);
      renameTimer = setTimeout(async () => {
        if (window.__p5RenameReported) return;
        const blCAfter = await P5.refreshBacklinks();
        const brokenAfter = await P5.runBrokenLinksCheck();
        if (blCAfter.items.some((x) => x.sourceRel === 'docs/p5-links-b-renamed.md')) {
          window.__p5RenameReported = true;
          await invoke('debug_report', {
            report: {
              phase: 'p5-links-renamed',
              cBacklinksAfter: blCAfter.items,
              brokenAfter: brokenAfter.items,
              cspViolations: state.cspViolations,
            },
          });
        }
      }, 200);
    });

    await invoke('debug_report', {
      report: {
        phase: 'p5-links-ready',
        bBacklinksInit: blInit.items,
        brokenInit: brokenInit.items,
        jumpedDoc,
        arrivedCount,
        firstBrokenText,
        cBacklinksBefore: blCBefore.items,
        cspViolations: state.cspViolations,
      },
    });
  }

  async function p5GitReport() {
    window.__p5GitDone = true;
    await lastRenderTask;
    const trackedDiff = await P5.refreshGitDiff();
    await new Promise((r) => setTimeout(r, 80));

    const body = $('#docBody');
    const trackedUi = {
      toolsVisible: !$('#gitTools').hidden,
      pillText: $('#btnGitDiff').textContent || '',
      gitAddCount: body.querySelectorAll('.git-add').length,
      gitModCount: body.querySelectorAll('.git-mod').length,
      gitDelCount: body.querySelectorAll('.git-del-after, .git-del-top').length,
      // P3a 좌측 하이라이트(--tip/--warning)와 Git 우측 여백(--git-add/--git-mod) 색 분리 확인
      gitAddColor: getComputedStyle(document.documentElement).getPropertyValue('--git-add').trim(),
      p3aTipColor: getComputedStyle(document.documentElement).getPropertyValue('--tip').trim(),
      gitModColor: getComputedStyle(document.documentElement).getPropertyValue('--git-mod').trim(),
      p3aWarnColor: getComputedStyle(document.documentElement).getPropertyValue('--warning').trim(),
    };

    // 미추적 파일 열기 → "Git: 새 파일" 표시 검증
    await openInRoot('p5-git-untracked.md');
    await lastRenderTask;
    const untrackedDiff = await P5.refreshGitDiff();
    await new Promise((r) => setTimeout(r, 80));
    const untrackedUi = {
      toolsVisible: !$('#gitTools').hidden,
      pillText: $('#btnGitDiff').textContent || '',
    };

    await invoke('debug_report', {
      report: {
        phase: 'p5-git',
        trackedDiff,
        trackedUi,
        untrackedDiff,
        untrackedUi,
        cspViolations: state.cspViolations,
      },
    });
  }

  async function p5NonGitReport() {
    await lastRenderTask;
    const nonGitDiff = await P5.refreshGitDiff();
    await new Promise((r) => setTimeout(r, 80));
    await invoke('debug_report', {
      report: {
        phase: 'p5-nongit',
        nonGitDiff,
        toolsHidden: $('#gitTools').hidden,
        gitMarkers: $('#docBody').querySelectorAll('.git-add, .git-mod, .git-del-after, .git-del-top').length,
        cspViolations: state.cspViolations,
      },
    });
  }

  async function p5ExportReport() {
    await lastRenderTask;
    // 다크 모드 상태에서 내보내더라도 라이트(인쇄용) 기본 테마·라이트 Mermaid SVG로 내보내지는지 확인
    const prevTheme = (() => { try { return localStorage.getItem('mdv.theme') || 'system'; } catch { return 'system'; } })();
    applyTheme('dark', false);
    await new Promise((r) => setTimeout(r, 400));
    const prepared = await P5.buildExportHtml();
    applyTheme(prevTheme, false);

    await invoke('debug_report', {
      report: {
        phase: 'p5-export',
        html: prepared.html,
        embeddedImages: prepared.embeddedImages,
        skippedImages: prepared.skippedImages,
        grant: state.doc?.grant || '',
        cspViolations: state.cspViolations,
      },
    });
  }

  async function p3bErdReport() {
    await lastRenderTask;
    await new Promise((r) => setTimeout(r, 200));
    const body = $('#docBody');

    // 1. 직접 ```mermaid erDiagram 블록 검증 (검색·선택·연관 강조·컬럼 상세)
    const directErdCards = [...body.querySelectorAll('.mermaid-card.erd-card')];
    const normalErd = directErdCards[0];
    let direct = null;
    if (normalErd && normalErd._erd) {
      const filter = normalErd.querySelector('.erd-filter');
      filter.value = 'email';
      filter.dispatchEvent(new Event('input'));
      const searchHits = [...normalErd.querySelectorAll('.erd-t')].map((el) => el.dataset.tableId);
      filter.value = '';
      filter.dispatchEvent(new Event('input'));

      normalErd._erdSelect('USERS');
      await new Promise((r) => setTimeout(r, 80));
      const svg = normalErd.querySelector('.mermaid-stage svg');
      const dimNodes = svg ? svg.querySelectorAll('g.erd-dim').length : -1;
      const hitNodes = svg ? svg.querySelectorAll('g.erd-hit').length : -1;
      const detailTitle = normalErd.querySelector('.erd-detail-title')?.textContent || '';
      const pkBadges = normalErd.querySelectorAll('.erd-k-pk').length;
      const ukBadges = normalErd.querySelectorAll('.erd-k-uk').length;
      const relRows = normalErd.querySelectorAll('.erd-rel-row').length;
      const hasCopyMermaidBtn = [...normalErd.querySelectorAll('.blk-btn')].some((b) => b.textContent === 'erDiagram 복사');
      direct = {
        tableCount: normalErd._erd.model.tables.length,
        relCount: normalErd._erd.model.relations.length,
        highlightEnabled: normalErd._erd.highlightEnabled,
        searchHits,
        dimNodes,
        hitNodes,
        detailTitle,
        pkBadges,
        ukBadges,
        relRows,
        hasCopyMermaidBtn,
      };
    }

    // 2. 완료 기준 ⑨: 모호한 매핑(USER_ID vs USERID 정규화 충돌) → 그림은 유지, 강조만 꺼짐
    const ambigCard = directErdCards[1];
    let ambiguous = null;
    if (ambigCard && ambigCard._erd) {
      ambigCard._erdSelect(ambigCard._erd.model.tables[0]?.id || null);
      await new Promise((r) => setTimeout(r, 80));
      const svg = ambigCard.querySelector('.mermaid-stage svg');
      ambiguous = {
        svgRendered: !!svg && Diagram.MermaidAdapter.entityGroups(svg).length >= 2,
        highlightEnabled: ambigCard._erd.highlightEnabled,
        hasWarnNote: !!ambigCard.querySelector('.erd-warn-note'),
        focusClassApplied: !!svg?.classList.contains('erd-focus'),
        detailTitle: ambigCard.querySelector('.erd-detail-title')?.textContent || '',
      };
    }

    // 3. ```sql CREATE TABLE 블록 → "ERD로 보기" 토글 + Rust ddl_to_erd 검증
    const sqlCards = [...body.querySelectorAll('.code-card')];
    const toggleCards = sqlCards.filter((c) => c.querySelector('.erd-sql-toggle'));
    const ddlCard = toggleCards[0];
    const plainSqlCard = sqlCards.find((c) => c.querySelector('.blk-lang')?.textContent === 'sql' && !c.querySelector('.erd-sql-toggle'));
    let sqlDdl = null;
    if (ddlCard) {
      const toggleBtn = ddlCard.querySelector('.erd-sql-toggle');
      toggleBtn.click();
      for (let i = 0; i < 60; i++) {
        if (ddlCard.querySelector('.sql-erd-host .mermaid-card.erd-card')) break;
        await new Promise((r) => setTimeout(r, 60));
      }
      await new Promise((r) => setTimeout(r, 120));
      const hostCard = ddlCard.querySelector('.sql-erd-host .mermaid-card');
      const m = hostCard?._erd?.model;
      const svg = hostCard?.querySelector('.mermaid-stage svg');
      const unsupCount = hostCard ? hostCard.querySelectorAll('.erd-unsup-item').length : 0;
      const tableNames = (m?.tables || []).map((t) => t.displayName);
      const relCards = (m?.relations || []).map((r) => r.cardinality);
      const compositeRel = (m?.relations || []).find((r) => r.childCols.length === 2);

      const sqliteCard = toggleCards[1];
      let sqliteCardi = null, pgCardi = null;
      if (sqliteCard) {
        const sToggle = sqliteCard.querySelector('.erd-sql-toggle');
        const sSel = sqliteCard.querySelector('.erd-dialect');
        sToggle.click();
        for (let i = 0; i < 60; i++) {
          if (sqliteCard.querySelector('.sql-erd-host .mermaid-card.erd-card')) break;
          await new Promise((r) => setTimeout(r, 60));
        }
        sSel.value = 'postgresql';
        sSel.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 300));
        pgCardi = sqliteCard.querySelector('.sql-erd-host .mermaid-card')?._erd?.model?.relations?.[0]?.cardinality || null;

        sSel.value = 'sqlite';
        sSel.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 300));
        sqliteCardi = sqliteCard.querySelector('.sql-erd-host .mermaid-card')?._erd?.model?.relations?.[0]?.cardinality || null;
      }

      sqlDdl = {
        hasPlainSqlToggle: !!plainSqlCard?.querySelector('.erd-sql-toggle'),
        plainSqlPresent: !!plainSqlCard,
        svgRendered: !!svg,
        tableNames,
        relCards,
        compositeRelCols: compositeRel ? compositeRel.childCols : null,
        unsupCount,
        pgCardi,
        sqliteCardi,
      };
    }

    await invoke('debug_report', {
      report: {
        phase: 'p3b-erd',
        direct,
        ambiguous,
        sqlDdl,
        cspViolations: state.cspViolations,
      },
    });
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

  function p3aLiveReport(phase, extra = {}) {
    const body = $('#docBody');
    const c = $('#content');
    return {
      phase, changes,
      writing: state.writing,
      chgAdd: body.querySelectorAll('.chg-add').length,
      chgMod: body.querySelectorAll('.chg-mod').length,
      chgFocus: body.querySelectorAll('.chg-focus').length,
      changedCount: Enhance.changedCount(),
      tailFollow: Enhance.isTailFollow(),
      atBottom: c.scrollTop + c.clientHeight >= c.scrollHeight - 40,
      mermaidOk: body.querySelectorAll('.mermaid-card.mermaid-ok').length,
      mermaidErr: body.querySelectorAll('.mermaid-card.mermaid-error').length,
      mermaidWriting: body.querySelectorAll('.mermaid-card.mermaid-writing').length,
      cspViolations: state.cspViolations,
      ...extra,
    };
  }

  async function p3aMinimapReport() {
    await lastRenderTask;
    // 우측 패널을 열고 미니맵 탭으로 전환
    Enhance.setMinimapEnabled(true);
    await new Promise((r) => setTimeout(r, 150));

    const content = $('#content');
    const surface = $('#minimapSurface');
    const vp = $('#minimapViewport');
    const track = $('#minimapTrack');
    const rect = surface.getBoundingClientRect();
    content.scrollTop = 0;
    await new Promise((r) => setTimeout(r, 60));

    // 1. 접근성 확인: 조작 영역 aria-hidden, 복제본 inert, 포커스 가능 요소 0개
    const surfaceAriaHidden = surface.getAttribute('aria-hidden') === 'true';
    const cloneInert = !!$('#minimapContent').firstElementChild?.inert;
    const focusableInSurface = surface.querySelectorAll('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])').length;

    // 2. 긴 문서에서 뷰포트 상자 가시성 (상·중·하단)
    const m0 = Enhance.getMinimapMetrics();
    const maxScroll = m0.maxScroll;
    content.scrollTop = maxScroll;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const mBot = Enhance.getMinimapMetrics();
    const vpRectBot = vp.getBoundingClientRect();
    const surfRect = surface.getBoundingClientRect();
    const vpVisibleAtBottom = vpRectBot.top >= surfRect.top - 2 && vpRectBot.bottom <= surfRect.bottom + 2;
    const trackShiftedAtBottom = mBot.overflow > 0 && mBot.mapOffset > 10 && (track.style.transform || '').includes('translateY(-');

    // 3. 클릭 가운데 정렬: 상단에서 뷰포트 상자 밖(중간 지점)을 클릭 → 클릭 지점이 화면 가운데에 오도록 이동
    content.scrollTop = 0;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const mBeforeClick = Enhance.getMinimapMetrics();
    const clickYOffset = Math.round(mBeforeClick.paneH * 0.6);
    const expectedDocY = ((clickYOffset + mBeforeClick.mapOffset) / mBeforeClick.mapH) * mBeforeClick.docH;
    const expectedScroll = Math.min(mBeforeClick.maxScroll, Math.max(0, expectedDocY - mBeforeClick.viewH / 2));
    surface.dispatchEvent(new PointerEvent('pointerdown', {
      clientX: rect.left + 20, clientY: rect.top + clickYOffset, button: 0, pointerId: 1, bubbles: true, cancelable: true,
    }));
    const draggingDuringHold = document.body.classList.contains('mm-dragging');
    const scrollAfterClick = content.scrollTop;
    const clickCenteredOk = Math.abs(scrollAfterClick - expectedScroll) <= 25;

    // 상자 밖을 누른 채 그대로 끌기 → 연속 이동
    const dragOutsideSamples = [scrollAfterClick];
    for (const dy of [30, 60, 90]) {
      surface.dispatchEvent(new PointerEvent('pointermove', {
        clientX: rect.left + 20, clientY: rect.top + Math.min(rect.height - 5, clickYOffset + dy), button: 0, pointerId: 1, bubbles: true, cancelable: true,
      }));
      dragOutsideSamples.push(content.scrollTop);
    }
    surface.dispatchEvent(new PointerEvent('pointerup', { clientX: rect.left + 20, clientY: rect.top + clickYOffset + 90, button: 0, pointerId: 1, bubbles: true }));
    const draggingAfterUp = document.body.classList.contains('mm-dragging');
    const outsideDragContinuous = dragOutsideSamples[3] > dragOutsideSamples[2] && dragOutsideSamples[2] > dragOutsideSamples[1];

    // 4. 뷰포트 상자 자체를 잡고 위로 끌기 + 꼬리 추적 자동 해제 연동
    Enhance.setTailFollow(true);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const mTail = Enhance.getMinimapMetrics();
    const vpGrabY = rect.top + mTail.vpTop + mTail.vpH / 2;
    surface.dispatchEvent(new PointerEvent('pointerdown', {
      clientX: rect.left + 20, clientY: vpGrabY, button: 0, pointerId: 2, bubbles: true, cancelable: true,
    }));
    const dragUpSamples = [content.scrollTop];
    for (const step of [40, 100, 180]) {
      surface.dispatchEvent(new PointerEvent('pointermove', {
        clientX: rect.left + 20, clientY: Math.max(rect.top + 5, vpGrabY - step), button: 0, pointerId: 2, bubbles: true, cancelable: true,
      }));
      dragUpSamples.push(content.scrollTop);
    }
    surface.dispatchEvent(new PointerEvent('pointerup', { clientX: rect.left + 20, clientY: Math.max(rect.top + 5, vpGrabY - 180), button: 0, pointerId: 2, bubbles: true }));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const thumbDragContinuous = dragUpSamples[3] < dragUpSamples[2] && dragUpSamples[2] < dragUpSamples[1];
    const tailAutoDisabledOnDragUp = !Enhance.isTailFollow();

    // 5. 휠 스크롤: 미니맵 위에서 휠을 굴리면 본문이 스크롤됨
    const beforeWheel = content.scrollTop;
    const wEv = new WheelEvent('wheel', { deltaY: 260, deltaMode: 0, cancelable: true, bubbles: true });
    surface.dispatchEvent(wEv);
    const afterWheel = content.scrollTop;
    const wheelDelta = afterWheel - beforeWheel;

    await invoke('debug_report', {
      report: {
        phase: 'p3a-minimap',
        a11y: { surfaceAriaHidden, cloneInert, focusableInSurface },
        longDoc: {
          overflow: Math.round(mBot.overflow),
          mapOffset: Math.round(mBot.mapOffset),
          vpVisibleAtBottom,
          trackShiftedAtBottom,
        },
        click: { scrollAfterClick: Math.round(scrollAfterClick), expectedScroll: Math.round(expectedScroll), clickCenteredOk },
        drag: { draggingDuringHold, draggingAfterUp, outsideDragContinuous, thumbDragContinuous, tailAutoDisabledOnDragUp },
        wheel: { prevented: wEv.defaultPrevented, wheelDelta: Math.round(wheelDelta) },
        cspViolations: state.cspViolations,
      },
    });
  }

  async function p3aCoreReport() {
    const stats = await lastRenderTask;
    await new Promise((r) => setTimeout(r, 150));
    const body = $('#docBody');

    // 1. 코드 블록 도구 확인
    const codeCards = [...body.querySelectorAll('.code-card')];
    const rustCard = codeCards.find((c) => c.querySelector('.blk-lang')?.textContent === 'rust');
    const longCard = codeCards.find((c) => c.querySelector('.blk-lang')?.textContent === 'python');
    const diffCard = codeCards.find((c) => c.querySelector('.blk-lang')?.textContent === 'diff');
    const longFoldedBefore = !!longCard?.classList.contains('is-folded');
    longCard?.querySelector('.blk-actions .blk-btn')?.click();
    const longFoldedAfter = !!longCard?.classList.contains('is-folded');

    // 2. KaTeX 확인
    const mathEls = [...body.querySelectorAll('[data-math-style]')];
    const katexRendered = mathEls.filter((el) => el.querySelector('.katex')).length;
    const katexJsHref = body.querySelectorAll('.katex a[href^="javascript:"]').length;

    // 3. Mermaid 오류 격리·줌·내보내기·테마 캐시·인쇄 리셋
    const okCards = [...body.querySelectorAll('.mermaid-card.mermaid-ok')];
    const errCards = [...body.querySelectorAll('.mermaid-card.mermaid-error')];
    let zoomExport = null;
    let printResetOk = false;
    if (okCards[0]) {
      const snapBeforeZoom = await Diagram.exportSnapshot(okCards[0]);
      const pz = Diagram.ensurePanZoom(okCards[0]);
      if (pz) {
        pz.zoom(3);
        pz.pan({ x: 80, y: 60 });
      }
      const zoomBefore = pz ? pz.getZoom() : null;
      zoomExport = await Diagram.exportSnapshot(okCards[0]);
      zoomExport.zoomBefore = zoomBefore;
      zoomExport.sameSizeAfterZoom =
        snapBeforeZoom.pngWidth === zoomExport.pngWidth &&
        snapBeforeZoom.pngHeight === zoomExport.pngHeight &&
        snapBeforeZoom.svgLength === zoomExport.svgLength;
      Diagram.resetAllZoom();
      const zoomAfter = pz ? pz.getZoom() : null;
      printResetOk = zoomBefore !== null && zoomAfter !== null && Math.abs(zoomAfter - zoomBefore) > 0.5;
    }
    const prevSavedTheme = (() => { try { return localStorage.getItem('mdv.theme') || 'system'; } catch { return 'system'; } })();
    const initialEffective = (document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches)) ? 'dark' : 'light';
    const oppositeTheme = initialEffective === 'dark' ? 'light' : 'dark';
    const cacheBeforeTheme = Diagram.cacheSize();
    applyTheme(oppositeTheme);
    await new Promise((r) => setTimeout(r, 700));
    const cacheAfterOpposite = Diagram.cacheSize();
    applyTheme(initialEffective);
    await new Promise((r) => setTimeout(r, 300));
    const cacheAfterBack = Diagram.cacheSize();
    applyTheme(prevSavedTheme);

    // 4. 표 TSV/Markdown 복사 변환
    const tbl = body.querySelector('.table-wrap table');
    const tableTsv = tbl ? Enhance.tableToTsv(tbl) : '';
    const tableMd = tbl ? Enhance.tableToMarkdown(tbl) : '';

    // 5. 섹션 복사·앵커·접기
    const h2 = body.querySelector('h2[data-sourcepos]');
    const secMd = h2 ? Enhance.sectionMarkdown(h2, state.doc.text) : '';
    const secFoldBtn = h2?.querySelector('.sec-btn');
    secFoldBtn?.click();
    const secHiddenCount = body.querySelectorAll('.sec-hidden').length;
    secFoldBtn?.click();

    // 6. 우측 패널 목차·미니맵
    Enhance.openOutline();
    await new Promise((r) => setTimeout(r, 80));
    const tocItems = document.querySelectorAll('#tocPane .toc-link').length;
    Enhance.setMinimapEnabled(true);
    await new Promise((r) => setTimeout(r, 120));
    const mmClone = $('#minimapContent').firstElementChild;
    const mmDupIds = mmClone ? mmClone.querySelectorAll('[id]').length : -1;
    const mmInert = mmClone ? !!mmClone.inert : false;
    Enhance.toggleRightPanel();
    await new Promise((r) => setTimeout(r, 80));
    const mmClearedWhenHidden = $('#minimapContent').childElementCount === 0;

    // 7. A4 #5: CM6 편집기까지 띄워 5개 라이브러리 전체의 CSP 위반 0건 확인
    await Editing.toggle();
    await new Promise((r) => setTimeout(r, 250));
    const cmLoaded = Editor.isCM();
    await Editing.toggle();

    await invoke('debug_report', {
      report: {
        phase: 'p3a-core',
        code: {
          rustTitle: rustCard?.querySelector('.blk-file')?.textContent || '',
          rustHighlighted: (rustCard?.querySelectorAll('.hljs-keyword').length || 0) > 0,
          rustLineNumbers: rustCard?.querySelectorAll('.code-ln').length || 0,
          longFoldedBefore,
          longFoldedAfter,
          diffAdd: diffCard?.querySelectorAll('.diff-add').length || 0,
          diffDel: diffCard?.querySelectorAll('.diff-del').length || 0,
        },
        katex: {
          total: mathEls.length,
          rendered: katexRendered,
          jsHref: katexJsHref,
        },
        mermaid: {
          stats,
          okCount: okCards.length,
          errCount: errCards.length,
          errHasCopyBtn: errCards.every((c) => [...c.querySelectorAll('.blk-btn')].some((b) => b.textContent === '오류 복사')),
          errHasSource: errCards.every((c) => (c.querySelector('.mermaid-source code')?.textContent || '').trim().length > 0),
          zoomExport,
          printResetOk,
          cacheBeforeTheme,
          cacheAfterOpposite,
          cacheAfterBack,
        },
        table: { hasWrap: !!body.querySelector('.table-wrap'), tsv: tableTsv, md: tableMd },
        section: { md: secMd, anchorId: h2?.id || '', foldedCount: secHiddenCount },
        rightPanel: { tocItems, mmDupIds, mmInert, mmClearedWhenHidden },
        cmLoaded,
        cspViolations: state.cspViolations,
      },
    });
  }

  async function onChange(anchor, el, timing) {
    changes++;
    lastTiming = timing || { emittedAt: null, receivedAt: null, renderedAt: Date.now() / 1000 };
    lastCapture = { anchor, restoredStart: el ? Viewer.startLine(el) : null, scrollTop: $('#content').scrollTop };
    const n = changes;
    if (state.doc?.name === 'p3a-diff.md') {
      await lastRenderTask;
      if (changes === 1) Enhance.jumpChange(1);
      await invoke('debug_report', { report: p3aLiveReport('change') });
      return;
    }
    if (state.doc?.name === 'p3a-perf.md') {
      const stats = await lastRenderTask;
      const doneAt = Date.now() / 1000;
      const domMs = timing?.receivedAt ? Math.round((doneAt - timing.receivedAt) * 1000) : null;
      const totalMs = timing?.emittedAt ? Math.round((doneAt - timing.emittedAt) * 1000) : null;
      await invoke('debug_report', {
        report: {
          phase: 'change', changes, stats, domMs, totalMs,
          renderedAt: doneAt, cacheSize: Diagram.cacheSize(), cspViolations: state.cspViolations,
        },
      });
      return;
    }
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
    if (state.doc?.name === 'p3a-diff.md') {
      await new Promise((r) => setTimeout(r, 120));
      await invoke('debug_report', { report: p3aLiveReport('writing') });
      return;
    }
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
    await new Promise((r) => setTimeout(r, 300));
    const mdlocalBlocked = location.href === before ? 'blocked' : `navigated:${location.href}`;
    try { location.assign(new URL('/app.js', location.origin).href); } catch {}
    await new Promise((r) => setTimeout(r, 300));
    const sameHostOtherPathBlocked = location.href === before ? 'blocked' : `navigated:${location.href}`;
    const linkEscape = await invoke('open_link', { docId: d.docId, href: '../outside.md' }).then(() => 'opened', (e) => e.code);
    const forgedRequest = await invoke('open_doc', { requestId: 999999 }).then(() => 'opened', (e) => e.code);
    const report = {
      platform: state.platform,
      documentTitle: document.title,
      docName: d.name,
      docId: d.docId,
      textInfo: d.textInfo,
      treeRows: document.querySelectorAll('.tree-row').length,
      treeActive: $('.tree-row.active')?.title ?? null,
      frontmatterTable: [...doc.querySelectorAll('.frontmatter dt')].map((dt) => dt.textContent),
      security: {
        unpermittedCommand: unpermitted,
        newWindow,
        topLevelMdlocalNavigation: mdlocalBlocked,
        sameHostNonEntryNavigation: sameHostOtherPathBlocked,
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
    // 원격 이미지 Rust 프록시 (SPEC §2.4): P1a 보안 문서에서만 확인(네트워크 필요)
    if (d.name === 'security.md') {
      const remoteUrl = 'https://www.rust-lang.org/logos/rust-logo-512x512.png';
      const rbase = `${state.localBase}/r-${d.grant}/${d.docId}/`;
      const before = (await probeImage(rbase + encodeURIComponent(remoteUrl))).loaded;
      const allowed = await invoke('allow_remote_images', { docId: d.docId }).catch(() => null);
      report.remote = {
        beforeAllow: before,
        base: allowed && allowed.base === rbase,
        afterAllow: (await probeImage(rbase + encodeURIComponent(remoteUrl))).loaded,
        privateAfterAllow: (await probeImage(rbase + encodeURIComponent('http://127.0.0.1:9/a.png'))).loaded,
        metadataAfterAllow: (await probeImage(rbase + encodeURIComponent('http://169.254.169.254/latest/meta-data/'))).loaded,
        wrongGrant: (await probeImage(`${state.localBase}/r-wrong/${d.docId}/` + encodeURIComponent(remoteUrl))).loaded,
        otherDoc: (await probeImage(`${state.localBase}/r-${d.grant}/${d.docId + 999}/` + encodeURIComponent(remoteUrl))).loaded,
      };
    }
    await invoke('debug_report', { report });
  }

  return { onOpen, onFolderOpen, onChange, onMissing, onWriting };
})();

// 디버그 앱에서 실제 IPC와 CM6 상태 교체를 함께 확인한다.
async function reportTabSelftest() {
  const [a, b] = Tabs.all();
  if (state.p11Case === 'restore') {
    const checks = {restoredOrder:a?.name === 'a.md' && b?.name === 'b.md', restoredActive:!!b && state.doc === b};
    await T.event.emitTo('main', 'menu://action', 'close-tab');
    for (let i = 0; i < 40 && state.doc !== a; i++) await new Promise(resolve => setTimeout(resolve, 25));
    checks.nativeCloseTab = !!a && state.doc === a && Tabs.all().length === 1;
    await invoke('debug_report', {report:{phase:'p11', checks}});
    return;
  }
  const checks = {twoTabs: !!a && !!b && state.doc === b};
  try {
    if (!checks.twoTabs) throw new Error('두 문서를 열지 못했습니다');
    await Tabs.activate(a);
    await Editing.toggle();
    const original = Editor.getValue();
    Editor.insertAtCursor('\nP11 임시 편집', original.length);
    await Tabs.activate(b);
    checks.otherTabClean = !Editing.dirty(b) && !Editing.isEditing();
    await Tabs.activate(a);
    checks.draft = Editing.isEditing() && Editor.getValue().endsWith('P11 임시 편집');
    checks.draftPreview = $('#docBody').textContent.includes('P11 임시 편집');
    const input = $('#editor .cm-content');
    if (input) {
      input.dispatchEvent(new KeyboardEvent('keydown', {
        key:'z', code:'KeyZ', ctrlKey:state.platform !== 'macos', metaKey:state.platform === 'macos',
        bubbles:true, cancelable:true,
      }));
      checks.undo = Editor.getValue() === original;
    }
    const again = await invoke('open_in_root', {rel:a.rel});
    checks.duplicate = again.alreadyOpen && again.docId === a.docId;
    await Tabs.activate(b);
    await Tabs.saveSession();
  } catch (err) {
    await invoke('debug_report', {report:{phase:'p11', checks, error:errText(err)}});
    return;
  }
  await invoke('debug_report', {report:{phase:'p11', checks}});
}

/* ---------- 시작 ---------- */
(async function init() {
  $('#btnSidebar').onclick = toggleSidebar;
  $('#btnMenu').onclick = () => toggleAppMenu();
  let printDisclosure = null;
  window.addEventListener('beforeprint', () => {
    const details = $('#docMeta details:not([open])');
    if (details) { printDisclosure = details; details.open = true; }
  });
  window.addEventListener('afterprint', () => {
    if (printDisclosure) printDisclosure.open = false;
    printDisclosure = null;
  });
  $('#btnMenu').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    if ($('#appMenu').hidden) toggleAppMenu(e.key === 'ArrowUp');
  });
  $('#btnLinks').onclick = () => setLinksOpen($('#linksPane').hidden);
  $('#btnLinks').onkeydown = (event) => {
    if (event.key !== 'Escape' || $('#linksPane').hidden) return;
    event.preventDefault();
    setLinksOpen(false, true);
  };
  $('#linksPane').onkeydown = (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    setLinksOpen(false, true);
  };
  document.addEventListener('pointerdown', (event) => {
    if (!$('#linksPane').hidden && !event.target.closest('#linksPane, #btnLinks')) setLinksOpen(false);
  });
  const toolbarObserver = new ResizeObserver(() => {
    const width = $('#sidebar').offsetWidth;
    const half = Math.min(520, innerWidth - 16) / 2;
    const center = Math.min(innerWidth - half - 8, Math.max(half + 8, (width + innerWidth) / 2));
    $('.toolbar').style.setProperty('--nav-width', `${width}px`);
    $('#workspaceSearchDialog').style.setProperty('--search-center', `${center}px`);
  });
  toolbarObserver.observe($('#sidebar'));
  toolbarObserver.observe($('#layout'));
  let savedTheme = 'system';
  try { savedTheme = localStorage.getItem('mdv.theme') || 'system'; } catch {}
  applyTheme(THEMES.includes(savedTheme) ? savedTheme : 'system');
  let savedWidth = 'normal';
  try { savedWidth = localStorage.getItem('mdv.docWidth') || 'normal'; } catch {}
  applyDocWidth(DOC_WIDTHS.includes(savedWidth) ? savedWidth : 'normal');
  Tabs.init();
  await Editing.init();
  if (typeof Enhance !== 'undefined') Enhance.init();
  if (typeof AgentTools !== 'undefined') await AgentTools.init();
  if (typeof P4 !== 'undefined') {
    await P4.init({
      openRequest,
      openInRoot,
      applySidebarHidden: setSidebarHidden,
    });
  }
  if (typeof P5 !== 'undefined') {
    await P5.init({ openInRoot });
  }
  DocTree.init({
    onOpen: openInRoot,
    onToggleHidden: (show) => {
      invoke('set_show_hidden', { show });
      if (typeof P4 !== 'undefined') P4.saveSession({ showHidden: show });
    },
  });

  // 리스너를 먼저 등록한 뒤 app_ready를 부른다: 준비 전 요청은 응답으로, 이후 요청은 이벤트로 정확히 한 번 (SPEC §8.1)
  const queued = [];
  let batchTimer;
  await listen('open://request', ev => {
    queued.push(ev.payload);
    clearTimeout(batchTimer);
    batchTimer = setTimeout(() => void openBatch(queued.splice(0)), 20);
  });
  await listen('menu://action', async ({ payload }) => {
    const action = nativeMenuActions.get(payload);
    if (!action || modalOpen()) return;
    try { await action(); }
    catch (err) { setStatus(errText(err)); }
  });
  await listen('workspace://tree', (ev) => {
    const tree = ev.payload;
    if (tree.rootGen < Math.max(workspaceTree?.rootGen ?? 0, folderView?.rootGen ?? 0)) return;
    workspaceTree = tree;
    DocTree.setData(tree);
    P4.onTreeRoot(tree.rootName, tree.rootGen);
    updateEmptyMessage();
  });
  await listen('workspace://status', (ev) => setStatus(ev.payload));
  await listen('workspace://new-documents', ({payload}) => {
    if (payload.rootGen === Tabs.getRoot()) void Editing.exclusive(() => Tabs.openCreated(payload.paths));
  });
  await listen('doc://conflict', (ev) => onExternalChange(ev.payload, true));
  await listen('doc://external-change', (ev) => onExternalChange(ev.payload));
  await listen('doc://status', (ev) => { if (state.doc && ev.payload.docId === state.doc.docId) setStatus(ev.payload.message); });
  await listen('doc://missing', (ev) => {
    Tabs.flag(ev.payload.docId, 'missing', true);
    if (!state.doc || ev.payload.docId !== state.doc.docId) return;
    state.missing = true;
    const anchor = Viewer.captureAnchor();
    renderDoc({ anchor, lineMap: null });
    if (state.selftest && !state.p2Case) SelfTest.onMissing();
  });
  await listen('doc://writing', (ev) => {
    Tabs.flag(ev.payload.docId, 'writing', !!ev.payload.active);
    if (state.doc && ev.payload.docId === state.doc.docId) {
      state.writing = !!ev.payload.active;
      $('#writing').hidden = !state.writing;
      if (typeof Enhance !== 'undefined') Enhance.onWritingChange(state.writing);
      if (typeof P5 !== 'undefined') P5.applyGitMarkers();
      if (typeof AgentTools !== 'undefined') AgentTools.refresh();
      renderStatusbar();
    }
    if (state.selftest && !state.p2Case) SelfTest.onWriting();
  });

  const info = await invoke('app_ready');
  state.localBase = info.localBase;
  state.platform = info.platform;
  initWindowControls();
  state.selftest = info.selftest;
  state.p2Case = info.p2Case;
  state.p11Case = info.p11Case;
  if (info.recoveries.length) {
    const lines = info.recoveries.map((r) => `${r.date} — ${r.name}`).join('\n');
    Editing.ask('복구 사본', lines, [['reveal', '최근 복구 사본 보기'], ['', '확인']]).then((ans) => {
      if (ans === 'reveal') invoke('reveal_recovery', { id: info.recoveries[0].id }).catch((e) => setStatus(errText(e)));
    });
  }
  applyTooltips();
  const hasExplicit = info.pending.length > 0;
  if (!hasExplicit && typeof P4 !== 'undefined' && !state.p2Case) setStartupStatus('최근 세션을 불러오는 중…');
  if (typeof P4 !== 'undefined' && !state.p2Case) {
    await P4.initSession(hasExplicit);
  }
  if (hasExplicit) {
    await openBatch(info.pending);
    if (state.p11Case) await reportTabSelftest();
  }
  if (!state.doc && !folderView) showEmpty();
})().catch((error) => {
  $('#startupLoading').hidden = false;
  $('#startupProgress').hidden = true;
  $('#docBody').removeAttribute('aria-busy');
  setStartupStatus('MarkGlide를 시작하지 못했습니다. 앱을 닫고 다시 열어 주세요.');
  console.error(error);
});
