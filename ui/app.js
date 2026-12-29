// Glide 뷰어와 편집 UI. npm 없이 window.__TAURI__ 사용 (withGlobalTauri).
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
  if (state.cspViolations.length >= 100) state.cspViolations.shift();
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
  const k = state.platform === 'windows' ? key.replace('\\', '\\(₩)') : key;
  if (state.platform === 'macos') return `⌘${k}`;
  return `Ctrl+${k.replace('⇧', 'Shift+')}`;
}
function applyTooltips() {
  $('#workspaceSearchShortcut').textContent = shortcutLabel('K');
  const settingsShortcut = $('#sidebarSettingsShortcut');
  if (settingsShortcut) settingsShortcut.textContent = shortcutLabel(',');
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
  const settings = $('#settingsPanel');
  if (mod(e) && e.key === ',' && !e.isComposing && (!modalOpen() || settings.open)) {
    e.preventDefault();
    if (settings.open) settings.close();
    else openSettings();
    return;
  }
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
  const inEditor = e.target.closest('#editor,.block-editor');
  if (state.platform === 'macos' && e.metaKey && !e.shiftKey && !e.altKey && !inEditor && (e.key === '[' || e.key === ']')) {
    e.preventDefault();
    e.stopPropagation();
    if (typeof P4 !== 'undefined') (e.key === '[' ? P4.goBack() : P4.goForward());
    return;
  }
  if (k === 'k' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); if (typeof P4 !== 'undefined') P4.openQuickOpen(); }
  else if (k === 'w' && !e.shiftKey && state.platform === 'windows') { e.preventDefault(); e.stopPropagation(); Editing.exclusive(Tabs.closeActive); }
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
let sidebarHidden = false;
let emptySidebarHidden = true;

function hasWorkspace() {
  return !!(state.doc || folderView || workspaceTree);
}

function syncSidebarVisibility() {
  const layout = $('#layout');
  const hidden = hasWorkspace() ? sidebarHidden : emptySidebarHidden;
  if (layout.classList.contains('no-side') === hidden) return;
  if (hidden && !$('#workspaceMenu').hidden) {
    closePopupMenu();
    $('#btnSidebar').focus({ preventScroll: true });
  }
  layout.classList.toggle('no-side', hidden);
  Enhance.syncRightPanel();
}
function setSidebarHidden(hidden, persist = true) {
  sidebarHidden = !!hidden;
  syncSidebarVisibility();
  if (persist && typeof P4 !== 'undefined') P4.saveSession({ sidebarHidden });
}
function toggleSidebar() {
  const layout = $('#layout');
  if (layout.classList.contains('compact-side')) {
    layout.classList.toggle('side-overlay');
    Enhance.syncRightPanel();
    if (layout.classList.contains('side-overlay')) $('#btnWorkspaceMenu').focus();
    else $('#btnSidebar').focus();
    return;
  }
  const hidden = !layout.classList.contains('no-side');
  if (hasWorkspace()) setSidebarHidden(hidden);
  else {
    emptySidebarHidden = hidden;
    syncSidebarVisibility();
  }
}

/* 본문 폭 4단계: 좁게(640px) · 보통(780px) · 넓게(1080px) · 아주 넓게(1360px). 화면·인쇄 같은 규칙, 기기별 저장 (SPEC §6.5, §10 P3a+ ⑥) */
const DOC_WIDTHS = ['narrow', 'normal', 'wide', 'xwide'];
function applyDocWidth(w, persist = true) {
  const next = DOC_WIDTHS.includes(w) ? w : 'normal';
  document.documentElement.dataset.docWidth = next;
  if (persist) {
    try { localStorage.setItem('mdv.docWidth', next); } catch {}
    if (typeof P4 !== 'undefined') P4.saveSession({ docWidth: next });
  }
  if (typeof Enhance !== 'undefined') Enhance.refreshNavigation();
}
function cycleDocWidth() {
  const cur = document.documentElement.dataset.docWidth || 'normal';
  applyDocWidth(DOC_WIDTHS[(DOC_WIDTHS.indexOf(cur) + 1) % DOC_WIDTHS.length]);
}

/* 본문 글꼴은 저장한 값과 현재 사용할 수 있는 값을 구분한다 (SPEC §6.5, §8.2). */
const DOC_FONTS = {
  system: [],
  'nanum-gothic': ['NanumGothic', '나눔고딕'],
  'nanum-square': ['NanumSquare Neo', 'NanumSquare Neo TTF', 'NanumSquare Neo OTF', 'NanumSquare Neo Variable', '나눔스퀘어 네오 TTF'],
  roboto: ['Roboto'],
  'noto-sans': ['Noto Sans'],
  'system-serif': ['AppleMyungjo'],
  'nanum-myeongjo': ['NanumMyeongjo', '나눔명조'],
  d2coding: ['D2Coding'],
};
const docFontPicker = $('#settingDocFont');
const docFontTrigger = $('#docFontTrigger');
const docFontPopup = $('#docFontPopup');
const docFontList = $('#docFontList');
const docFontOptions = [...docFontList.querySelectorAll('[role="option"]')];
const docFontInstallResults = new Map();
let preferredDocFont = 'system';
let installingDocFont = null;
let cachedInstalledDocFonts = null;
let cachedDocFontPlatform = null;

function measureInstalledDocFonts(force = false) {
  if (!force && cachedInstalledDocFonts && cachedDocFontPlatform === state.platform) {
    return cachedInstalledDocFonts;
  }
  const installed = new Set(['system']);
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return installed;
  const sample = '한글 글꼴 폭 확인 가나다라마 WWW iii 0123456789';
  const measure = (family) => {
    ctx.font = `32px ${family}`;
    return ctx.measureText(sample).width;
  };
  // 기준 글꼴의 한글 대체가 후보와 겹칠 수 있으므로 폭이 하나라도 다르면 설치로 본다.
  const baselines = ['monospace', 'serif', 'sans-serif'].map((family) => [family, measure(family)]);
  for (const [font, defaultNames] of Object.entries(DOC_FONTS)) {
    const names = font === 'system-serif' && state.platform === 'windows' ? ['Batang', '바탕'] : defaultNames;
    if (names.some((name) => baselines.some(([family, width]) => measure(`"${name}", ${family}`) !== width))) {
      installed.add(font);
    }
  }
  cachedInstalledDocFonts = installed;
  cachedDocFontPlatform = state.platform;
  return installed;
}

