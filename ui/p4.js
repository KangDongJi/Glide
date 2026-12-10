// P4 편의 기능: 파일·문서 통합 검색과 역색인 스트리밍·취소,
// 문서 이동 히스토리(뒤로/앞으로), 복수 파일 열기 대기 목록, 세션 복원, 상태 바 보강 (SPEC §3.4, §7, §8).
'use strict';

const P4 = (() => {
  let sessionView = { recent: [], anchors: {} };
  let recentRefreshSeq = 0;
  let historyStack = [];
  let historyIdx = -1;
  let openQueue = [];
  let openingQueuedRequest = false;
  let searchReqSeq = 0;
  let activeSearchReq = 0;
  let searchHits = [];
  let searchDoneState = null;
  let resultPaths = new Set();
  let wsTimer = null;
  let anchorSaveTimer = null;
  let lastRootName = '';
  let lastRootGen = null;
  let hooks = {
    openRequest: () => {},
    openInRoot: () => {},
    applySidebarHidden: () => {},
  };

  /* ---------- 1. 상태 바 통계·시각 포맷 (SPEC §8.2) ---------- */
  const WORD_RE = /[\p{L}\p{N}_'-]+/gu;
  const wordCounts = new WeakMap();
  function countWords(doc) {
    const text = doc.previewText ?? doc.text;
    if (!text) return 0;
    const cached = wordCounts.get(doc);
    if (cached?.text === text) return cached.count;
    let start = 0;
    if (text.startsWith('---')) {
      const end = text.indexOf('---', 3);
      if (end !== -1) start = text[end + 3] === '\n' ? end + 4 : end + 3;
    }
    WORD_RE.lastIndex = start;
    let count = 0;
    while (WORD_RE.exec(text) !== null) count++;
    wordCounts.set(doc, {text, count});
    return count;
  }

  function formatReadTime(words) {
    if (words <= 0) return '1분 미만';
    const mins = Math.max(1, Math.ceil(words / 220));
    return `약 ${mins}분`;
  }

  function formatModifiedAt(unixSecs) {
    if (!unixSecs) return '';
    const d = new Date(unixSecs * 1000);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
      return `수정 ${hm}`;
    }
    return `수정 ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  }

  /* ---------- 2. 세션 저장·복원 (SPEC §8.1, §8.2) ---------- */
  function saveSession(patch, reportError = false) {
    if (!patch) return;
    if (patch.anchorKey && patch.anchor) {
      sessionView.anchors[patch.anchorKey] = patch.anchor;
    }
    const writing = invoke('session_save', { patch });
    return reportError ? writing : writing.catch(() => {});
  }

  function scheduleAnchorSave() {
    clearTimeout(anchorSaveTimer);
    const doc = state.doc;
    anchorSaveTimer = setTimeout(() => {
      if (!doc?.rel || state.doc !== doc) return;
      const a = Editing.viewAnchor();
      if (!a) return;
      const anchor = { line: a.line, ratio: Math.round(a.ratio * 1000) / 1000 };
      if (historyIdx >= 0 && historyStack[historyIdx]?.rel === state.doc.rel) {
        historyStack[historyIdx].anchor = anchor;
      }
      Tabs.saveSession(false, { anchorKey: state.doc.rel, anchor });
    }, 350);
  }

  function savedAnchorFor(rel) {
    return (rel && sessionView.anchors && sessionView.anchors[rel]) || null;
  }

  async function initSession(hasExplicitPending) {
    try {
      const view = await invoke('session_load');
      if (view) {
        sessionView = {
          ...view,
          recent: Array.isArray(view.recent) ? view.recent : [],
          anchors: view.anchors && typeof view.anchors === 'object' ? view.anchors : {},
        };
        Tabs.setAutoOpen(view.autoOpenTabs);
        if (typeof applyExternalEditor === 'function') applyExternalEditor(view.editor);
        if (view.theme && typeof applyTheme === 'function') applyTheme(view.theme, false);
        if (view.docWidth && typeof applyDocWidth === 'function') applyDocWidth(view.docWidth, false);
        if (view.docFont && typeof applyDocFont === 'function') applyDocFont(view.docFont, false);
        if (view.docFontSize && typeof applyDocFontSize === 'function') applyDocFontSize(view.docFontSize, false);
        if (view.docLineHeight && typeof applyDocLineHeight === 'function') applyDocLineHeight(view.docLineHeight, false);
        if (typeof view.autoFoldCode === 'boolean') Enhance.setAutoFoldCode(view.autoFoldCode, false);
        if (typeof view.editSplit === 'boolean') Editing.setSplitRequested(view.editSplit, false);
        if (typeof view.syncScroll === 'boolean') Editing.setSync(view.syncScroll, false);
        if (typeof view.inlineEdit === 'boolean') Editing.setInlineEditEnabled(view.inlineEdit, false);
        if (view.sideWidth) $('#layout')?.style.setProperty('--side-w', view.sideWidth);
        if (typeof view.sidebarHidden === 'boolean') hooks.applySidebarHidden(view.sidebarHidden, false);
        if (view.rightHidden && !localStorage.getItem('mdv.minimap')) Enhance.setMinimapEnabled(false);
        Enhance.setRightWidth(view.rightWidth);
        if (typeof view.showHidden === 'boolean') DocTree.setShowHidden(view.showHidden, true, false);

        // SPEC §8.1 우선순위: 명시적 열기 요청(CLI·Finder·드롭) > 세션 복원
        if (!hasExplicitPending && (view.hasLastDoc || view.hasLastRoot)) {
          try {
            const req = await invoke('session_open_recent', { id: 'last' });
            if (req) await hooks.openRequest(req);
          } catch {}
        }
      }
    } catch {}
    renderRecentDocs();
    return sessionView;
  }

  async function refreshSessionRecent() {
    const seq = ++recentRefreshSeq;
    try {
      const view = await invoke('session_load');
      if (seq === recentRefreshSeq && view && Array.isArray(view.recent)) {
        sessionView.recent = view.recent;
        sessionView.activeFolderId = view.activeFolderId;
        renderRecentDocs();
      }
    } catch {}
  }

  function renderRecentDocs() {
    const section = $('#emptyRecents');
    if (!section) return;
    const list = $('#emptyRecentList');
    const focusedId = list.contains(document.activeElement) ? document.activeElement.dataset.recentId : null;
    const recent = sessionView.recent.filter((item) => !item.folder).slice(0, 5);
    list.replaceChildren();
    section.hidden = recent.length === 0;
    for (const item of recent) {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'recent-doc';
      button.dataset.recentId = item.id;
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', '#i-file');
      icon.appendChild(use);
      const name = document.createElement('span');
      name.className = 'recent-doc-name';
      name.textContent = item.name;
      button.append(icon, name);
      if (item.parentName) {
        const parent = document.createElement('span');
        parent.className = 'recent-doc-parent';
        parent.textContent = item.parentName;
        button.appendChild(parent);
      }
      button.title = item.parentName ? `${item.parentName} / ${item.name}` : item.name;
      button.onclick = () => openRecent(item.id);
      li.appendChild(button);
      list.appendChild(li);
      if (focusedId === item.id) button.focus();
    }
    if (focusedId && !recent.some((item) => item.id === focusedId)) $('#emptyPrimary').focus();
  }

  async function openRecent(id) {
    try {
      const req = await invoke('session_open_recent', { id });
      if (req) await hooks.openRequest(req);
    } catch (e) {
      setStatus(`열기 실패: ${errText(e)}`);
      refreshSessionRecent();
    }
  }

  async function removeRecentFolder(id) {
    await invoke('session_remove_recent_folder', { id });
    sessionView.recent = sessionView.recent.filter((entry) => !entry.folder || entry.id !== id);
    refreshSessionRecent();
  }

  /* ---------- 3. 문서 이동 히스토리 (SPEC §7, §8.2) ---------- */
  function updateHistoryButtons() {
    const backBtn = $('#btnBack');
    const fwdBtn = $('#btnForward');
    if (backBtn) backBtn.disabled = historyIdx <= 0;
    if (fwdBtn) fwdBtn.disabled = historyIdx < 0 || historyIdx >= historyStack.length - 1;
  }

  function onTreeRoot(rootName, rootGen) {
    if (lastRootGen !== null && lastRootGen !== rootGen) {
      historyStack = [];
      historyIdx = -1;
      updateHistoryButtons();
    }
    lastRootGen = rootGen;
    lastRootName = rootName || '';
    if ($('#workspaceSearchDialog').open) updateSearch();
  }

  function recordDocVisit(doc, opts = {}) {
    if (!doc?.rel) return;
    refreshSessionRecent();
    if (opts.fromHistory) {
      updateHistoryButtons();
      return;
    }
    const cur = historyStack[historyIdx];
    if (cur && cur.rel === doc.rel) {
      updateHistoryButtons();
      return;
    }
    if (historyIdx < historyStack.length - 1) {
      historyStack = historyStack.slice(0, historyIdx + 1);
    }
    historyStack.push({ rel: doc.rel, name: doc.name, anchor: null });
    if (historyStack.length > 50) {
      historyStack.shift();
    }
    historyIdx = historyStack.length - 1;
    updateHistoryButtons();
  }

  function saveCurrentHistoryAnchor() {
    if (historyIdx >= 0 && state.doc && historyStack[historyIdx]?.rel === state.doc.rel) {
      const a = Viewer.captureAnchor();
      if (a) historyStack[historyIdx].anchor = { line: a.line, ratio: a.ratio };
    }
  }

  async function goBack() {
    if (historyIdx <= 0) return false;
    saveCurrentHistoryAnchor();
    const targetIdx = historyIdx - 1;
    const entry = historyStack[targetIdx];
    const ok = await hooks.openInRoot(entry.rel, { fromHistory: true, restoreAnchor: entry.anchor });
    if (ok !== false) {
      historyIdx = targetIdx;
      updateHistoryButtons();
    }
    return ok !== false;
  }

  async function goForward() {
    if (historyIdx < 0 || historyIdx >= historyStack.length - 1) return false;
    saveCurrentHistoryAnchor();
    const targetIdx = historyIdx + 1;
    const entry = historyStack[targetIdx];
    const ok = await hooks.openInRoot(entry.rel, { fromHistory: true, restoreAnchor: entry.anchor });
    if (ok !== false) {
      historyIdx = targetIdx;
      updateHistoryButtons();
    }
    return ok !== false;
  }

  /* ---------- 4. 복수 파일 열기 대기 목록 (SPEC §8.1) ---------- */
  function enqueuePending(reqs) {
    if (!Array.isArray(reqs) || !reqs.length) return;
    for (const r of reqs) {
      if (r && typeof r.requestId === 'number') openQueue.push(r);
    }
    renderOpenQueue();
  }

  function renderOpenQueue() {
    const box = $('#openQueueBox');
    const list = $('#openQueueList');
    if (!box || !list) return;
    box.hidden = openQueue.length === 0;
    list.replaceChildren();
    for (const req of openQueue) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'queue-item';
      btn.textContent = req.name;
      btn.title = req.folder ? `폴더 열기: ${req.name}` : `대기 문서 열기: ${req.name}`;
      btn.onclick = async () => {
        if (openingQueuedRequest) return;
        openingQueuedRequest = true;
        try {
          // Rust까지 전달한 요청은 열기 실패 때도 ID가 소비된다.
          if (await hooks.openRequest(req)) {
            openQueue = openQueue.filter((item) => item.requestId !== req.requestId);
            renderOpenQueue();
          }
        } finally {
          openingQueuedRequest = false;
        }
      };
      list.appendChild(btn);
    }
  }

  function clearOpenQueue() {
    openQueue = [];
    renderOpenQueue();
  }

  /* ---------- 5. 파일·문서 검색 (SPEC §3.4) ---------- */
  function filenameResults(query) {
    const normalized = query.toLowerCase();
    return DocTree.allFiles().filter((file) => file.name.toLowerCase().includes(normalized));
  }

  function activeResult(input) {
    return document.getElementById(input.getAttribute('aria-activedescendant'));
  }

  function selectResult(input, row) {
    activeResult(input)?.setAttribute('aria-selected', 'false');
    if (row) {
      row.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', row.id);
      row.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function moveResult(e, input) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const rows = [...document.getElementById(input.getAttribute('aria-controls')).querySelectorAll('[role="option"]')];
    if (!rows.length) return;
    const index = rows.indexOf(activeResult(input));
    const next = e.key === 'ArrowDown' ? (index + 1) % rows.length :
      (index <= 0 ? rows.length - 1 : index - 1);
    selectResult(input, rows[next]);
  }

  function makeResult(title, rel, action, filenameQuery = '') {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'qo-row';
    row.tabIndex = -1;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', 'false');
    row.title = rel || title;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const icon = document.createElementNS(svg.namespaceURI, 'use');
    svg.setAttribute('aria-hidden', 'true');
    icon.setAttribute('href', '#i-file');
    svg.append(icon);
    const copy = document.createElement('span');
    copy.className = 'qo-copy';
    const main = document.createElement('span');
    main.className = 'qo-title';
    const match = filenameQuery ? title.toLowerCase().indexOf(filenameQuery.toLowerCase()) : -1;
    if (match < 0) main.textContent = title;
    else {
      const mark = document.createElement('mark');
      const end = match + filenameQuery.length;
      mark.textContent = title.slice(match, end);
      main.append(title.slice(0, match), mark, title.slice(end));
    }
    copy.append(main);
    const folder = rel.slice(0, Math.max(0, rel.lastIndexOf('/')));
    if (folder) {
      const path = document.createElement('small');
      path.className = 'qo-sub';
      path.textContent = folder;
      copy.append(path);
    }
    row.append(svg, copy);
    row.onclick = () => {
      closeWorkspaceSearch(true);
      action();
    };
    return row;
  }

  function appendResult(row) {
    const list = $('#wsSearchList');
    const input = $('#wsSearchInput');
    row.id = `search-option-${list.childElementCount}`;
    list.append(row);
    input.setAttribute('aria-expanded', String($('#workspaceSearchDialog').open));
  }

  function renderRecents() {
    const input = $('#wsSearchInput');
    const previous = activeResult(input)?.dataset.recentId;
    selectResult(input, null);
    const list = $('#wsSearchList');
    list.replaceChildren();
    input.setAttribute('aria-expanded', 'false');
    const title = document.createElement('div');
    title.className = 'search-list-title';
    title.setAttribute('role', 'presentation');
    title.textContent = '최근 문서';
    list.append(title);
    const recent = sessionView.recent.filter((item) => !item.folder).slice(0, 8);
    if (!recent.length) {
      const empty = document.createElement('div');
      empty.className = 'modal-empty muted';
      empty.textContent = '최근 열어본 문서가 없습니다';
      list.append(empty);
    }
    for (const item of recent) {
      const row = makeResult(item.name, '', () => openRecent(item.id));
      row.dataset.recentId = item.id;
      appendResult(row);
      if (item.id === previous) selectResult(input, row);
    }
  }

  function openSearch() {
    const dlg = $('#workspaceSearchDialog');
    const input = $('#wsSearchInput');
    Editing.closeFind(false);
    if (!dlg.open) dlg.show();
    $('#btnWorkspaceSearch').setAttribute('aria-expanded', 'true');
    updateSearch();
    input.focus();
    input.select();
    refreshSessionRecent().then(() => {
      if (dlg.open && !input.value.trim()) renderRecents();
    });
  }

  function closeWorkspaceSearch(restoreFocus = false) {
    const dlg = $('#workspaceSearchDialog');
    if (!dlg.open) return;
    dlg.close();
    $('#btnWorkspaceSearch').setAttribute('aria-expanded', 'false');
    if (activeSearchReq && !searchDoneState) stopSearchRequest();
    clearTimeout(wsTimer);
    selectResult($('#wsSearchInput'), null);
    $('#wsSearchInput').setAttribute('aria-expanded', 'false');
    if (restoreFocus) $('#btnWorkspaceSearch').focus();
  }

  function stopSearchRequest() {
    clearTimeout(wsTimer);
    const prevReq = activeSearchReq;
    activeSearchReq = 0;
    if (prevReq > 0 && !searchDoneState) invoke('cancel_search', { reqId: prevReq }).catch(() => {});
  }

  function updateSearch() {
    const input = $('#wsSearchInput');
    const query = input.value.trim();
    stopSearchRequest();
    $('#wsSearchRoot').textContent = lastRootName || '작업 폴더 없음';
    $('#wsSearchRoot').title = lastRootName;
    $('#wsSearchClear').hidden = !input.value;
    $('#wsSearchProgress').hidden = !query;
    if (query) {
      renderFilenameResults(query);
      wsTimer = setTimeout(() => startWorkspaceSearch(query), 160);
    } else {
      renderRecents();
    }
  }

  /* ---------- 6. 본문 검색 스트리밍·취소 (SPEC §3.4) ---------- */
  function startWorkspaceSearch(query) {
    stopSearchRequest();
    const q = String(query || '').trim();
    const reqId = ++searchReqSeq;
    activeSearchReq = reqId;
    searchHits = [];
    searchDoneState = null;
    $('#wsSearchProgress').hidden = !q;
    renderFilenameResults(q);
    if (!q) {
      searchDoneState = { reqId, total: 0, truncated: false, cancelled: false };
      return reqId;
    }
    invoke('search_workspace', { reqId, query: q }).catch((e) => {
      if (activeSearchReq !== reqId) return;
      $('#wsSearchCancel').hidden = true;
      $('#wsSearchStatus').textContent = `검색 실패: ${errText(e)}`;
    });
    return reqId;
  }

  function cancelWorkspaceSearch() {
    stopSearchRequest();
    const st = $('#wsSearchStatus');
    if (st) st.textContent = '검색을 취소했습니다';
    const cancelBtn = $('#wsSearchCancel');
    if (cancelBtn) cancelBtn.hidden = true;
  }

  function onSearchResult(batch) {
    // 교체되거나 취소된 이전 reqId 결과는 0건으로 완전히 폐기한다 (SPEC §10 P4)
    if (!batch || batch.reqId !== activeSearchReq) return;
    const hits = Array.isArray(batch.hits) ? batch.hits : [];
    for (const h of hits) searchHits.push(h);
    appendSearchHits(hits);
    const st = $('#wsSearchStatus');
    if (st) st.textContent = `검색 중… ${resultPaths.size}개`;
  }

  function onSearchDone(done) {
    if (!done || done.reqId !== activeSearchReq) return;
    searchDoneState = done;
    $('#wsSearchCancel').hidden = true;
    const count = resultPaths.size;
    $('#wsSearchStatus').textContent = done.cancelled ? `취소됨 (${count}개)` :
      done.indexLimited ? `${count}개 (색인 한도로 일부 문서만 검색)` :
      done.truncated ? `${count}개 (일부만 표시)` :
        count ? `${count}개` : '일치하는 결과가 없습니다';
  }

  function renderFilenameResults(query) {
    const input = $('#wsSearchInput');
    const oldRow = activeResult(input);
    const selectedPath = oldRow?.dataset.rel;
    selectResult(input, null);
    input.setAttribute('aria-expanded', 'false');
    $('#wsSearchList').replaceChildren();
    const files = query ? filenameResults(query) : [];
    resultPaths = new Set(files.map((file) => file.rel));
    for (const file of files) {
      const row = makeResult(file.name, file.rel, () => hooks.openInRoot(file.rel), query);
      row.dataset.rel = file.rel;
      appendResult(row);
      if (file.rel === selectedPath) selectResult(input, row);
    }
    $('#wsSearchStatus').textContent = files.length ? `검색 중… ${files.length}개` : '검색 중…';
    $('#wsSearchCancel').hidden = false;
  }

  function appendSearchHits(hits) {
    for (const hit of hits) {
      if (resultPaths.has(hit.rel)) continue;
      resultPaths.add(hit.rel);
      const row = makeResult(hit.rel.split('/').at(-1), hit.rel,
        () => hooks.openInRoot(hit.rel, { jumpLine: hit.line }));
      row.dataset.rel = hit.rel;
      const excerpt = document.createElement('span');
      excerpt.className = 'ws-hit-prev';
      const chars = Array.from(hit.preview || '');
      const start = Math.max(0, hit.col);
      const end = start + hit.matchLen;
      const mark = document.createElement('mark');
      mark.textContent = chars.slice(start, end).join('');
      excerpt.append(chars.slice(0, start).join(''), mark, chars.slice(end).join(''));
      row.querySelector('.qo-copy').append(excerpt);
      appendResult(row);
    }
  }

  /* ---------- 7. 초기화 ---------- */
  async function init(h) {
    hooks = { ...hooks, ...h };

    $('#btnBack')?.addEventListener('click', () => goBack());
    $('#btnForward')?.addEventListener('click', () => goForward());
    const dialog = $('#workspaceSearchDialog');
    const trigger = $('#btnWorkspaceSearch');
    trigger.addEventListener('click', () => dialog.open ? closeWorkspaceSearch() : openSearch());
    $('#btnClearQueue')?.addEventListener('click', clearOpenQueue);

    const wsInput = $('#wsSearchInput');
    $('#wsSearchForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (wsInput.value.trim() && !activeSearchReq) startWorkspaceSearch(wsInput.value);
    });
    wsInput.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      const selected = activeResult(wsInput) || $('#wsSearchList [role="option"]');
      if (e.key === 'Enter' && selected) {
        e.preventDefault();
        selected?.click();
      } else moveResult(e, wsInput);
    });
    wsInput.addEventListener('input', (event) => { if (!event.isComposing) updateSearch(); });
    $('#wsSearchClear').addEventListener('click', () => {
      wsInput.value = '';
      updateSearch();
      wsInput.focus();
    });
    $('#wsSearchCancel')?.addEventListener('click', cancelWorkspaceSearch);
    $('#wsSearchClose')?.addEventListener('click', () => closeWorkspaceSearch(true));
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); closeWorkspaceSearch(true); }
    });
    document.addEventListener('pointerdown', (event) => {
      if (dialog.open && !dialog.contains(event.target) && !trigger.contains(event.target)) closeWorkspaceSearch();
    });

    // 스크롤 시 문서별 앵커 저장
    $('#content')?.addEventListener('scroll', scheduleAnchorSave, { passive: true });
    $('#editor')?.addEventListener('scroll', () => {
      if ($('#layout').matches('.live.editing:not(.split-edit)')) scheduleAnchorSave();
    }, {capture:true, passive:true});

    await listen('search://result', (ev) => onSearchResult(ev.payload));
    await listen('search://done', (ev) => onSearchDone(ev.payload));
    updateHistoryButtons();
  }

  return {
    init,
    initSession,
    renderRecentDocs,
    refreshSessionRecent,
    openRecent,
    removeRecentFolder,
    saveSession,
    savedAnchorFor,
    recordDocVisit,
    onTreeRoot,
    goBack,
    goForward,
    canGoBack: () => historyIdx > 0,
    canGoForward: () => historyIdx >= 0 && historyIdx < historyStack.length - 1,
    enqueuePending,
    getOpenQueue: () => openQueue.slice(),
    openQuickOpen: openSearch,
    openWorkspaceSearch: openSearch,
    closeWorkspaceSearch,
    startWorkspaceSearch,
    cancelWorkspaceSearch,
    getSearchState: () => ({ activeSearchReq, hits: searchHits.slice(), done: searchDoneState }),
    getHistoryState: () => ({ stack: historyStack.map((x) => x.rel), idx: historyIdx }),
    getSessionView: () => sessionView,
    countWords,
    formatReadTime,
    formatModifiedAt,
  };
})();
