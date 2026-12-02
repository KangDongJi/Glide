// P4 편의 기능: 빠른 열기(Cmd/Ctrl+K), 전체 검색(Cmd/Ctrl+Shift+F + 역색인 스트리밍/취소),
// 문서 이동 히스토리(뒤로/앞으로), 복수 파일 열기 대기 목록, 세션 복원, 상태 바 보강 (SPEC §3.4, §7, §8).
'use strict';

const P4 = (() => {
  let sessionView = { recent: [], anchors: {} };
  let historyStack = [];
  let historyIdx = -1;
  let openQueue = [];
  let searchReqSeq = 0;
  let activeSearchReq = 0;
  let searchHits = [];
  let searchDoneState = null;
  let quickItems = [];
  let quickSelIdx = 0;
  let anchorSaveTimer = null;
  let lastRootName = '';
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
    invoke('session_save', { patch }).catch(() => {});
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
          recent: Array.isArray(view.recent) ? view.recent : [],
          anchors: view.anchors && typeof view.anchors === 'object' ? view.anchors : {},
          ...view,
        };
        if (view.theme && typeof applyTheme === 'function') applyTheme(view.theme, false);
        if (view.docWidth && typeof applyDocWidth === 'function') applyDocWidth(view.docWidth, false);
        if (view.sideWidth) $('#layout')?.style.setProperty('--side-w', view.sideWidth);
        if (typeof view.sidebarHidden === 'boolean') hooks.applySidebarHidden(view.sidebarHidden, false);
        if (view.rightTab === 'toc' || view.rightTab === 'minimap' || view.rightTab === 'links') Enhance.setRightTab(view.rightTab);
        if (typeof view.rightHidden === 'boolean') Enhance.setRightHidden(view.rightHidden, true);
        if (typeof view.showHidden === 'boolean') DocTree.setShowHidden(view.showHidden, true);

        // SPEC §8.1 우선순위: 명시적 열기 요청(CLI·Finder·드롭) > 세션 복원
        if (!hasExplicitPending && (view.hasLastDoc || view.hasLastRoot)) {
          try {
            const req = await invoke('session_open_recent', { id: 'last' });
            if (req) hooks.openRequest(req);
          } catch {}
        }
      }
    } catch {}
    return sessionView;
  }

  async function refreshSessionRecent() {
    try {
      const view = await invoke('session_load');
      if (view && Array.isArray(view.recent)) sessionView.recent = view.recent;
    } catch {}
  }

  /* ---------- 3. 문서 이동 히스토리 (SPEC §7, §8.2) ---------- */
  function updateHistoryButtons() {
    const backBtn = $('#btnBack');
    const fwdBtn = $('#btnForward');
    if (backBtn) backBtn.disabled = historyIdx <= 0;
    if (fwdBtn) fwdBtn.disabled = historyIdx < 0 || historyIdx >= historyStack.length - 1;
  }

  function onTreeRoot(rootName) {
    if (lastRootName && rootName && lastRootName !== rootName) {
      historyStack = [];
      historyIdx = -1;
      updateHistoryButtons();
    }
    if (rootName) lastRootName = rootName;
  }

  function recordDocVisit(doc, opts = {}) {
    if (!doc?.rel) return;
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
    refreshSessionRecent();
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
    for (let i = 0; i < openQueue.length; i++) {
      const req = openQueue[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'queue-item';
      btn.textContent = req.name;
      btn.title = req.folder ? `폴더 열기: ${req.name}` : `대기 문서 열기: ${req.name}`;
      btn.onclick = () => {
        openQueue.splice(i, 1);
        renderOpenQueue();
        hooks.openRequest(req);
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
    const seenNames = new Set();

    for (const f of files) {
      const s = Math.max(fuzzyScore(f.name, q), fuzzyScore(f.title || '', q), fuzzyScore(f.rel, q));
      if (!q || s > 0) {
        items.push({
          kind: 'workspace',
          rel: f.rel,
          title: f.title || f.name,
          subtitle: f.rel,
          status: f.status || '',
          score: s + (state.doc?.rel === f.rel ? 5 : 0),
        });
        seenNames.add(f.name);
      }
    }

    for (const r of sessionView.recent || []) {
      if (r.folder) continue;
      if (seenNames.has(r.name) && files.length > 0) continue;
      const s = fuzzyScore(r.name, q);
      if (!q || s > 0) {
        items.push({
          kind: 'recent',
          id: r.id,
          title: r.name,
          subtitle: '최근 파일',
          status: '',
          score: s - 1,
        });
      }
    }

    items.sort((a, b) => b.score - a.score || a.subtitle.localeCompare(b.subtitle));
    return items.slice(0, 60);
  }

  function renderQuickOpenList() {
    const input = $('#quickOpenInput');
    const list = $('#quickOpenList');
    if (!input || !list) return;
    quickItems = buildQuickItems(input.value);
    if (quickSelIdx >= quickItems.length) quickSelIdx = Math.max(0, quickItems.length - 1);
    list.replaceChildren();
    if (!quickItems.length) {
      const empty = document.createElement('div');
      empty.className = 'modal-empty muted';
      empty.textContent = '일치하는 문서가 없습니다';
      list.appendChild(empty);
      return;
    }
    quickItems.forEach((it, idx) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'qo-row' + (idx === quickSelIdx ? ' active' : '');
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(idx === quickSelIdx));
      const main = document.createElement('span');
      main.className = 'qo-title';
      main.textContent = it.title;
      const sub = document.createElement('span');
      sub.className = 'qo-sub';
      sub.textContent = it.subtitle;
      row.append(main, sub);
      row.onclick = () => selectQuickItem(it);
      list.appendChild(row);
    });
  }

  async function selectQuickItem(it) {
    closeQuickOpen();
    if (!it) return;
    if (it.kind === 'workspace') {
      await hooks.openInRoot(it.rel);
    } else if (it.kind === 'recent') {
      try {
        const req = await invoke('session_open_recent', { id: it.id });
        if (req) await hooks.openRequest(req);
      } catch (e) {
        setStatus(`열기 실패: ${errText(e)}`);
      }
    }
  }

  function openQuickOpen() {
    const dlg = $('#quickOpenDialog');
    const input = $('#quickOpenInput');
    if (!dlg || !input) return;
    refreshSessionRecent().then(() => {
      if (dlg.open) renderQuickOpenList();
    });
    input.value = '';
    quickSelIdx = 0;
    renderQuickOpenList();
    if (!dlg.open) dlg.showModal();
    input.focus();
  }

  function closeQuickOpen() {
    const dlg = $('#quickOpenDialog');
    if (dlg?.open) dlg.close();
  }

  /* ---------- 6. 전체 검색 (Cmd/Ctrl+Shift+F, 스트리밍·취소, SPEC §3.4) ---------- */
  function openWorkspaceSearch() {
    const dlg = $('#workspaceSearchDialog');
    const input = $('#wsSearchInput');
    if (!dlg || !input) return;
    if (!dlg.open) dlg.showModal();
    input.focus();
    input.select();
  }

  function closeWorkspaceSearch() {
    const dlg = $('#workspaceSearchDialog');
    if (dlg?.open) dlg.close();
  }

  function startWorkspaceSearch(query) {
    const q = String(query || '').trim();
    const prevReq = activeSearchReq;
    if (prevReq > 0) invoke('cancel_search', { reqId: prevReq }).catch(() => {});
    const reqId = ++searchReqSeq;
    activeSearchReq = reqId;
    searchHits = [];
    searchDoneState = null;
    renderSearchResults(q, true);
    if (!q) {
      searchDoneState = { reqId, total: 0, truncated: false, cancelled: false };
      renderSearchResults(q, false);
      return reqId;
    }
    invoke('search_workspace', { reqId, query: q }).catch((e) => {
      if (activeSearchReq === reqId) setStatus(`검색 실패: ${errText(e)}`);
    });
    return reqId;
  }

  function cancelWorkspaceSearch() {
    const prev = activeSearchReq;
    activeSearchReq = ++searchReqSeq; // 이전 reqId의 남은 이벤트 즉시 폐기
    if (prev > 0) invoke('cancel_search', { reqId: prev }).catch(() => {});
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
  }

  /* ---------- 7. 초기화 ---------- */
  async function init(h) {
    hooks = { ...hooks, ...h };

    $('#btnBack')?.addEventListener('click', () => goBack());
    $('#btnForward')?.addEventListener('click', () => goForward());
    $('#btnQuickOpen')?.addEventListener('click', openQuickOpen);
    $('#btnSearchAll')?.addEventListener('click', openWorkspaceSearch);
    $('#btnClearQueue')?.addEventListener('click', clearOpenQueue);

    // 빠른 열기 모달
    const qoInput = $('#quickOpenInput');
    qoInput?.addEventListener('input', () => { quickSelIdx = 0; renderQuickOpenList(); });
    qoInput?.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (quickItems.length) { quickSelIdx = (quickSelIdx + 1) % quickItems.length; renderQuickOpenList(); }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (quickItems.length) { quickSelIdx = (quickSelIdx - 1 + quickItems.length) % quickItems.length; renderQuickOpenList(); }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (quickItems[quickSelIdx]) selectQuickItem(quickItems[quickSelIdx]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeQuickOpen();
      }
    });
    $('#quickOpenClose')?.addEventListener('click', closeQuickOpen);
    $('#quickOpenDialog')?.addEventListener('click', (e) => { if (e.target === $('#quickOpenDialog')) closeQuickOpen(); });

    // 전체 검색 모달
    let wsTimer = null;
    $('#wsSearchForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      clearTimeout(wsTimer);
      startWorkspaceSearch($('#wsSearchInput')?.value || '');
    });
    $('#wsSearchInput')?.addEventListener('input', () => {
      clearTimeout(wsTimer);
      wsTimer = setTimeout(() => startWorkspaceSearch($('#wsSearchInput')?.value || ''), 160);
    });
    $('#wsSearchCancel')?.addEventListener('click', cancelWorkspaceSearch);
    $('#wsSearchClose')?.addEventListener('click', closeWorkspaceSearch);
    $('#workspaceSearchDialog')?.addEventListener('click', (e) => { if (e.target === $('#workspaceSearchDialog')) closeWorkspaceSearch(); });

    // 스크롤 시 문서별 앵커 저장
    $('#content')?.addEventListener('scroll', scheduleAnchorSave, { passive: true });

    await listen('search://result', (ev) => onSearchResult(ev.payload));
    await listen('search://done', (ev) => onSearchDone(ev.payload));
    updateHistoryButtons();
  }

  return {
    init,
    initSession,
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
    closeQuickOpen,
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