function refreshDocFontSettings(installed = measureInstalledDocFonts()) {
  const active = installed.has(preferredDocFont) ? preferredDocFont : 'system';
  const windows = state.platform === 'windows';
  const value = $('#docFontValue');
  $('#docFontSystemSerif .doc-font-sample').textContent = windows ? '바탕' : '시스템 명조';
  for (const option of docFontOptions) {
    const font = option.dataset.font;
    const available = installed.has(font);
    const name = option.querySelector('.doc-font-sample').textContent;
    option.setAttribute('aria-disabled', String(!available));
    option.setAttribute('aria-selected', String(font === active));
    if (font === active) {
      value.dataset.font = font;
      value.textContent = font === 'system' ? `${name} · ${windows ? '맑은 고딕' : '산돌고딕'}` : name;
    }

    const row = option.parentElement;
    const action = row.querySelector('.doc-font-action');
    const status = row.querySelector('.doc-font-result');
    if (available) docFontInstallResults.delete(font);
    const result = docFontInstallResults.get(font);
    if (action) {
      action.hidden = available || !!result;
      if (action.hasAttribute('data-install-font')) {
        action.disabled = installingDocFont !== null;
        action.textContent = installingDocFont === font ? '설치 중…' : '설치';
        action.setAttribute('aria-label', `${name} ${action.textContent}`);
      }
    }
    if (status) {
      const message = result?.message ?? (!available && !action ? '없음' : '');
      if (status.textContent !== message) status.textContent = message;
      status.title = result?.detail ?? '';
      status.toggleAttribute('data-error', !!result?.failed);
    }
  }
  const note = $('#docFontNote');
  const installNote = $('#docFontInstallNote');
  const downloadNote = $('#docFontDownloadNote');
  installNote.hidden = !docFontList.querySelector('[data-install-font]:not([hidden])');
  downloadNote.hidden = !docFontList.querySelector('[data-download-font]:not([hidden])');
  note.hidden = installNote.hidden && downloadNote.hidden;
  if (note.hidden) docFontList.removeAttribute('aria-describedby');
  else docFontList.setAttribute('aria-describedby', note.id);
  placeDocFontPopup();

  const root = document.documentElement;
  if (root.dataset.docFont !== active) {
    root.dataset.docFont = active;
    if (typeof Enhance !== 'undefined') Enhance.refreshNavigation();
  }
}

function applyDocFont(v, persist = true, installed) {
  preferredDocFont = Object.hasOwn(DOC_FONTS, v) ? v : 'system';
  if (persist) {
    try { localStorage.setItem('mdv.docFont', preferredDocFont); } catch {}
    if (typeof P4 !== 'undefined') P4.saveSession({ docFont: preferredDocFont });
  }
  refreshDocFontSettings(installed);
}

async function installDocFont(option) {
  if (installingDocFont !== null) return;
  const font = option.dataset.font;
  setActiveDocFontOption(option);
  docFontList.focus({ preventScroll: true });
  installingDocFont = font;
  refreshDocFontSettings();
  let installed;
  try {
    await invoke('font_install', { font });
    installed = measureInstalledDocFonts(true);
    for (const delay of [150, 300, 600]) {
      if (installed.has(font)) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
      installed = measureInstalledDocFonts(true);
    }
    if (!installed.has(font)) {
      docFontInstallResults.set(font, { message: '다시 시작 필요', detail: '앱을 다시 시작하면 적용돼요' });
    }
  } catch (error) {
    docFontInstallResults.set(font, { message: '설치 실패', detail: errText(error), failed: true });
  } finally {
    installingDocFont = null;
    if (installed?.has(font)) applyDocFont(font, true, installed);
    else refreshDocFontSettings(installed);
  }
}

function setActiveDocFontOption(option) {
  docFontList.querySelector('[data-active]')?.removeAttribute('data-active');
  option.setAttribute('data-active', '');
  docFontList.setAttribute('aria-activedescendant', option.id);
  const row = option.parentElement.getBoundingClientRect();
  const popup = docFontPopup.getBoundingClientRect();
  if (row.top < popup.top) docFontPopup.scrollTop += row.top - popup.top;
  else if (row.bottom > popup.bottom) docFontPopup.scrollTop += row.bottom - popup.bottom;
}

function placeDocFontPopup() {
  if (docFontPopup.hidden) return;
  const anchor = docFontTrigger.getBoundingClientRect();
  const bounds = $('#settingsDisplay').getBoundingClientRect();
  if (anchor.bottom <= bounds.top || anchor.top >= bounds.bottom) {
    closeDocFontPopup();
    return;
  }

  // 설정의 스크롤 영역에 잘리지 않도록 창 좌표로 배치한다.
  const gap = 4;
  const above = Math.max(0, anchor.top - bounds.top - gap);
  const below = Math.max(0, bounds.bottom - anchor.bottom - gap);
  docFontPopup.style.minWidth = `${anchor.width}px`;
  docFontPopup.style.maxWidth = `${anchor.right - $('#settingsPanel').getBoundingClientRect().left - gap}px`;
  docFontPopup.style.maxHeight = 'none';
  const opensUp = docFontPopup.offsetHeight > below && above > below;
  docFontPopup.style.maxHeight = `${opensUp ? above : below}px`;
  const popup = docFontPopup.getBoundingClientRect();
  docFontPopup.style.left = `${anchor.right - popup.width}px`;
  docFontPopup.style.top = `${opensUp ? anchor.top - gap - popup.height : anchor.bottom + gap}px`;
}

function closeDocFontPopup(restoreFocus = false) {
  if (docFontPopup.hidden) return;
  docFontPopup.hidden = true;
  docFontTrigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus) docFontTrigger.focus({ preventScroll: true });
}

function openDocFontPopup() {
  refreshDocFontSettings(measureInstalledDocFonts(true));
  docFontTrigger.scrollIntoView({ block: 'nearest' });
  docFontPopup.hidden = false;
  docFontTrigger.setAttribute('aria-expanded', 'true');
  placeDocFontPopup();
  if (docFontPopup.hidden) return;
  docFontPopup.scrollTop = 0;
  setActiveDocFontOption(docFontList.querySelector('[aria-selected="true"]'));
  docFontList.focus({ preventScroll: true });
}

function chooseDocFontOption(option) {
  if (option.getAttribute('aria-disabled') === 'true') return;
  applyDocFont(option.dataset.font);
  closeDocFontPopup(true);
}

