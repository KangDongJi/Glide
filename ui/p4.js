// P4 편의 기능: 빠른 열기(Cmd/Ctrl+K), 전체 검색(Cmd/Ctrl+Shift+F + 역색인 스트리밍/취소),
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
  let quickItems = [];
  let searchScope = 'file';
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
  function countWords(text) {
    if (!text) return 0;
    const stripped = text.replace(/^---[\s\S]*?---\n?/, '');
    const tokens = stripped.match(/[\p{L}\p{N}_'-]+/gu);
    return tokens ? tokens.length : 0;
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
  function saveSession(patch) {
    if (!patch) return;
    if (patch.anchorKey && patch.anchor) {
      sessionView.anchors[patch.anchorKey] = patch.anchor;
    }
    return invoke('session_save', { patch }).catch(() => {});
  }

  function scheduleAnchorSave() {
    clearTimeout(anchorSaveTimer);
    anchorSaveTimer = setTimeout(() => {
      if (!state.doc?.rel) return;
      const a = Viewer.captureAnchor();
      if (!a) return;
      const anchor = { line: a.line, ratio: Math.round(a.ratio * 1000) / 1000 };
      if (historyIdx >= 0 && historyStack[historyIdx]?.rel === state.doc.rel) {
        historyStack[historyIdx].anchor = anchor;
      }
      saveSession({ anchorKey: state.doc.rel, anchor });
      Tabs.saveSession();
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
        if (view.sideWidth) $('#layout')?.style.setProperty('--side-w', view.sideWidth);
        if (typeof view.sidebarHidden === 'boolean') hooks.applySidebarHidden(view.sidebarHidden, false);
        if (view.rightHidden && !localStorage.getItem('mdv.minimap')) Enhance.setMinimapEnabled(false);
        Enhance.setRightWidth(view.rightWidth);
        if (typeof view.showHidden === 'boolean') DocTree.setShowHidden(view.showHidden, true);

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
      button.textContent = item.name;
      button.title = item.name;
      button.onclick = () => openRecent(item.id);
      li.appendChild(button);
      list.appendChild(li);
      if (focusedId === item.id) button.focus();
    }
    if (focusedId && !recent.some((item) => item.id === focusedId)) $('#emptyOpen').focus();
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
    if (rootName) lastRootName = rootName;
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

  /* ---------- 5. 빠른 열기 (Cmd/Ctrl+K, SPEC §7, §10 P4) ---------- */
  function fuzzyScore(text, query) {
    if (!query) return 1;
    const t = String(text || '').toLowerCase();
    const q = query.toLowerCase();
    if (t === q) return 100;
    if (t.startsWith(q)) return 80;
    const idx = t.indexOf(q);
    if (idx >= 0) return 60 - Math.min(30, idx);
    // 순서 일치(간이 퍼지)
    let ti = 0;
    for (let qi = 0; qi < q.length; qi++) {
      const found = t.indexOf(q[qi], ti);
      if (found < 0) return 0;
      ti = found + 1;
    }
    return 20;
  }

  function buildQuickItems(query) {
    const q = (query || '').trim();
    const files = typeof DocTree !== 'undefined' && DocTree.allFiles ? DocTree.allFiles() : [];
    const items = [];
    const recent = sessionView.recent.filter((item) => !item.folder);
    if (!q || !files.length) {
      for (const item of recent.filter((r) => !q || fuzzyScore(r.name, q) > 0).slice(0, 8)) {
        items.push({ kind: 'recent', id: item.id, title: item.name, subtitle: '', score: 0 });
      }
    }

    for (const f of files) {
      const s = Math.max(fuzzyScore(f.name, q), fuzzyScore(f.title || '', q), fuzzyScore(f.rel, q));
      if (!q || s > 0) {
        items.push({
          kind: 'workspace',
          rel: f.rel,
          title: f.name,
          subtitle: f.rel,
          status: f.status || '',
          score: s + (state.doc?.rel === f.rel ? 5 : 0),
        });
      }
    }

    if (q) items.sort((a, b) => b.score - a.score || a.subtitle.localeCompare(b.subtitle));
    return items.slice(0, 60);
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

  function renderQuickOpenList(keepSelection = false, recentOnly = false) {
    const input = $('#wsSearchInput');
    const list = $('#wsSearchList');
    const previousRow = activeResult(input);
    const previous = keepSelection && previousRow ? quickItems[Number(previousRow.dataset.index)] : null;
    const query = input.value.trim();
    const items = buildQuickItems(query);
    quickItems = recentOnly ? items.filter((item) => item.kind === 'recent') : items;
    selectResult(input, null);
    list.replaceChildren();
    input.setAttribute('aria-expanded', String(quickItems.length > 0));
    if (!query) {
      const title = document.createElement('div');
      title.className = 'search-list-title';
      title.setAttribute('role', 'presentation');
      title.textContent = '최근 문서';
      list.appendChild(title);
    }
    if (!quickItems.length || (!query && quickItems[0].kind !== 'recent')) {
      const empty = document.createElement('div');
      empty.className = 'modal-empty muted';
      empty.textContent = query ? '일치하는 문서가 없습니다' : '최근 열어본 문서가 없습니다';
      list.appendChild(empty);
    }
    quickItems.forEach((it, idx) => {
      if (!query && it.kind === 'workspace' && quickItems[idx - 1]?.kind !== 'workspace') {
        const title = document.createElement('div');
        title.className = 'search-list-title';
        title.setAttribute('role', 'presentation');
        title.textContent = '작업 폴더 문서';
        list.appendChild(title);
      }
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'qo-row';
      row.id = `quick-option-${idx}`;
      row.dataset.index = String(idx);
      row.tabIndex = -1;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      const main = document.createElement('span');
      main.className = 'qo-title';
      main.textContent = it.title;
      const sub = document.createElement('span');
      sub.className = 'qo-sub';
      sub.textContent = it.subtitle.includes('/') ? it.subtitle.slice(0, it.subtitle.lastIndexOf('/')) : '';
      row.title = it.subtitle || it.title;
      row.append(main, sub);
      row.onclick = () => selectQuickItem(it);
      list.appendChild(row);
    });
    const index = previous ? quickItems.findIndex((item) => item.kind === previous.kind &&
      item.rel === previous.rel && item.id === previous.id) : 0;
    selectResult(input, list.querySelectorAll('[role="option"]')[Math.max(0, index)]);
  }

  async function selectQuickItem(it) {
    closeWorkspaceSearch();
    if (!it) return;
    if (it.kind === 'workspace') {
      await hooks.openInRoot(it.rel);
    } else if (it.kind === 'recent') {
      await openRecent(it.id);
    }
  }

  function openQuickOpen() {
    openSearch('file');
  }

  function openWorkspaceSearch() {
    openSearch('workspace');
  }

  function openSearch(scope = searchScope) {
    const dlg = $('#workspaceSearchDialog');
    const input = $('#wsSearchInput');
    Editing.closeFind(false);
    if (!dlg.open) dlg.show();
    $('#btnWorkspaceSearch').setAttribute('aria-expanded', 'true');
    const radio = $('#wsSearchScopes').querySelector(`input[value="${scope}"]`);
    radio.checked = true;
    searchScope = scope;
    updateSearch();
    input.focus();
    input.select();
    refreshSessionRecent().then(() => {
      if (dlg.open && (searchScope === 'file' || !input.value.trim())) renderQuickOpenList(true, searchScope === 'workspace');
    });
  }

  function closeWorkspaceSearch() {
    const dlg = $('#workspaceSearchDialog');
    if (!dlg.open) return;
    dlg.close();
    $('#btnWorkspaceSearch').setAttribute('aria-expanded', 'false');
    if (activeSearchReq && !searchDoneState) stopSearchRequest();
    clearTimeout(wsTimer);
    selectResult($('#wsSearchInput'), null);
    $('#wsSearchInput').setAttribute('aria-expanded', 'false');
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
    const workspace = searchScope === 'workspace';
    stopSearchRequest();
    input.placeholder = workspace ? '폴더 내 문서 내용' : '파일명 또는 제목';
    $('#wsSearchRoot').textContent = lastRootName;
    $('#wsSearchClear').hidden = !input.value;
    $('#wsSearchProgress').hidden = !workspace || !query;
    if (workspace && query) {
      renderSearchResults(query, true);
      wsTimer = setTimeout(() => startWorkspaceSearch(query), 160);
    } else renderQuickOpenList(false, workspace);
  }

  /* ---------- 6. 전체 검색 (Cmd/Ctrl+Shift+F, 스트리밍·취소, SPEC §3.4) ---------- */
  function startWorkspaceSearch(query) {
    stopSearchRequest();
    const q = String(query || '').trim();
    const reqId = ++searchReqSeq;
    activeSearchReq = reqId;
    searchHits = [];
    searchDoneState = null;
    $('#wsSearchProgress').hidden = !q;
    renderSearchResults(q, true);
    if (!q) {
      searchDoneState = { reqId, total: 0, truncated: false, cancelled: false };
      renderSearchResults(q, false);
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
    activeSearchReq = ++searchReqSeq; // 이전 reqId의 남은 이벤트 즉시 폐기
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
    if (st) st.textContent = `검색 중… ${searchHits.length}건`;
  }

  function onSearchDone(done) {
    if (!done || done.reqId !== activeSearchReq) return;
    searchDoneState = done;
    const cancelBtn = $('#wsSearchCancel');
    if (cancelBtn) cancelBtn.hidden = true;
    const st = $('#wsSearchStatus');
    if (st) {
      if (done.cancelled) st.textContent = `취소됨 (${done.total}건)`;
      else if (done.total === 0) st.textContent = '일치하는 결과가 없습니다';
      else st.textContent = done.truncated ? `${done.total}건 이상 (일부만 표시)` : `${done.total}건`;
    }
  }

  function renderSearchResults(q, searching) {
    const list = $('#wsSearchList');
    const st = $('#wsSearchStatus');
    const cancelBtn = $('#wsSearchCancel');
    selectResult($('#wsSearchInput'), null);
    $('#wsSearchInput').setAttribute('aria-expanded', 'false');
    if (list) list.replaceChildren();
    if (st) st.textContent = searching && q ? '검색 중…' : '검색어를 입력하세요';
    if (cancelBtn) cancelBtn.hidden = !(searching && q);
  }

  function appendSearchHits(hits) {
    const list = $('#wsSearchList');
    if (!list) return;
    const frag = document.createDocumentFragment();
    for (const h of hits) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ws-hit';
      btn.id = `search-option-${list.childElementCount + frag.childElementCount}`;
      btn.tabIndex = -1;
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', 'false');

      const head = document.createElement('div');
      head.className = 'ws-hit-head';
      const relSpan = document.createElement('span');
      relSpan.className = 'ws-hit-rel';
      relSpan.textContent = h.rel;
      const lnSpan = document.createElement('span');
      lnSpan.className = 'ws-hit-line';
      lnSpan.textContent = `L${h.line}`;
      head.append(relSpan, lnSpan);

      const prev = document.createElement('div');
      prev.className = 'ws-hit-prev';
      const chars = Array.from(h.preview || '');
      const c0 = Math.max(0, Math.min(chars.length, h.col || 0));
      const c1 = Math.max(c0, Math.min(chars.length, c0 + (h.matchLen || 0)));
      if (c0 > 0) prev.appendChild(document.createTextNode(chars.slice(0, c0).join('')));
      if (c1 > c0) {
        const mk = document.createElement('mark');
        mk.textContent = chars.slice(c0, c1).join('');
        prev.appendChild(mk);
      }
      if (c1 < chars.length) prev.appendChild(document.createTextNode(chars.slice(c1).join('')));

      btn.append(head, prev);
      btn.onclick = () => {
        closeWorkspaceSearch();
        hooks.openInRoot(h.rel, { jumpLine: h.line });
      };
      frag.appendChild(btn);
    }
    list.appendChild(frag);
    $('#wsSearchInput').setAttribute('aria-expanded', String($('#workspaceSearchDialog').open && list.childElementCount > 0));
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
      if (searchScope === 'workspace' && wsInput.value.trim()) startWorkspaceSearch(wsInput.value);
    });
    wsInput.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      const selected = activeResult(wsInput);
      if (e.key === 'Enter' && (selected || searchScope === 'file' || !wsInput.value.trim())) {
        e.preventDefault();
        selected?.click();
      } else moveResult(e, wsInput);
    });
    wsInput.addEventListener('input', (event) => { if (!event.isComposing) updateSearch(); });
    $('#wsSearchScopes').addEventListener('change', (event) => {
      searchScope = event.target.value;
      updateSearch();
    });
    $('#wsSearchClear').addEventListener('click', () => {
      wsInput.value = '';
      updateSearch();
      wsInput.focus();
    });
    $('#wsSearchCancel')?.addEventListener('click', cancelWorkspaceSearch);
    $('#wsSearchClose')?.addEventListener('click', closeWorkspaceSearch);
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); closeWorkspaceSearch(); }
    });
    document.addEventListener('pointerdown', (event) => {
      if (dialog.open && !dialog.contains(event.target) && !trigger.contains(event.target)) closeWorkspaceSearch();
    });

    // 스크롤 시 문서별 앵커 저장
    $('#content')?.addEventListener('scroll', scheduleAnchorSave, { passive: true });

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
    openQuickOpen,
    openWorkspaceSearch,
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
