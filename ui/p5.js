// P5 확장 기능: 백링크, 깨진 링크 검사(취소 가능), Git HEAD 변경 표시(여백), 단일 HTML 내보내기 (SPEC §10 P5).
'use strict';

const P5 = (() => {
  let hooks = { openInRoot: () => {} };
  let linkReqSeq = 0;
  let activeLinkReq = 0;
  let backlinksState = { rel: '', items: [], indexedDocs: 0 };
  let brokenState = { checked: false, running: false, totalDocs: 0, items: [] };
  let gitState = { available: false, status: 'unavailable', added: [], modified: [], deleted: [] };
  let gitDiffEnabled = false;
  let gitChangeNodes = [];
  let gitChangeIndex = -1;
  let gitReqSeq = 0;
  let backlinkReqSeq = 0;

  const REASON_LABEL = {
    missingFile: '파일 없음',
    missingAnchor: '앵커 없음',
    outsideRoot: '루트 밖',
  };

  function showIndexLimit(list) {
    const note = document.createElement('p');
    note.className = 'muted p5-empty';
    note.textContent = '색인 한도로 일부 문서만 반영했습니다';
    list.appendChild(note);
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  /* ---------- 1. 백링크 (SPEC §10 P5 ②) ---------- */
  async function refreshBacklinks() {
    const d = state.doc;
    if (!d?.rel) {
      backlinksState = { rel: '', items: [], indexedDocs: 0 };
      renderBacklinks();
      return backlinksState;
    }
    const seq = ++backlinkReqSeq;
    const targetRel = d.rel;
    try {
      const res = await invoke('get_backlinks', { rel: targetRel });
      if (seq !== backlinkReqSeq || state.doc?.rel !== targetRel) return backlinksState;
      backlinksState = {
        rel: res?.rel || targetRel,
        items: Array.isArray(res?.items) ? res.items : [],
        indexedDocs: res?.indexedDocs || 0,
        indexLimited: !!res?.indexLimited,
      };
      renderBacklinks();
    } catch {
      if (seq === backlinkReqSeq) {
        backlinksState = { rel: targetRel, items: [], indexedDocs: 0 };
        renderBacklinks();
      }
    }
    return backlinksState;
  }

  function renderBacklinks() {
    const countEl = $('#backlinksCount');
    const list = $('#backlinksList');
    if (!list) return;
    if (countEl) countEl.textContent = String(backlinksState.items.length);
    list.replaceChildren();
    if (!state.doc?.rel) {
      const p = document.createElement('p');
      p.className = 'muted p5-empty';
      p.textContent = '문서를 열면 백링크가 표시됩니다';
      list.appendChild(p);
      return;
    }
    if (backlinksState.indexLimited) showIndexLimit(list);
    if (!backlinksState.items.length) {
      const p = document.createElement('p');
      p.className = 'muted p5-empty';
      p.textContent = backlinksState.indexLimited
        ? '색인에서 이 문서를 가리키는 링크를 찾지 못했습니다'
        : '이 문서를 가리키는 문서가 없습니다';
      list.appendChild(p);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const item of backlinksState.items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'p5-item';
      const head = document.createElement('div');
      head.className = 'p5-item-head';
      const relSpan = document.createElement('span');
      relSpan.className = 'p5-item-rel';
      relSpan.textContent = item.sourceRel;
      const lnSpan = document.createElement('span');
      lnSpan.className = 'p5-item-line';
      lnSpan.textContent = `L${item.line}`;
      head.append(relSpan, lnSpan);
      btn.appendChild(head);

      if (item.anchor) {
        const sub = document.createElement('div');
        sub.className = 'p5-item-sub';
        sub.textContent = `#${item.anchor}`;
        btn.appendChild(sub);
      }
      btn.onclick = () => hooks.openInRoot(item.sourceRel, { jumpLine: item.line });
      frag.appendChild(btn);
    }
    list.appendChild(frag);
  }

  /* ---------- 2. 깨진 링크 검사 (SPEC §10 P5 ②, 취소 가능) ---------- */
  async function runBrokenLinksCheck() {
    const prev = activeLinkReq;
    if (prev > 0) invoke('cancel_link_check', { reqId: prev }).catch(() => {});
    const reqId = ++linkReqSeq;
    activeLinkReq = reqId;
    brokenState = { ...brokenState, running: true };
    renderBrokenLinks();
    try {
      const res = await invoke('check_broken_links', { reqId });
      if (reqId !== activeLinkReq) return brokenState;
      if (res?.cancelled) {
        brokenState = { ...brokenState, running: false };
      } else {
        brokenState = {
          checked: true,
          running: false,
          totalDocs: res?.totalDocs || 0,
          indexLimited: !!res?.indexLimited,
          items: Array.isArray(res?.items) ? res.items : [],
        };
      }
      renderBrokenLinks();
    } catch {
      if (reqId === activeLinkReq) {
        brokenState = { ...brokenState, running: false };
        renderBrokenLinks();
      }
    }
    return brokenState;
  }

  function cancelBrokenLinksCheck() {
    const prev = activeLinkReq;
    activeLinkReq = ++linkReqSeq;
    if (prev > 0) invoke('cancel_link_check', { reqId: prev }).catch(() => {});
    brokenState = { ...brokenState, running: false };
    renderBrokenLinks();
  }

  function renderBrokenLinks() {
    const countEl = $('#brokenLinksCount');
    const list = $('#brokenLinksList');
    const runBtn = $('#btnCheckLinks');
    const cancelBtn = $('#btnCancelLinks');
    if (runBtn) runBtn.hidden = brokenState.running;
    if (cancelBtn) cancelBtn.hidden = !brokenState.running;
    if (countEl) countEl.textContent = brokenState.checked ? String(brokenState.items.length) : '-';
    if (!list) return;
    list.replaceChildren();

    if (brokenState.running) {
      const p = document.createElement('p');
      p.className = 'muted p5-empty';
      p.textContent = '워크스페이스 링크를 검사하는 중…';
      list.appendChild(p);
      return;
    }
    if (!brokenState.checked) {
      const p = document.createElement('p');
      p.className = 'muted p5-empty';
      p.textContent = '검사를 눌러 깨진 파일·앵커·루트 밖 링크를 확인하세요';
      list.appendChild(p);
      return;
    }
    if (brokenState.indexLimited) showIndexLimit(list);
    if (!brokenState.items.length) {
      const p = document.createElement('p');
      p.className = 'muted p5-empty';
      p.textContent = brokenState.indexLimited
        ? `확인한 문서에서 깨진 링크를 찾지 못했습니다 (${brokenState.totalDocs}개 문서)`
        : `깨진 링크가 없습니다 (${brokenState.totalDocs}개 문서)`;
      list.appendChild(p);
      return;
    }

    // 문서별 그룹화 (SPEC §10 P5 ②)
    const groups = new Map();
    for (const item of brokenState.items) {
      if (!groups.has(item.sourceRel)) groups.set(item.sourceRel, []);
      groups.get(item.sourceRel).push(item);
    }

    const frag = document.createDocumentFragment();
    for (const [sourceRel, items] of groups) {
      const grp = document.createElement('div');
      grp.className = 'p5-group';
      const title = document.createElement('div');
      title.className = 'p5-group-title';
      title.textContent = `${sourceRel} (${items.length})`;
      grp.appendChild(title);

      for (const it of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'p5-item p5-broken-item';
        const head = document.createElement('div');
        head.className = 'p5-item-head';
        const badge = document.createElement('span');
        badge.className = `p5-reason p5-reason-${it.reason}`;
        badge.textContent = REASON_LABEL[it.reason] || it.reason;
        const ln = document.createElement('span');
        ln.className = 'p5-item-line';
        ln.textContent = `L${it.line}`;
        head.append(badge, ln);

        const hrefEl = document.createElement('div');
        hrefEl.className = 'p5-item-sub';
        hrefEl.textContent = it.rawHref;

        btn.append(head, hrefEl);
        btn.onclick = () => hooks.openInRoot(it.sourceRel, { jumpLine: it.line });
        grp.appendChild(btn);
      }
      frag.appendChild(grp);
    }
    list.appendChild(frag);
  }

  /* ---------- 3. Git HEAD 변경 표시 (SPEC §10 P5 ③ 기본안) ---------- */
  async function refreshGitDiff() {
    const d = state.doc;
    if (!d?.docId) {
      gitState = { available: false, status: 'unavailable', added: [], modified: [], deleted: [] };
      applyGitMarkers();
      return gitState;
    }
    const seq = ++gitReqSeq;
    const docId = d.docId;
    try {
      const res = await invoke('git_doc_diff', { docId });
      if (seq !== gitReqSeq || state.doc?.docId !== docId) return gitState;
      gitState = {
        available: !!res?.available,
        status: res?.status || 'unavailable',
        added: Array.isArray(res?.added) ? res.added : [],
        modified: Array.isArray(res?.modified) ? res.modified : [],
        deleted: Array.isArray(res?.deleted) ? res.deleted : [],
      };
    } catch {
      if (seq === gitReqSeq) {
        gitState = { available: false, status: 'unavailable', added: [], modified: [], deleted: [] };
      }
    }
    applyGitMarkers();
    return gitState;
  }

  function appendGitMarker(el, kind, label, shortLabel = '') {
    if (!gitDiffEnabled || !el || el.tagName === 'HR' || el.tagName === 'TABLE' || el.tagName === 'IMG') return;
    const mark = document.createElement('span');
    mark.className = `git-marker git-marker-${kind}`;
    mark.setAttribute('aria-hidden', 'true');
    mark.dataset.gitLabel = label;
    if (shortLabel) mark.dataset.gitShort = shortLabel;
    mark.title = label;
    el.append(mark);
  }

  function stepGitChange(delta) {
    const body = $('#docBody');
    if (!body || !gitDiffEnabled || !gitChangeNodes.length) return;
    body.querySelector('.git-focus')?.classList.remove('git-focus');
    gitChangeIndex = gitChangeIndex < 0
      ? (delta > 0 ? 0 : gitChangeNodes.length - 1)
      : (gitChangeIndex + delta + gitChangeNodes.length) % gitChangeNodes.length;
    const target = gitChangeNodes[gitChangeIndex];
    target.classList.add('git-focus');
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const pos = $('#gitPos');
    if (pos) pos.textContent = `${gitChangeIndex + 1}/${gitChangeNodes.length}`;
  }

  function applyGitMarkers() {
    const body = $('#docBody');
    const tools = $('#gitTools');
    const btn = $('#btnGitDiff');
    const label = $('#gitDiffLabel');
    const legend = $('#gitLegend');
    gitChangeNodes = [];
    gitChangeIndex = -1;
    if (body) {
      body.querySelectorAll('.git-marker').forEach((n) => n.remove());
      for (const el of body.querySelectorAll('.git-add, .git-mod, .git-del-after, .git-del-top, .git-focus')) {
        el.classList.remove('git-add', 'git-mod', 'git-del-after', 'git-del-top', 'git-focus');
        delete el.dataset.gitDel;
      }
      body.classList.toggle('git-off', !gitDiffEnabled);
    }

    // 비저장소·git 미설치·생략·변경 없음이면 툴바 표식을 조용히 숨김
    const showUntracked = gitState.available && gitState.status === 'untracked';
    const hasDiff = gitState.available && gitState.status === 'modified';
    if (tools) tools.hidden = !(showUntracked || hasDiff);
    if (legend) legend.hidden = true;
    if (!btn) return;

    if (showUntracked) {
      if (label) label.textContent = 'Git: 새 파일';
      else btn.textContent = 'Git: 새 파일';
      btn.classList.add('git-untracked');
      btn.setAttribute('aria-pressed', 'false');
      btn.title = 'Git 추적 안 됨 (새 파일)';
      return;
    }
    btn.classList.remove('git-untracked');
    if (!hasDiff || !body) return;

    // 라이브 프리뷰 단독 모드에서 #docBody 렌더링을 지연한 동안에는 헝크 수로 상단 뱃지만 갱신한다.
    if (state.doc?._bodyDeferred) {
      const total = gitState.added.length + gitState.modified.length + gitState.deleted.length;
      const pillText = total > 0 ? `Git 변경 ${total}` : 'Git 변경';
      if (label) label.textContent = pillText;
      else btn.textContent = pillText;
      btn.setAttribute('aria-pressed', String(gitDiffEnabled));
      btn.title = gitDiffEnabled ? 'Git HEAD 대비 변경 표시 끄기' : 'Git HEAD 대비 변경 표시 켜기';
      return;
    }

    const blocks = [...body.children]
      .map((el) => ({ el, range: Enhance.parseRange(el) }))
      .filter((b) => b.range !== null);

    let addBlocks = 0;
    let modBlocks = 0;
    const modified = Enhance.rangeMatcher(gitState.modified);
    const added = Enhance.rangeMatcher(gitState.added);
    for (const b of blocks) {
      const isMod = modified(b.range);
      const isAdd = !isMod && added(b.range);
      if (isMod) {
        b.el.classList.add('git-mod');
        appendGitMarker(b.el, 'mod', 'Git 수정됨');
        modBlocks++;
      } else if (isAdd) {
        b.el.classList.add('git-add');
        appendGitMarker(b.el, 'add', 'Git 추가됨');
        addBlocks++;
      }
    }

    let delBlocks = 0;
    if (blocks.length > 0) {
      let targetIndex = 0;
      for (const d of gitState.deleted) {
        const linesLabel = `Git: HEAD 대비 ${d.count}줄 삭제됨`;
        const shortLabel = `− ${d.count}줄 삭제`;
        if (d.afterLine === 0) {
          blocks[0].el.classList.add('git-del-top');
          blocks[0].el.dataset.gitDel = String(d.count);
          appendGitMarker(blocks[0].el, 'del-top', linesLabel, shortLabel);
          delBlocks++;
          continue;
        }
        while (targetIndex + 1 < blocks.length && blocks[targetIndex + 1].range.start <= d.afterLine) targetIndex++;
        const target = blocks[targetIndex];
        target.el.classList.add('git-del-after');
        target.el.dataset.gitDel = String(d.count);
        appendGitMarker(target.el, 'del-after', linesLabel, shortLabel);
        delBlocks++;
      }
    }

    const total = addBlocks + modBlocks + delBlocks;
    gitChangeNodes = [...body.querySelectorAll(':scope > .git-add, :scope > .git-mod, :scope > .git-del-after, :scope > .git-del-top')];
    const pillText = total > 0 ? `Git 변경 ${total}` : 'Git 변경';
    if (label) label.textContent = pillText;
    else btn.textContent = pillText;
    btn.setAttribute('aria-pressed', String(gitDiffEnabled));
    btn.title = gitDiffEnabled ? 'Git HEAD 대비 변경 표시 끄기' : 'Git HEAD 대비 변경 표시 켜기';
    if (legend) legend.hidden = !gitDiffEnabled || total === 0;
    const chipAdd = $('#gitChipAdd');
    const chipMod = $('#gitChipMod');
    const chipDel = $('#gitChipDel');
    if (chipAdd) chipAdd.hidden = addBlocks === 0;
    if (chipMod) chipMod.hidden = modBlocks === 0;
    if (chipDel) chipDel.hidden = delBlocks === 0;
    const addNum = $('#gitAddNum');
    const modNum = $('#gitModNum');
    const delNum = $('#gitDelNum');
    if (addNum) addNum.textContent = String(addBlocks);
    if (modNum) modNum.textContent = String(modBlocks);
    if (delNum) delNum.textContent = String(delBlocks);
    const pos = $('#gitPos');
    if (pos) pos.textContent = '';
  }

  /* ---------- 4. 단일 HTML 내보내기 (SPEC §10 P5 ④) ---------- */
  async function buildExportHtml() {
    const d = state.doc;
    if (!d) throw new Error('열린 문서가 없습니다');
    if (!await StructuredEdit.flush() || state.doc !== d) throw new Error('문서 편집을 반영하지 못했습니다');
    if (!Editing.closeInline(false)) throw new Error('본문 편집을 반영하지 못했습니다');
    if (d._bodyDeferred && typeof ensureDocBodyRendered === 'function') ensureDocBodyRendered();
    if (!await Editing.ensurePreview(d)) throw new Error('최신 미리보기를 준비하지 못했습니다');
    if (typeof lastRenderTask !== 'undefined') {
      try { await lastRenderTask; } catch {}
    }

    if (state.doc !== d) throw new Error('문서가 전환되었습니다');
    const metaEl = $('#docMeta');
    const bodyEl = $('#docBody');
    const container = document.createElement('div');
    if (metaEl && metaEl.childElementCount > 0 && !bodyEl.contains(metaEl)) {
      const meta = metaEl.cloneNode(true);
      for (const control of meta.querySelectorAll('.property-edit')) control.replaceWith(...control.childNodes);
      container.appendChild(meta);
    }

    const bodyClone = bodyEl.cloneNode(true);
    for (const control of bodyClone.querySelectorAll('.mdv-task-toggle')) {
      const input = control.querySelector('input[type="checkbox"]');
      if (input) {
        input.removeAttribute('aria-hidden');
        control.replaceWith(input);
      }
    }
    const liveCards = [...bodyEl.querySelectorAll('.mermaid-card')];
    const cloneCards = [...bodyClone.querySelectorAll('.mermaid-card')];

    for (let i = 0; i < cloneCards.length; i++) {
      const live = liveCards[i];
      const clone = cloneCards[i];
      if (live && live.classList.contains('mermaid-ok') && typeof Diagram !== 'undefined') {
        const svgText = await Diagram.renderLightSvgForExport(live);
        const wrap = document.createElement('div');
        wrap.className = 'mermaid-export';
        if (svgText) {
          const tpl = document.createElement('template');
          tpl.innerHTML = svgText;
          const svgNode = tpl.content.querySelector('svg');
          if (svgNode) wrap.appendChild(svgNode);
        }
        clone.replaceWith(wrap);
      } else {
        clone.querySelectorAll('.blk-actions, .erd-side, .erd-dialect').forEach((n) => n.remove());
      }
    }

    // 대화형 UI·편집/하이라이트 전용 요소와 속성 제거
    bodyClone
      .querySelectorAll(
        '.sec-tools, .blk-actions, .table-bar, .table-width-handle, .git-marker, .code-more, .erd-side, .erd-dialect, .anchor, button, script, iframe, object, embed',
      )
      .forEach((n) => n.remove());

    bodyClone.querySelectorAll('.table-wrap').forEach((n) => n.style.removeProperty('--table-width'));
    bodyClone.querySelectorAll('.is-folded').forEach((n) => n.classList.remove('is-folded'));
    bodyClone.querySelectorAll('.sec-hidden').forEach((n) => n.classList.remove('sec-hidden'));
    bodyClone
      .querySelectorAll('.chg-add, .chg-mod, .chg-focus, .git-add, .git-mod, .git-del-after, .git-del-top, .git-focus, .heading-arrived')
      .forEach((n) => {
        n.classList.remove('chg-add', 'chg-mod', 'chg-focus', 'git-add', 'git-mod', 'git-del-after', 'git-del-top', 'git-focus', 'heading-arrived');
        delete n.dataset.gitDel;
      });

    // 로컬 이미지는 data-mdv-img에 원본 상대 경로만 전달해 Rust가 data URI로 인라인하도록 함
    for (const img of [...bodyClone.querySelectorAll('img')]) {
      const orig = img.dataset.origSrc;
      if (img.classList.contains('blocked') || img.dataset.remoteSrc) {
        const ph = document.createElement('span');
        ph.className = 'img-missing';
        ph.textContent = '원격 이미지 제외됨';
        img.replaceWith(ph);
        continue;
      }
      if (orig) {
        img.removeAttribute('src');
        img.setAttribute('data-mdv-img', orig);
        delete img.dataset.origSrc;
      } else {
        img.removeAttribute('src');
      }
    }

    // 내부 데이터 속성 및 이벤트 핸들러 방어적 제거
    for (const el of bodyClone.querySelectorAll('*')) {
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        if (
          name.startsWith('on') ||
          name === 'data-sourcepos' ||
          name === 'data-src' ||
          name === 'data-math-raw' ||
          name === 'data-remote-src' ||
          name === 'data-orig-src'
        ) {
          el.removeAttribute(attr.name);
        }
      }
    }

    container.append(...bodyClone.childNodes);
    const hasMath = !!container.querySelector('.katex');
    const title = d.name.replace(/\.(md|markdown)$/i, '') || d.name;

    return invoke('prepare_export_html', {
      docId: d.docId,
      title,
      bodyHtml: container.innerHTML,
      hasMath,
    });
  }

  async function exportSingleHtml() {
    const d = state.doc;
    if (!d) return;
    try {
      setStatus('단일 HTML 생성 중…');
      const prepared = await buildExportHtml();
      const stem = d.name.replace(/\.(md|markdown)$/i, '') || 'document';
      const saved = await invoke('export_file', {
        kind: 'html',
        suggestedName: `${stem}.html`,
        dataBase64: utf8ToBase64(prepared.html),
      });
      setStatus(`HTML로 내보냈습니다: ${saved?.name || `${stem}.html`}`);
    } catch (e) {
      if (e?.code === 'Cancelled') setStatus('');
      else setStatus(`HTML 내보내기 실패: ${errText(e)}`);
    }
  }

  /* ---------- 5. 수명 주기·초기화 ---------- */
  function onDocLoaded() {
    // 링크 패널이 닫혀 있을 때는 백링크 조회(전체 역색인 구축 유발)를 열릴 때까지 지연한다.
    if (!$('#linksPane')?.hidden) refreshBacklinks();
    refreshGitDiff();
  }

  function onDocChanged() {
    refreshGitDiff();
  }

  function onDocSaved() {
    refreshGitDiff();
  }

  function onWorkspaceCleared() {
    backlinksState = { rel: '', items: [], indexedDocs: 0 };
    brokenState = { checked: false, running: false, totalDocs: 0, items: [] };
    gitState = { available: false, status: 'unavailable', added: [], modified: [], deleted: [] };
    renderBacklinks();
    renderBrokenLinks();
    applyGitMarkers();
  }

  function onLinksTabActivated() {
    refreshBacklinks();
    if (!brokenState.checked && !brokenState.running) {
      runBrokenLinksCheck();
    }
  }

  function onLinksUpdated() {
    if (!$('#linksPane')?.hidden) {
      if (state.doc?.rel) refreshBacklinks();
      runBrokenLinksCheck();
    } else if (brokenState.checked) {
      runBrokenLinksCheck();
    }
  }

  async function init(h) {
    hooks = { ...hooks, ...h };
    $('#btnCheckLinks')?.addEventListener('click', runBrokenLinksCheck);
    $('#btnCancelLinks')?.addEventListener('click', cancelBrokenLinksCheck);
    $('#btnGitDiff')?.addEventListener('click', () => {
      if (gitState.status !== 'modified') return;
      gitDiffEnabled = !gitDiffEnabled;
      applyGitMarkers();
    });
    $('#btnGitPrev')?.addEventListener('click', () => stepGitChange(-1));
    $('#btnGitNext')?.addEventListener('click', () => stepGitChange(1));
    await listen('workspace://links-updated', () => onLinksUpdated());
    renderBacklinks();
    renderBrokenLinks();
    applyGitMarkers();
  }

  return {
    init,
    onDocLoaded,
    onDocChanged,
    onDocSaved,
    onWorkspaceCleared,
    onLinksTabActivated,
    applyGitMarkers,
    refreshBacklinks,
    runBrokenLinksCheck,
    cancelBrokenLinksCheck,
    refreshGitDiff,
    buildExportHtml,
    exportSingleHtml,
    getBacklinksState: () => ({ ...backlinksState, items: backlinksState.items.slice() }),
    getBrokenLinksState: () => ({ ...brokenState, items: brokenState.items.slice() }),
    getGitState: () => ({ ...gitState }),
  };
})();