function initDocFontPicker(panel) {
  docFontTrigger.onclick = () => {
    if (docFontPopup.hidden) openDocFontPopup();
    else closeDocFontPopup(true);
  };
  docFontTrigger.onkeydown = (event) => {
    if (!docFontPopup.hidden || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    openDocFontPopup();
  };
  docFontPicker.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !docFontPicker.contains(event.relatedTarget)) closeDocFontPopup();
  });
  panel.addEventListener('pointerdown', (event) => {
    if (!docFontPicker.contains(event.target)) closeDocFontPopup();
  });
  panel.addEventListener('cancel', (event) => {
    if (docFontPopup.hidden) return;
    event.preventDefault();
    closeDocFontPopup(true);
  });
  panel.addEventListener('close', () => closeDocFontPopup());
  $('#settingsDisplay').addEventListener('scroll', placeDocFontPopup, { passive: true });
  window.addEventListener('resize', placeDocFontPopup);

  docFontList.addEventListener('focusin', (event) => {
    const option = event.target.closest('.doc-font-row')?.querySelector('[role="option"]');
    if (option) setActiveDocFontOption(option);
  });
  docFontList.onkeydown = (event) => {
    const active = document.getElementById(docFontList.getAttribute('aria-activedescendant'));
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const index = Math.max(0, Math.min(docFontOptions.length - 1, docFontOptions.indexOf(active) + step));
      setActiveDocFontOption(docFontOptions[index]);
      docFontList.focus({ preventScroll: true });
    } else if (event.target === docFontList && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      chooseDocFontOption(active);
    } else if (event.target === docFontList && event.key === 'Tab' && !event.shiftKey) {
      const action = active.parentElement.querySelector('.doc-font-action:not([hidden], :disabled)');
      if (action) {
        event.preventDefault();
        action.focus({ preventScroll: true });
      }
    }
  };
  for (const option of docFontOptions) {
    option.onclick = () => {
      setActiveDocFontOption(option);
      docFontList.focus({ preventScroll: true });
      chooseDocFontOption(option);
    };
    const install = option.parentElement.querySelector('[data-install-font]');
    if (install) install.onclick = () => installDocFont(option);
  }
  for (const download of docFontList.querySelectorAll('[data-download-font]')) {
    download.onclick = () => invoke('open_external', { url: download.dataset.downloadFont })
      .catch((error) => setStatus(errText(error)));
  }
}

const DOC_FONT_SIZES = ['small', 'normal', 'large'];
function applyDocFontSize(v, persist = true) {
  const next = DOC_FONT_SIZES.includes(v) ? v : 'normal';
  document.documentElement.dataset.docFontSize = next;
  if (persist) {
    try { localStorage.setItem('mdv.docFontSize', next); } catch {}
    if (typeof P4 !== 'undefined') P4.saveSession({ docFontSize: next });
  }
  if (typeof Enhance !== 'undefined') Enhance.refreshNavigation();
}
const DOC_LINE_HEIGHTS = ['compact', 'normal', 'relaxed'];
function applyDocLineHeight(v, persist = true) {
  const next = DOC_LINE_HEIGHTS.includes(v) ? v : 'normal';
  document.documentElement.dataset.docLineHeight = next;
  if (persist) {
    try { localStorage.setItem('mdv.docLineHeight', next); } catch {}
    if (typeof P4 !== 'undefined') P4.saveSession({ docLineHeight: next });
  }
  if (typeof Enhance !== 'undefined') Enhance.refreshNavigation();
}

/* 인쇄: WKWebView는 window.print()를 무시하므로 네이티브 명령 사용. 인쇄 전 다이어그램 줌 리셋 (SPEC §4.4) */
async function printDoc() {
  const doc = state.doc;
  if (!doc || !await StructuredEdit.flush() || state.doc !== doc) return;
  if (!Editing.closeInline(false)) return;
  if (!await Editing.ensurePreview(doc)) return;
  try { await lastRenderTask; } catch (e) { setStatus(errText(e)); return; }
  if (doc !== state.doc) return;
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
function applyTheme(t, persist = true) {
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.dataset.theme = t;
  if (persist) {
    try { localStorage.setItem('mdv.theme', t); } catch {}
    if (typeof P4 !== 'undefined') P4.saveSession({ theme: t });
  }
  if (typeof Diagram !== 'undefined') Diagram.onThemeChange();
  if (typeof Enhance !== 'undefined') {
    Enhance.invalidateMapStyles?.();
    Enhance.updateMinimapViewport();
  }
}
const RELEASES_PAGE = 'https://github.com/KangDongJi/Glide/releases';

function refreshAppInfo() {
  const current = $('#settingsAppVersion');
  $('#settingsReleaseNotes').hidden = !navigator.onLine;
  void T.app.getVersion().then((version) => { current.textContent = `v${version}`; })
    .catch(() => { current.textContent = '현재 버전 확인 불가'; });
}

function openSettings() {
  const panel = $('#settingsPanel');
  if (panel.open) return;
  closePopupMenu(true);
  panel.querySelector(`[name="settingsTheme"][value="${document.documentElement.dataset.theme || 'system'}"]`).checked = true;
  panel.querySelector(`[name="settingsWidth"][value="${document.documentElement.dataset.docWidth || 'normal'}"]`).checked = true;
  refreshDocFontSettings();
  panel.querySelector(`[name="settingsFontSize"][value="${document.documentElement.dataset.docFontSize || 'normal'}"]`).checked = true;
  panel.querySelector(`[name="settingsLineHeight"][value="${document.documentElement.dataset.docLineHeight || 'normal'}"]`).checked = true;
  $('#settingAutoFoldCode').checked = Enhance.isAutoFoldCode();
  $('#settingMap').checked = Enhance.isMinimapEnabled();
  $('#settingFixedToc').checked = Enhance.isFixedTocEnabled();
  panel.querySelector(`[name="settingsEditSplit"][value="${Editing.isSplitRequested() ? 'split' : 'source'}"]`).checked = true;
  $('#settingSourceWrap').checked = Editor.isSourceWrap();
  $('#settingSyncScroll').checked = Editing.isSync();
  $('#settingInlineEdit').checked = Editing.isInlineEditEnabled();
  $('#settingHiddenFolders').checked = DocTree.isShowHidden();
  updateSettingWidths();
  panel.showModal();
  panel.querySelector('[role="tab"][aria-selected="true"]').focus();
  void refreshAppInfo();
}

function updateSettingWidths() {
  const style = getComputedStyle($('#layout'));
  $('#settingPanelWidths').textContent = `파일 트리 ${parseInt(style.getPropertyValue('--side-w'), 10)}px · 미니맵 ${parseInt(style.getPropertyValue('--right-w'), 10)}px`;
}

function initSettings() {
  const panel = $('#settingsPanel');
  for (const event of ['online', 'offline']) {
    window.addEventListener(event, () => { if (panel.open) void refreshAppInfo(); });
  }
  const tabs = [...$('#settingsCategories').querySelectorAll('[role="tab"]')];
  function selectCategory(selected) {
    for (const tab of tabs) {
      const active = tab === selected;
      tab.tabIndex = active ? 0 : -1;
      tab.setAttribute('aria-selected', String(active));
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
    }
    selected.focus();
  }
  for (const tab of tabs) tab.onclick = () => selectCategory(tab);
  $('#settingsCategories').onkeydown = (event) => {
    const current = tabs.indexOf(document.activeElement);
    const next = { ArrowUp: (current + tabs.length - 1) % tabs.length,
      ArrowDown: (current + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    selectCategory(tabs[next]);
  };
  $('#settingsClose').onclick = () => panel.close();
  $('#settingsReleaseNotes').onclick = () => invoke('open_external', { url: RELEASES_PAGE })
    .catch((error) => setStatus(errText(error)));
  $('#btnSidebarSettings').onclick = openSettings;
  let backdropPressed = false;
  panel.onpointerdown = (event) => { backdropPressed = event.target === panel; };
  panel.onclick = (event) => {
    if (backdropPressed && event.target === panel) panel.close();
    backdropPressed = false;
  };
  $('#settingTheme').onchange = (event) => applyTheme(event.target.value);
  $('#settingWidth').onchange = (event) => applyDocWidth(event.target.value);
  initDocFontPicker(panel);
  $('#settingFontSize').onchange = (event) => applyDocFontSize(event.target.value);
  $('#settingLineHeight').onchange = (event) => applyDocLineHeight(event.target.value);
  $('#settingAutoFoldCode').onchange = (event) => Enhance.setAutoFoldCode(event.target.checked);
  $('#settingMap').onchange = (event) => Enhance.setMinimapEnabled(event.target.checked);
  $('#settingFixedToc').onchange = (event) => Enhance.setFixedTocEnabled(event.target.checked);
  $('#settingEditSplit').onchange = (event) => Editing.setSplitRequested(event.target.value === 'split');
  $('#settingSourceWrap').onchange = (event) => {
    Editor.setSourceWrap(event.target.checked);
    Enhance.refreshSourceMinimap();
  };
  $('#settingSyncScroll').onchange = (event) => Editing.setSync(event.target.checked);
  $('#settingInlineEdit').onchange = (event) => {
    Editing.setInlineEditEnabled(event.target.checked);
    refreshDocMeta();
  };
  $('#settingHiddenFolders').onchange = (event) => DocTree.setShowHidden(event.target.checked);
  $('#resetPanelWidths').onclick = () => {
    $('#layout').style.setProperty('--side-w', '264px');
    P4.saveSession({ sideWidth: '264px' });
    Enhance.setRightWidth(128, true);
    Editing.resetSplitWidth();
    Enhance.syncRightPanel();
    updateSettingWidths();
  };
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
let printDisclosure = null;

function closePopupMenu(restoreFocus = false) {
  if (!openMenu) return;
  const { menu, trigger, restore } = openMenu;
  openMenu = null;
  menu.hidden = true;
  // 동적 팝업 메뉴의 버튼 클로저가 닫힌 문서·트리 노드를 붙잡지 않도록 비운다.
  if (menu.id === 'workspaceMenu') $('#workspaceRecentList')?.replaceChildren();
  else menu.replaceChildren();
  trigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) restore();
}

function menuItems(menu) { return [...menu.querySelectorAll(':is([role="menuitem"], [role="menuitemradio"]):not(:disabled)')]; }

function showPopupMenu(menu, trigger, { last = false, initial, position, restore = () => trigger?.focus() } = {}) {
  closePopupMenu();
  openMenu = { menu, trigger, restore };
  menu.hidden = false;
  trigger?.setAttribute('aria-expanded', 'true');
  position?.();
  (initial ?? menuItems(menu.querySelector('.menu-categories') || menu).at(last ? -1 : 0))?.focus();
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
  if (openMenu.menu.id === 'codeLanguageList' && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    if (!e.repeat) document.activeElement.click();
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
  const groups = [
    ['파일', [
      ['새 문서', () => $('#btnNewDoc').click(), '', $('#btnNewDoc').disabled],
      ['파일 열기', () => invoke('pick_open'), 'O'],
      ['폴더 열기', () => invoke('pick_folder'), '⇧O'],
      ['탭 닫기', () => Editing.exclusive(Tabs.closeActive), 'W', !hasDoc],
    ]],
    ['편집', [
      ['읽기·편집 전환', () => Editing.changeMode(), 'E', !hasDoc],
      ['저장', () => Editing.save(), 'S', !hasDoc],
      [Editing.isSync() ? '스크롤 연동 끄기' : '스크롤 연동 켜기', () => Editing.toggleSync(), '⇧Y', !Editing.isEditing()],
    ]],
    ['보기', [
      ['미리보기', () => $('#btnRead').click(), '', !hasDoc],
      ['원문만 보기', () => Editing.showSourceView(false), '', !hasDoc],
      ['원문·미리보기 나란히 보기', () => Editing.showSourceView(true), '', !hasDoc],
      ['변경 기록', () => {
        $('#timelineDialog').showModal();
        AgentTools.refresh(true);
      }, '', !hasDoc],
    ]],
    ['이동', [
      ['파일, 문서 검색', () => P4.openQuickOpen(), 'K'],
      ['문서에서 찾기', () => Editing.findInDocument(), 'F', !hasDoc],
      ['관련 링크', () => setLinksOpen(true), '', !hasDoc],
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

  function menuIcon(id, cls) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    if (cls) svg.setAttribute('class', cls);
    const use = document.createElementNS(svg.namespaceURI, 'use');
    use.setAttribute('href', '#i-' + id);
    svg.append(use);
    return svg;
  }
  const categoryIcons = { 파일: 'folder', 편집: 'code', 보기: 'eye', 이동: 'arrow-right' };
  for (const [label, commands] of groups) {
    const category = document.createElement('button');
    category.type = 'button';
    category.className = 'app-menu-item';
    category.setAttribute('role', 'menuitem');
    category.setAttribute('aria-controls', actions.id);
    category.setAttribute('aria-expanded', 'false');
    category.tabIndex = -1;
    category.append(menuIcon(categoryIcons[label]), label, menuIcon('chevron', 'menu-chevron'));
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
    setLinksOpen(false);
    renderAppMenu();
    showPopupMenu(menu, btn, { last });
  } else {
    closePopupMenu(true);
  }
}

function placeLinksPane() {
  const pane = $('#linksPane');
  if (pane.hidden) return;
  const left = $('#btnMenu').getBoundingClientRect().left;
  pane.style.left = `${Math.max(8, Math.min(left, innerWidth - pane.offsetWidth - 8))}px`;
}

function setLinksOpen(open, restore = false) {
  const pane = $('#linksPane');
  pane.hidden = !open;
  if (open) {
    placeLinksPane();
    P5.onLinksTabActivated();
    pane.focus({ preventScroll: true });
  }
  if (restore) $('#btnMenu').focus({ preventScroll: true });
}

function closeAppWindow() {
  T.window.getCurrentWindow().close().catch((error) => setStatus(errText(error)));
}

function sideMinWidth() {
  const nav = $('.toolbar-nav');
  const end = [$('#btnForward'), $('#btnSidebar')].find((item) => item?.getClientRects().length);
  if (nav && end) {
    const style = getComputedStyle(nav);
    const modeWidth = $('#modeTools').getBoundingClientRect().width;
    // 버튼 묶음의 현재 위치는 패널 너비를 따라가므로 최소 너비에는 필요한 공간만 더한다.
    const modeSpace = modeWidth ? modeWidth + parseFloat(style.columnGap) : 0;
    const endOffset = end.getBoundingClientRect().right - nav.getBoundingClientRect().left;
    return Math.max(160, Math.ceil(endOffset + modeSpace + parseFloat(style.paddingInlineEnd)));
  }
  const macInset = state.platform === 'macos' && !document.documentElement.classList.contains('macos-fullscreen') ? 77 : 0;
  return Math.max(160, 152 + macInset);
}

function syncToolbarLayout() {
  const layout = $('#layout');
  if (layout.style.getPropertyValue('--side-min') !== `${sideMinWidth()}px`) Enhance.syncRightPanel();
  const width = layout.classList.contains('compact-side') ? 0 : $('#sidebar').offsetWidth;
  const macInset = state.platform === 'macos' && !document.documentElement.classList.contains('macos-fullscreen')
    ? (innerWidth <= 600 ? 82 : 77)
    : 0;
  const navWidth = Math.max((innerWidth <= 600 ? 73 : 152) + macInset, width);
  const toolbar = $('.toolbar');
  toolbar.style.setProperty('--nav-width', navWidth + 'px');
  toolbar.classList.toggle('compact-search', toolbar.clientWidth - $('.toolbar-nav').offsetWidth <= 700);
  placeLinksPane();
}

function initWindowControls() {
  document.documentElement.dataset.platform = state.platform;
  const win = T.window.getCurrentWindow();
  if (state.platform === 'macos') {
    const syncFullscreen = async () => {
      const fullscreen = await win.isFullscreen();
      document.documentElement.classList.toggle('macos-fullscreen', !!fullscreen);
      syncToolbarLayout();
    };
    win.onResized(() => syncFullscreen().catch(() => {})).catch(() => {});
    syncFullscreen().catch(() => syncToolbarLayout());
    return;
  }
  if (state.platform !== 'windows') return;
  const maximize = $('#btnMaximize');
  const update = async () => {
    const maximized = await win.isMaximized();
    const label = maximized ? '창 복원' : '창 최대화';
    maximize.title = label;
    maximize.setAttribute('aria-label', label);
    maximize.querySelector('use').setAttribute('href', maximized ? '#i-window-restore' : '#i-window-max');
  };
  const report = (error) => setStatus(errText(error));
  $('#windowControls').hidden = false;
  $('#btnMinimize').onclick = () => win.minimize().catch(report);
  maximize.onclick = () => win.toggleMaximize().then(update).catch(report);
  $('#btnWindowClose').onclick = closeAppWindow;
  win.onResized(() => update().catch(report)).catch(report);
  update().catch(report);
}

/* ---------- 문서 열기 ---------- */
// 열기 요청마다 번호를 매기고, 가장 마지막 요청의 응답만 채택한다 (늦게 온 이전 응답 무시).
let openSeq = 0;
let workspaceTree = null;
let folderView = null;
let pendingFolderTreeGen = null;

function setFolderTreeLoading(rootGen) {
  pendingFolderTreeGen = rootGen;
  const loading = rootGen !== null;
  $('#folderTreeProgress').hidden = !loading;
  $('#folderDocProgress').hidden = !loading;
  if (loading) $('#tree').setAttribute('aria-busy', 'true');
  else $('#tree').removeAttribute('aria-busy');
}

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
      syncSidebarVisibility();
      if (workspaceTree?.rootGen !== res.rootGen) {
        setFolderTreeLoading(res.rootGen);
        DocTree.setLoading(res.rootName);
      }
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
    if (cmd === 'open_in_root' && opts.background) args = { ...args, background:true };
    const invokeTask = invoke(cmd, { ...args, replaceDocId: Tabs.slot(!!opts.newTab) });
    // 문서 I/O·렌더링과 CodeMirror 번들 로드를 병렬로 기다려 기동 지연 없이 즉시 편집기를 마운트한다.
    const result = opts.background ? await invokeTask : (await Promise.all([invokeTask, Editor.load()]))[0];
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
    opts.onError?.(err);
    if (!opts.quiet) setStatus('열기 실패: ' + errText(err));
    if (state.selftest && !state.p2Case) {
      invoke('debug_report', { report: { phase:'open-error', code:err?.code || null, message:errText(err), hasDoc:!!state.doc } });
    }
    return false;
  }
}

function showActiveDoc(d, opts = {}) {
  folderView = null;
  syncSidebarVisibility();
  P4.closeWorkspaceSearch();
  setLinksOpen(false);
  $('#timelineDialog').close();
  d.externalBadge = false;
  $('#docToc').open = false;
  state.writing = !!d.writing;
  $('#writing').hidden = !state.writing;
  state.missing = !!d.missing;
  Enhance.setTailFollow(!!d.tailFollow);
  Viewer.resetAnchor();
  const deferBody = !state.selftest && !opts.fragment && !opts.jumpLine &&
    typeof LivePreview !== 'undefined' && LivePreview.enabled() &&
    Editing.isEditing() && !$('#layout').classList.contains('split-edit');
  if (deferBody) {
    d._bodyDeferred = true;
    Editing.closeInline(false);
    renderBanners(0);
    renderStatusbar();
    if (typeof AgentTools !== 'undefined') AgentTools.refresh();
  } else {
    renderDoc(null, { resetDiff:true, reuseBody:opts.reuseBody });
  }
  if (opts.fragment && typeof Enhance !== 'undefined') {
      let sourceJumped = false;
      const navigate = highlight => {
        const target = Enhance.navigateToFragment(opts.fragment, {instant:true, highlight});
        const line = target && Viewer.startLine(target);
        if (!sourceJumped && line && LivePreview.enabled() && Editing.isEditing()) {
          Editor.revealLine(line);
          sourceJumped = true;
        }
      };
      navigate(true);
      const targetDocId = d.docId;
      lastRenderTask.then(() => {
        if (state.doc?.docId === targetDocId) {
          navigate(false);
        }
      });
    } else if (opts.jumpLine) {
      const blk = Viewer.blockAtOrAfter(opts.jumpLine);
      if (Editing.isEditing()) Editor.revealLine(opts.jumpLine);
      if (blk) {
        Viewer.scrollToBlock(blk, 0.15);
        blk.classList.add('heading-arrived');
        setTimeout(() => blk.classList.remove('heading-arrived'), 1200);
      } else {
        $('#content').scrollTop = 0;
      }
    } else if (opts.restoreAnchor) {
      if (!deferBody) Viewer.restoreAnchor(opts.restoreAnchor, null);
      if (LivePreview.enabled() && Editing.isEditing() && !d.editorState && !opts.restoreAnchor.atTop) {
        Editor.revealLine(opts.restoreAnchor.line);
      }
    } else if (!state.selftest && typeof P4 !== 'undefined' && P4.savedAnchorFor(d.rel)) {
      const anchor = P4.savedAnchorFor(d.rel);
      if (!deferBody) Viewer.restoreAnchor(anchor, null);
      if (LivePreview.enabled() && Editing.isEditing() && !d.editorState && !anchor.atTop) Editor.revealLine(anchor.line);
    } else if (!deferBody) {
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

function refreshDocMeta(preserveOpen = true) {
  const d = state.doc;
  const meta = $('#docMeta');
  if (!d || !meta) return;
  const propertyEdits = Editing.isInlineEditEnabled() && !d.textInfo?.readOnly && !state.missing ? {text:d.previewText ?? d.text,
    apply:(key, index, expected, next) => Editing.editProperty(d, key, index, expected, next)} : null;
  const metadata = Viewer.frontmatterNode(d.frontmatter, propertyEdits);
  const propertyFocus = meta.contains(document.activeElement) ? document.activeElement.dataset.propertySlot : null;
  const previous = meta.querySelector('details');
  if (metadata && previous && preserveOpen && !d.frontmatter?.error) metadata.open = previous.open;
  metadata?.addEventListener('toggle', () => {
    Enhance.refreshNavigation();
    Editing.refreshFind('preview');
  });
  meta.replaceChildren(...[metadata].filter(Boolean));
  meta.hidden = !metadata;
  if (propertyFocus) {
    [...meta.querySelectorAll('[data-property-slot]')].find(button => button.dataset.propertySlot === propertyFocus)
      ?.focus({preventScroll:true});
  }
}

function ensureDocBodyRendered() {
  const d = state.doc;
  if (!d || !d._bodyDeferred || d.html == null) return;
  d._bodyDeferred = false;
  renderDoc(null, { resetDiff: true });
}

function renderDoc(anchorInfo, opts = {}) {
  const d = state.doc;
  if (d) d._bodyDeferred = false;
  Editing.closeInline(false);
  const {node:body, hit} = Viewer.activateBody(d, opts.reuseBody);
  if (!hit) Editing.refresh();
  const toc = $('#docToc');
  refreshDocMeta(!!anchorInfo);
  printDisclosure = null;
  if (typeof Diagram !== 'undefined') Diagram.cleanup();
  let remote = 0;
  if (!hit) {
    // 이미지가 잘못된 주소로 먼저 요청되지 않도록 template에서 주소를 바꾼 뒤 삽입한다.
    const tpl = document.createElement('template');
    tpl.innerHTML = d.html;
    remote = rewriteImages(tpl.content, d);
    body.replaceChildren(tpl.content);
    // 문서 정보는 제목 위에 고정하고(§4.2), 본문 목차는 제목 아래에 둔다.
    const title = d.frontmatter?.entries?.find(([key, value]) => key.toLowerCase() === 'title' && typeof value === 'string')?.[1];
    if (title && !body.querySelector('h1')) {
      const heading = document.createElement('h1');
      heading.textContent = title;
      body.prepend(heading);
    }
  }
  renderBanners(remote);
  Viewer.rememberBody(d, body);
  if (body.firstElementChild?.tagName === 'H1') body.firstElementChild.after(toc);
  else body.before(toc);
  if (typeof Enhance !== 'undefined') {
    lastRenderTask = Enhance.apply(body, {
      reuseBody: hit,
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

// 빈 화면 상태별 제목·설명·버튼 (SPEC §8.2)
function emptyState() {
  const open = { label: '파일 열기', run: () => invoke('pick_open') };
  const folder = { label: '폴더 열기', run: () => invoke('pick_folder') };
  if (!folderView) {
    return { title: 'Markdown 문서 열기', message: '기술 문서를 읽고 편집하는 마크다운 앱이에요. 파일이나 폴더를 열거나 창으로 끌어다 놓으세요.', primary: open, secondary: folder };
  }
  if (workspaceTree?.rootGen !== folderView.rootGen) {
    return { title: '불러오는 중…', message: '', primary: open, secondary: folder };
  }
  if (!workspaceTree.nodes.length) {
    return {
      title: '이 폴더에 문서가 없어요',
      message: '새 Markdown 문서를 만들거나 다른 폴더를 여세요.',
      primary: { label: '새 문서', run: () => $('#btnNewDoc').click() },
      secondary: { label: '다른 폴더 열기', run: folder.run },
    };
  }
  return { title: '문서를 선택하세요', message: '왼쪽 목록에서 고르거나 파일, 문서 검색으로 찾으세요.', primary: open, secondary: folder };
}

function updateEmptyMessage() {
  const title = $('#emptyTitle');
  if (!title) return;
  const loading = pendingFolderTreeGen !== null;
  $('#folderWaiting').hidden = !loading;
  $('#emptyView').hidden = loading;
  if (loading) return;
  const view = emptyState();
  title.textContent = view.title;
  const message = $('#emptyMessage');
  message.textContent = view.message;
  message.hidden = !view.message;
  for (const [id, action] of [['#emptyPrimary', view.primary], ['#emptySecondary', view.secondary]]) {
    const button = $(id);
    button.textContent = action.label;
    button.onclick = action.run;
  }
}

function renderEmptyHint() {
  const list = $('#emptyHint');
  const items = [['O', '파일 열기'], ['⇧O', '폴더 열기'], ['K', '파일, 문서 검색']].map(([key, label]) => {
    const li = document.createElement('li');
    const kbd = document.createElement('kbd');
    kbd.textContent = shortcutLabel(key);
    li.append(kbd, ` ${label}`);
    return li;
  });
  list.replaceChildren(...items);
}

function showEmpty() {
  finishStartup();
  printDisclosure = null;
  P4.closeWorkspaceSearch();
  setLinksOpen(false);
  $('#timelineDialog').close();
  if (typeof Diagram !== 'undefined') Diagram.cleanup();
  if (typeof Enhance !== 'undefined') Enhance.clear();
  $('#outlineRail').hidden = true;
  $('#docCrumb').textContent = '';
  $('#docCrumb').removeAttribute('title');
  $('#docHeader').hidden = true;
  document.title = APP_NAME;
  $('#docBanners').replaceChildren();
  const meta = $('#docMeta');
  meta.replaceChildren();
  meta.hidden = true;
  const toc = $('#docToc');
  toc.hidden = true;
  toc.open = false;
  $('#docBanners').after(meta, toc);
  $('#docBody').classList.remove('doc-body-retained');
  $('#docBody').replaceChildren($('#emptyTemplate').content.cloneNode(true));
  renderEmptyHint();
  updateEmptyMessage();
  P4.renderRecentDocs();
  renderStatusbar();
  if (typeof AgentTools !== 'undefined') AgentTools.refresh();
  DocTree.setActive('');
}

function renderStatusbar() {
  const d = state.doc;
  const bar = $('#fileStats');
  const reading = $('#readingStats');
  reading.replaceChildren();
  const modified = $('#modifiedStatus');
  bar.replaceChildren();
  modified.hidden = !d?.modifiedAt;
  modified.textContent = P4.formatModifiedAt(d?.modifiedAt);
  if (modified.hidden) modified.removeAttribute('datetime');
  else modified.dateTime = new Date(d.modifiedAt * 1000).toISOString();
  if (!d) return;
  const add = (text, cls, group = bar) => { if (!text) return; const s = document.createElement('span'); s.textContent = text; if (cls) s.className = cls; group.appendChild(s); };
  const ti = d.textInfo;
  const enc = ti.encoding === 'CP949' ? 'CP949 (추정)' : ti.encoding === 'unknown' ? '인코딩 알 수 없음' : ti.encoding;
  add(`${enc}${ti.bom ? ' BOM' : ''}`, ti.encoding === 'UTF-8' ? '' : 'warn');
  add(ti.eol === 'mixed' ? '개행 혼합' : ti.eol === 'none' ? '개행 없음' : ti.eol, ti.eol === 'mixed' ? 'warn' : '');
  if (ti.readOnly) add('읽기 전용', 'warn');
  if (typeof P4 !== 'undefined') {
    const words = P4.countWords(d);
    add(`${words.toLocaleString()}단어`, null, reading);
    add(P4.formatReadTime(words), null, reading);
  }
  if (state.missing) add('파일 없음', 'warn');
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
      if (LivePreview.enabled()) Editor.refreshLive();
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
  // 계측: 리스너 진입 시각과 이벤트 크기 (SPEC §10 P04 ③, 디버그 자체 보고서에서만 사용)
  const listenAt = Date.now() / 1000;
  if (!state.doc || ch.docId !== state.doc.docId) {
    Tabs.backgroundChange(ch, conflict);
    return;
  }
  if (StructuredEdit.busy()) {
    void StructuredEdit.flush().then(() => onExternalChange(ch, conflict));
    return;
  }
  const doc = state.doc;
  if (ch.html == null && !Editing.dirty(doc) && !doc.conflict && !doc.confirmOverwrite && !doc.saving) {
    doc.anchor = Viewer.captureAnchor();
    Tabs.backgroundChange(ch, false);
    void Editing.exclusive(async () => {
      if (doc !== state.doc || !doc.pendingExternal) return;
      const hash = doc.diskHash;
      await Tabs.prepare(doc);
      if (doc !== state.doc) return;
      state.missing = !!doc.missing;
      if (hash !== doc.diskHash) Editing.reloadFromDisk(doc);
      Editing.syncAvailability();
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
  const editorStartAt = Date.now() / 1000;
  if (!Editing.external(ch)) {
    if (wasMissing) Editing.syncAvailability();
    return;
  }
  const receivedAt = Date.now() / 1000;
  const anchor = Viewer.captureAnchor();
  Object.assign(state.doc, { html: ch.html, frontmatter: ch.frontmatter, diskHash: ch.diskHash, textInfo: ch.textInfo, previewText: ch.text, modifiedAt: ch.modifiedAt ?? state.doc.modifiedAt });
  state.missing = false;
  Editing.syncAvailability();
  const el = renderDoc({ anchor, lineMap: ch.lineMap }, { changedRanges: ch.changedRanges || ch.lineMap?.changedRanges || null, isExternal: true });
  if (typeof P5 !== 'undefined') P5.onDocChanged();
  const renderedAt = Date.now() / 1000;
  setStatus(`외부 변경 반영 ${new Date().toLocaleTimeString()}`);
  if (state.selftest && !state.p2Case) SelfTest.onChange(anchor, el, {
    emittedAt: ch.emittedAt ?? null, receivedAt, renderedAt,
    rust: ch.timing ?? null, listenAt, editorStartAt,
    payloadChars: (ch.html?.length || 0) + (ch.text?.length || 0),
  });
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

/* ---------- 시작 ---------- */
(async function init() {
  initSettings();
  $('#btnSidebar').onclick = toggleSidebar;
  $('#sideBackdrop').onclick = toggleSidebar;
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && $('#layout').classList.contains('side-overlay') &&
        !modalOpen() && $('#workspaceMenu').hidden) toggleSidebar();
  });
  $('#btnMenu').onclick = () => toggleAppMenu();
  window.addEventListener('beforeprint', () => {
    const details = $('#docMeta details:not([open])');
    if (details) { printDisclosure = details; details.open = true; }
  });
  window.addEventListener('afterprint', () => {
    if (printDisclosure?.isConnected) printDisclosure.open = false;
    printDisclosure = null;
  });
  $('#btnMenu').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    if ($('#appMenu').hidden) toggleAppMenu(e.key === 'ArrowUp');
  });
  $('#linksPane').onkeydown = (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    setLinksOpen(false, true);
  };
  document.addEventListener('pointerdown', (event) => {
    if (!$('#linksPane').hidden && !event.target.closest('#linksPane')) setLinksOpen(false);
  });
  const toolbarObserver = new ResizeObserver(syncToolbarLayout);
  toolbarObserver.observe($('#sidebar'));
  toolbarObserver.observe($('#layout'));
  toolbarObserver.observe($('.toolbar-nav'));
  toolbarObserver.observe($('#modeTools'));
  const docHeader = $('#docHeader');
  new ResizeObserver(() => $('#layout').style.setProperty('--doc-header-height', `${docHeader.offsetHeight}px`)).observe(docHeader);
  $('#copyDocument').onclick = () => {
    if (state.doc) void Enhance.copyText(Editing.value(state.doc), 'Markdown 원문 전체를 복사했습니다');
  };
  let savedTheme = 'system';
  try { savedTheme = localStorage.getItem('mdv.theme') || 'system'; } catch {}
  applyTheme(THEMES.includes(savedTheme) ? savedTheme : 'system', false);
  let savedWidth = 'normal';
  try { savedWidth = localStorage.getItem('mdv.docWidth') || 'normal'; } catch {}
  applyDocWidth(DOC_WIDTHS.includes(savedWidth) ? savedWidth : 'normal', false);
  let savedFont = 'system';
  try { savedFont = localStorage.getItem('mdv.docFont') || 'system'; } catch {}
  applyDocFont(savedFont, false);
  let savedFontSize = 'normal';
  try { savedFontSize = localStorage.getItem('mdv.docFontSize') || 'normal'; } catch {}
  applyDocFontSize(DOC_FONT_SIZES.includes(savedFontSize) ? savedFontSize : 'normal', false);
  let savedLineHeight = 'normal';
  try { savedLineHeight = localStorage.getItem('mdv.docLineHeight') || 'normal'; } catch {}
  applyDocLineHeight(DOC_LINE_HEIGHTS.includes(savedLineHeight) ? savedLineHeight : 'normal', false);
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
    onToggleHidden: (show, persist = true) => {
      invoke('set_show_hidden', { show });
      if (persist && typeof P4 !== 'undefined') P4.saveSession({ showHidden: show });
    },
  });

  // 리스너를 병렬로 등록한 뒤 app_ready를 부른다: 준비 전 요청은 응답으로, 이후 요청은 이벤트로 정확히 한 번 (SPEC §8.1)
  const queued = [];
  let batchTimer;
  await Promise.all([
    listen('open://request', ev => {
      queued.push(ev.payload);
      clearTimeout(batchTimer);
      batchTimer = setTimeout(() => void openBatch(queued.splice(0)), 20);
    }),
    listen('menu://action', async ({ payload }) => {
      const action = nativeMenuActions.get(payload);
      if (!action || modalOpen()) return;
      try { await action(); }
      catch (err) { setStatus(errText(err)); }
    }),
    listen('workspace://tree', (ev) => {
      const tree = ev.payload;
      if (tree.rootGen < Math.max(workspaceTree?.rootGen ?? 0, folderView?.rootGen ?? 0, pendingFolderTreeGen ?? 0)) return;
      workspaceTree = tree;
      DocTree.setData(tree);
      syncSidebarVisibility();
      if (pendingFolderTreeGen !== null) setFolderTreeLoading(null);
      P4.onTreeRoot(tree.rootName, tree.rootGen);
      updateEmptyMessage();
    }),
    listen('workspace://status', (ev) => setStatus(ev.payload)),
    listen('workspace://new-documents', ({payload}) => {
      if (payload.rootGen === Tabs.getRoot()) void Editing.exclusive(() => Tabs.openCreated(payload.paths));
    }),
    listen('doc://conflict', (ev) => onExternalChange(ev.payload, true)),
    listen('doc://external-change', (ev) => onExternalChange(ev.payload)),
    listen('doc://status', (ev) => { if (state.doc && ev.payload.docId === state.doc.docId) setStatus(ev.payload.message); }),
    listen('doc://missing', (ev) => {
      Tabs.flag(ev.payload.docId, 'missing', true);
      if (!state.doc || ev.payload.docId !== state.doc.docId) return;
      state.missing = true;
      const anchor = Editing.syncAvailability() ?? Viewer.captureAnchor();
      renderDoc({ anchor, lineMap: null });
      if (state.selftest && !state.p2Case) SelfTest.onMissing();
    }),
    listen('doc://writing', (ev) => {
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
    }),
  ]);

  const info = await invoke('app_ready');
  state.localBase = info.localBase;
  state.platform = info.platform;
  refreshDocFontSettings();
  initWindowControls();
  state.selftest = info.selftest;
  state.p2Case = info.p2Case;
  state.p11Case = info.p11Case;
  // 자체 시험 스크립트는 디버그 자체 시험 실행 시에만 동적 로드해 일반 실행 파싱 비용을 제거한다.
  if (state.selftest && typeof SelfTest === 'undefined') {
    await Vendor.loadScript('app-selftest.js');
  }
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
  if (!state.selftest) AppUpdates.init();
})().catch((error) => {
  $('#startupLoading').hidden = false;
  $('#startupProgress').hidden = true;
  $('#docBody').removeAttribute('aria-busy');
  setStartupStatus('Glide를 시작하지 못했습니다. 앱을 닫고 다시 열어 주세요.');
  console.error(error);
});
