'use strict';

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
    if (d.name.startsWith('p02-')) {
      await invoke('debug_report', {
        report: {
          phase: 'p02-meta',
          documentTitle: document.title,
          docName: d.name,
          textInfo: d.textInfo,
          frontmatterTable: [...$('#doc').querySelectorAll('.frontmatter dt')].map((dt) => dt.textContent),
        },
      });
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
        const foreground = () => !document.hidden && (state.platform !== 'macos' || document.hasFocus());
        let focusLost = false;
        const reportFocusLoss = () => {
          if (focusLost || foreground()) return;
          focusLost = true;
          void invoke('debug_report', {report:{phase:'p04-perf-background'}});
        };
        window.addEventListener('blur', reportFocusLoss);
        document.addEventListener('visibilitychange', reportFocusLoss);
        try {
          while (inputSamples.length < 10) {
            if (!foreground()) {
              reportFocusLoss();
              await new Promise(resolve => setTimeout(resolve, 100));
              continue;
            }
            focusLost = false;
            const s0 = performance.now();
            Editor.insertAtCursor('a', 0);
            await new Promise(resolve => requestAnimationFrame(resolve));
            if (!focusLost && foreground()) {
              inputSamples.push(Math.round((performance.now() - s0) * 100) / 100);
            }
          }
        } finally {
          window.removeEventListener('blur', reportFocusLoss);
          document.removeEventListener('visibilitychange', reportFocusLoss);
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
      // 저장된 표시 설정과 무관하게 복원된 너비를 잰다. 설정은 저장하지 않는다.
      const minimapPref = savedMinimapPref();
      Enhance.setMinimapEnabled(true, false);
      await new Promise((r) => setTimeout(r, 150));
      await invoke('debug_report', {
        report: {
          phase: 'p4-session-restore',
          docName: d.name,
          sidebarHidden: $('#layout').classList.contains('no-side'),
          rightWidth: $('#rightPanel').offsetWidth,
          minimapPref: [minimapPref, savedMinimapPref()],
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
    const tocBtns = [...document.querySelectorAll('#outlineList .toc-link')];
    const targetTocBtn = tocBtns.find((b) => b.textContent.includes('끝 한국어 제목'));
    targetTocBtn?.click();
    await new Promise((r) => setTimeout(r, 120));
    const targetHeading = body.querySelector('#h-끝-한국어-제목');
    const tocActiveText = $('#outlineList .toc-link.active')?.textContent || '';
    const tocActiveAria = $('#outlineList .toc-link.active')?.getAttribute('aria-current') || '';
    const headingArrived = !!targetHeading?.classList.contains('heading-arrived');

    const fixedTocWasEnabled = Enhance.isFixedTocEnabled();
    const content = $('#content');
    const scrollBeforeToc = content.scrollTop;
    const dockToggle = $('#toggleOutlineDock');
    const outlineTrigger = $('#btnOutline');
    const setting = $('#settingFixedToc');
    const savedFixedToc = localStorage.getItem('mdv.fixedToc');
    const measureDock = () => ({
      dock: $('#outlineDock').offsetWidth,
      content: content.clientWidth,
      line: Viewer.captureAnchor()?.line,
      rail: !$('#outlineRail').hidden,
      popup: !$('#tocPane').hidden,
      host: $('#outlineList').parentElement.id,
      focused: document.activeElement.id,
      fixedEnabled: Enhance.isFixedTocEnabled(),
      saved: localStorage.getItem('mdv.fixedToc'),
    });
    let fixedToc;
    try {
      Enhance.setFixedTocEnabled(false, false);
      const regular = measureDock();
      Enhance.setFixedTocEnabled(true, false);
      content.scrollTop = 160;
      dockToggle.focus({ preventScroll: true });
      const expanded = measureDock();
      dockToggle.click();
      const collapsed = measureDock();
      outlineTrigger.click();
      const popup = { ...measureDock(), settingsAction: !!$('#tocPane button[aria-controls="outlineDock"]') };
      $('#btnSidebarSettings').click();
      const settingOff = $('#settingsPanel').open && !setting.checked;
      setting.click();
      $('#settingsClose').click();
      fixedToc = { regular, expanded, collapsed, popup, settingOff, reopened: measureDock() };
    } finally {
      if (savedFixedToc === null) localStorage.removeItem('mdv.fixedToc');
      else localStorage.setItem('mdv.fixedToc', savedFixedToc);
      Enhance.setFixedTocEnabled(fixedTocWasEnabled, false);
      content.scrollTop = scrollBeforeToc;
    }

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
    await Editing.toggle();
    const h2AfterEdit = $('#docBody').querySelector('h2[data-sourcepos]');
    const secMdAfterEdit = h2AfterEdit ? Enhance.sectionMarkdown(h2AfterEdit, state.doc.previewText) : '';
    // 원복 후 읽기 모드 복귀 (링크 클릭 시 미저장 확인 방해 없게)
    await Editing.toggle();
    Editor.setValue(state.doc.baseText);
    state.doc.savedRev = state.doc.rev;
    await Editing.toggle();
    await new Promise((r) => setTimeout(r, 100));

    // 7. 상대 링크 #fragment 클릭 준비 완료 → 보고 후 링크 클릭으로 p3a-plus-target.md로 이동
    window.__p3aPlusUiPart = {
      toc: { headingArrived, tocActiveText, tocActiveAria },
      fixedToc,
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
          tocActiveText: $('#outlineList .toc-link.active')?.textContent || '',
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
    const statusbarText = $('#statusbar').innerText || '';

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
    qoInput.value = 'p4-';
    qoInput.dispatchEvent(new Event('input'));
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
    async function checkHangulFind() {
      await checkFind('1', '1 / 4');
      const prefixCount = $('#findCount').textContent;
      findText.dispatchEvent(new CompositionEvent('compositionstart'));
      findText.value = '1장';
      findText.dispatchEvent(new InputEvent('input', { data: '장', isComposing: true }));
      const composingCount = $('#findCount').textContent;
      // 마지막 input이 조합 중으로 전달되는 순서를 재현한다.
      findText.dispatchEvent(new CompositionEvent('compositionend', { data: '장' }));
      const committedCount = $('#findCount').textContent;
      const asciiFound = await checkFind('1a', '1 / 1');
      return { prefixCount, composingCount, committedCount, asciiFound };
    }
    const previewHangulFind = await checkHangulFind();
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
    findRegex.click();
    const editorHangulFind = await checkHangulFind();
    await checkFind('', '');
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
    const cancelButton = $('#choiceButtons button:first-child');
    const prompted = $('#choiceDialog').open && cancelButton?.textContent === '취소'
      && document.activeElement === cancelButton;
    cancelButton?.click();
    await cancelledOpen;
    const keptOnCancel = prompted && !!queueItem(queuedDocName) && state.doc?.docId === dirtyDocId
      && $('#saveState').textContent === '미저장' && Editing.value(state.doc) === unsavedText;

    const retriedOpen = queueItem(queuedDocName)?.onclick();
    for (let i = 0; i < 40 && !$('#choiceDialog').open; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    [...$('#choiceButtons').children].find((button) => button.textContent === '저장하지 않고 닫기')?.click();
    await retriedOpen;
    const removedOnSuccess = !queueItem(queuedDocName) && state.doc?.docId !== dirtyDocId
      && state.doc?.name === queuedDocName;

    const currentDocId = state.doc?.docId;
    await queueItem(missingDocName)?.onclick();
    const removedOnFailure = !queueItem(missingDocName) && !!queueItem('p4-third.md')
      && state.doc?.docId === currentDocId && $('#status').textContent.startsWith('열기 실패:');
    if (Editing.isEditing()) await Editing.toggle();

    // 8. 우측 구분선 키로 너비를 바꾸고 사이드바 숨김과 함께 세션에 저장한다.
    // 미니맵 표시 설정은 기기별(WebKit localStorage)이라 MDV_SELFTEST_DATA로 격리되지 않는다(SPEC §3.3).
    // 저장된 값이 꺼짐이어도 패널 너비를 잴 수 있게 이 실행에서만 켠다.
    const minimapWasEnabled = Enhance.isMinimapEnabled();
    const minimapPref = savedMinimapPref();
    Enhance.setMinimapEnabled(true, false);
    await new Promise((r) => setTimeout(r, 150));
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
        nativeUi: { menuOpenedFind, menuOpenedEditorFind, findRegexWorks, invalidRegexShown, editorRegexWorks, previewHangulFind, editorHangulFind, minimapWasEnabled, minimapPref: [minimapPref, savedMinimapPref()], widthBefore, chosenRightWidth },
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
    $('#btnMenu').click();
    [...$('#appMenu .menu-categories').children].find(item => item.textContent.trim() === '이동').click();
    [...$('#appMenuActions').children].find(item => item.textContent.trim() === '관련 링크').click();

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
    $('#btnGitDiff').click();
    const markerChecks = ['add', 'mod'].map((kind) => {
      const block = body.querySelector(`.git-${kind}`);
      const marker = block?.querySelector(`.git-marker-${kind}`);
      if (!marker) return null;
      const blockBefore = block.getBoundingClientRect();
      const markerBefore = marker.getBoundingClientRect();
      const gitColor = getComputedStyle(marker, '::before').backgroundColor;
      block.classList.add(`chg-${kind}`);
      const blockAfter = block.getBoundingClientRect();
      const markerAfter = marker.getBoundingClientRect();
      const shadow = getComputedStyle(block).boxShadow;
      body.classList.add('diff-off');
      const hiddenShadow = getComputedStyle(block).boxShadow;
      body.classList.remove('diff-off');
      block.classList.remove(`chg-${kind}`);
      return {
        sameColor: shadow.includes(gitColor),
        stableBlock: blockBefore.x === blockAfter.x && blockBefore.width === blockAfter.width
          && blockBefore.height === blockAfter.height,
        stableGitMarker: markerBefore.x === markerAfter.x,
        outsideBlock: markerAfter.right < blockAfter.left,
        externalHidden: hiddenShadow === 'none',
      };
    });
    const trackedUi = {
      toolsVisible: !$('#gitTools').hidden,
      pillText: $('#btnGitDiff').textContent || '',
      gitAddCount: body.querySelectorAll('.git-add').length,
      gitModCount: body.querySelectorAll('.git-mod').length,
      gitDelCount: body.querySelectorAll('.git-del-after, .git-del-top').length,
      markerChecks,
    };
    $('#btnGitDiff').click();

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

  // 외부 변경 구간 분해 (SPEC §10 P04 ③). 시각은 모두 UNIX 초, 결과는 ms.
  // 쓰기 종료 기준 구간은 시험 스크립트가 rawEventAt 등 절대 시각으로 계산한다.
  function changeStages(timing, doneAt) {
    const r = timing?.rust;
    if (!r) return null;
    const ms = (a, b) => (typeof a === 'number' && typeof b === 'number') ? Math.round((b - a) * 1000) : null;
    return {
      at: {
        rawEvent: r.rawEventAt ?? null, callback: r.callbackAt ?? null, worker: r.workerAt ?? null,
        emitted: timing.emittedAt ?? null, listen: timing.listenAt ?? null, done: doneAt,
      },
      debounceMs: ms(r.rawEventAt, r.callbackAt),
      queueMs: ms(r.callbackAt, r.workerAt),
      gateMs: ms(r.workerAt, r.gateAt),
      readMs: ms(r.gateAt, r.readDoneAt),
      readAttempts: r.readAttempts ?? null,
      byteLen: r.byteLen ?? null,
      lineMapMs: ms(r.readDoneAt, r.lineMapDoneAt),
      timelineMs: ms(r.lineMapDoneAt, r.timelineDoneAt),
      renderMs: ms(r.timelineDoneAt, r.renderDoneAt),
      parseMs: r.parseMs != null ? Math.round(r.parseMs) : null,
      formatMs: r.formatMs != null ? Math.round(r.formatMs) : null,
      sanitizeMs: r.sanitizeMs != null ? Math.round(r.sanitizeMs) : null,
      buildMs: ms(r.renderDoneAt, timing.emittedAt),
      ipcMs: ms(timing.emittedAt, timing.listenAt),
      preEditorMs: ms(timing.listenAt, timing.editorStartAt),
      editorMs: ms(timing.editorStartAt, timing.receivedAt),
      domMs: ms(timing.receivedAt, doneAt),
      payloadChars: timing.payloadChars ?? null,
    };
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

  // 시험 전후의 저장값을 보고서에 남겨 기기별 설정을 바꾸지 않았는지 확인한다.
  function savedMinimapPref() {
    try { return localStorage.getItem('mdv.minimap'); } catch { return null; }
  }

  async function p3aMinimapReport() {
    await lastRenderTask;
    // 우측 패널을 열고 미니맵 탭으로 전환 (기기별 설정은 저장하지 않음)
    const minimapPref = savedMinimapPref();
    Enhance.setMinimapEnabled(true, false);
    await new Promise((r) => setTimeout(r, 150));

    const content = $('#content');
    const surface = $('#minimapSurface');
    const vp = $('#minimapViewport');
    const track = $('#minimapTrack');
    const rect = surface.getBoundingClientRect();
    content.scrollTop = 0;
    await new Promise((r) => setTimeout(r, 60));

    // 1. 접근성 확인: 조작 영역 aria-hidden, 미니맵 그림 inert, 포커스 가능 요소 0개
    const surfaceAriaHidden = surface.getAttribute('aria-hidden') === 'true';
    const cloneInert = !!$('#minimapContent').firstElementChild?.inert;
    const focusableInSurface = surface.querySelectorAll('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])').length;

    // 2. 긴 문서에서 뷰포트 상자 가시성 (상·중·하단)
    const m0 = Enhance.getMinimapMetrics();
    const pageCanvas = $('#minimapContent canvas');
    const topImage = pageCanvas?.toDataURL();
    const maxScroll = m0.maxScroll;
    content.scrollTop = maxScroll;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const mBot = Enhance.getMinimapMetrics();
    const vpRectBot = vp.getBoundingClientRect();
    const surfRect = surface.getBoundingClientRect();
    const vpVisibleAtBottom = vpRectBot.top >= surfRect.top - 2 && vpRectBot.bottom <= surfRect.bottom + 2;
    const trackShiftedAtBottom = mBot.overflow > 0 && mBot.mapOffset > 10 &&
      (pageCanvas ? pageCanvas.toDataURL() !== topImage : (track.style.transform || '').includes('translateY(-'));

    // 3. 클릭 가운데 정렬: 상단에서 뷰포트 상자 밖(중간 지점)을 클릭 → 클릭 지점이 화면 가운데에 오도록 이동
    content.scrollTop = 0;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const mBeforeClick = Enhance.getMinimapMetrics();
    const clickYOffset = Math.round(mBeforeClick.paneH * 0.6);
    const expectedDocY = ((clickYOffset - mBeforeClick.vpTop + mBeforeClick.mapOffset) / mBeforeClick.mapH) * mBeforeClick.docH;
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
        minimapPref: [minimapPref, savedMinimapPref()],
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
    const copyBarRight = tbl?.closest('.table-wrap').querySelector('.table-bar').getBoundingClientRect().right;
    const tableRight = tbl?.closest('.table-scroll').getBoundingClientRect().right;
    const wideTable = body.querySelectorAll('.table-wrap table')[1];
    let tableLayout = null;
    let tableResize = null;
    if (tbl && wideTable) {
      const first = tbl.closest('.table-wrap');
      const second = wideTable.closest('.table-wrap');
      const width = (wrap) => Math.round(wrap.getBoundingClientRect().width);
      const press = (wrap, key) => wrap.querySelector('.table-width-handle')?.dispatchEvent(
        new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}),
      );
      const initial = [width(first), width(second)];
      press(first, 'ArrowRight');
      const firstResize = [width(first), width(second)];
      press(second, 'ArrowLeft');
      const secondResize = [width(first), width(second)];
      press(first, 'Home');
      press(second, 'Home');
      tableResize = {initial, firstResize, secondResize, reset:[width(first), width(second)], dirty:Editing.dirty(state.doc)};

      const scroll = wideTable.closest('.table-scroll');
      const row = wideTable.tBodies[0].rows[0];
      const textLines = (cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getClientRects().length;
      };
      scroll.style.maxWidth = '360px';
      const { clientWidth, scrollWidth } = scroll;
      scroll.scrollLeft = scrollWidth;
      tableLayout = {
        idLines: textLines(row.cells[0]),
        statusLines: textLines(row.cells[row.cells.length - 1]),
        clientWidth,
        scrollWidth,
        reachedEnd: Math.abs(scroll.scrollLeft - (scrollWidth - clientWidth)) <= 1,
      };
      scroll.scrollLeft = 0;
      scroll.style.removeProperty('max-width');
    }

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
    const tocItems = document.querySelectorAll('#outlineList .toc-link').length;
    const minimapPref = savedMinimapPref();
    Enhance.setMinimapEnabled(true, false);
    await new Promise((r) => setTimeout(r, 120));
    const mmClone = $('#minimapContent').firstElementChild;
    const mmDupIds = mmClone ? mmClone.querySelectorAll('[id]').length : -1;
    const mmInert = mmClone ? !!mmClone.inert : false;
    Enhance.setMinimapEnabled(false, false);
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
        table: {
          hasWrap: !!tbl, tsv: tableTsv, md: tableMd, layout: tableLayout, resize: tableResize,
          toolbarAligned: Math.abs(copyBarRight - tableRight) <= 1,
        },
        section: { md: secMd, anchorId: h2?.id || '', foldedCount: secHiddenCount },
        rightPanel: { tocItems, mmDupIds, mmInert, mmClearedWhenHidden, minimapPref: [minimapPref, savedMinimapPref()] },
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
          phase: 'change', changes, stats, domMs, totalMs, stages: changeStages(timing, doneAt),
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

// MDV_SELFTEST와 MDV_P2_CASE를 지정한 디버그 실행에서만 호출된다.
const P2SelfTest = (() => {
  let started = false;
  async function run(test) {
    if (started) return;
    started = true;
    const report = data => invoke('debug_report',{report:data});
    try {
      const d = state.doc;
      if (test === 'block') {
        // 블록 편집 시험은 라이브 프리뷰 시제품을 끄고 실행한다.
        if (typeof LivePreview !== 'undefined') LivePreview.setSession(false);
        await report({test, ok:await blockCase(d), text:Editing.value(d), status:$('#status').textContent});
        return;
      }
      if (test === 'edit_entry') {
        await editEntryCase();
        await splitResizeCase();
        await report({test, ok:true});
        return;
      }
      await Editing.toggle();
      if (!Editor.isCM()) throw Error('CodeMirror를 불러오지 못했습니다');
      const original = Editor.getValue();
      let ok = false;
      if (test === 'roundtrip') {
        ok = await Editing.save();
      } else if (test === 'encoding') {
        Editor.insertAtCursor('😀');
        const done = Editing.save();
        const dialog = $('#choiceDialog');
        await waitFor(() => dialog.open);
        const message = $('#choiceDetail').textContent;
        const choices = [...$('#choiceButtons').children].map(b => b.textContent);
        dialog.close('');
        ok = !await done && message.includes('😀') && choices.includes('UTF-8로 변환해 저장') && Editor.getValue().includes('😀');
      } else if (test === 'late') {
        Editor.insertAtCursor('첫 편집');
        const saved = Editing.save();
        Editor.insertAtCursor('추가 입력');
        ok = await saved && d.savedRev < d.rev && $('#saveState').textContent === '미저장' && Editor.getValue().includes('추가 입력');
      } else if (test === 'switch') {
        Editor.insertAtCursor('첫 편집');
        const text = Editor.getValue();
        const result = await invoke('save_doc',{docId:d.docId,rev:d.rev,text,baseHash:d.diskHash});
        // A 응답을 보류한 채 B를 새 탭에서 열고, 늦은 저장이 A만 갱신하는지 확인한다.
        await openInRoot('B.md');
        const b = state.doc;
        if (!Editing.isEditing()) await Editing.toggle();
        Editor.insertAtCursor('B 편집');
        Editing.applySaved(d,result,text);
        ok = b !== d && b.name === 'B.md' && Tabs.contains(d) && !$('#choiceDialog').open
          && d.savedRev === result.rev && d.diskHash === result.diskHash
          && b.savedRev === 0 && $('#saveState').textContent === '미저장' && Editor.getValue().includes('B 편집');
      } else if (['conflict','readonly','locked'].includes(test)) {
        Editor.insertAtCursor('편집본');
        ok = !await Editing.save() && Editor.getValue().includes('편집본') && d.rev > d.savedRev;
        if (test === 'conflict') ok = ok && !!d.conflict;
      } else if (test === 'keepformat') {
        // 편집 중 외부 프로그램이 UTF-16·CRLF로 다시 저장 → "내 변경 유지" → 저장해도 UTF-8·LF 유지
        Editor.insertAtCursor('편집본 ');
        await new Promise(resolve => setTimeout(resolve,400));      // mark_edited 전달 대기
        await report({phase:'checkpoint'});                           // 시험 스크립트가 외부 파일을 바꾼다
        await waitFor(() => !!d.conflict);
        $('#saveError button').click();
        await waitFor(() => $('#choiceDialog').open);
        $('#choiceDialog').close('keepMine');
        await waitFor(() => !d.conflict);
        const kept = {...d.textInfo};
        const saving = Editing.save();
        await waitFor(() => $('#choiceDialog').open);                // "외부 변경을 덮어쓸까요?"
        $('#choiceDialog').close('yes');
        ok = await saving && kept.encoding === 'UTF-8' && kept.eol === 'LF' && !kept.readOnly;
      } else if (test === 'keepformat_same_text') {
        // A6+ ②: 정규화 텍스트는 같고 형식(BOM+CRLF)만 다른 외부 파일 → "내 변경 유지" → 저장 시 실제 디스크를 UTF-8 LF로 덮어씀
        Editor.insertAtCursor('x');
        await new Promise(resolve => setTimeout(resolve,300));
        // 텍스트를 다시 원래대로 되돌려 정규화 텍스트가 외부 파일과 완전히 같아지게 함 (rev > savedRev 유지)
        Editor.setValue(original);
        await new Promise(resolve => setTimeout(resolve,250));
        await report({phase:'checkpoint_same_text'});
        await waitFor(() => !!d.conflict);
        $('#saveError button').click();
        await waitFor(() => $('#choiceDialog').open);
        $('#choiceDialog').close('keepMine');
        await waitFor(() => !d.conflict);
        const saving = Editing.save();
        await waitFor(() => $('#choiceDialog').open);                // "외부 변경을 덮어쓸까요?"
        $('#choiceDialog').close('yes');
        const savedOk = await saving;
        const barText = $('#statusbar').textContent || '';
        ok = savedOk && d.textInfo.encoding === 'UTF-8' && !d.textInfo.bom && d.textInfo.eol === 'LF'
          && barText.includes('UTF-8') && !barText.includes('BOM') && barText.includes('LF');
      } else if (test === 'dirty_delete_recreate') {
        // A6+ ②: Dirty 문서 삭제(Missing 배너) → 재생성 → Missing 해제 + 충돌 해결 + 저장 가능
        Editor.insertAtCursor('미저장 ');
        await new Promise(resolve => setTimeout(resolve,350));
        await report({phase:'checkpoint_delete'});
        await waitFor(() => state.missing === true);
        const sawMissingBanner = ($('#docBanners').textContent || '').includes('삭제되었거나');
        await report({phase:'checkpoint_recreate'});
        await waitFor(() => !state.missing && !!d.conflict);
        const bannerCleared = !($('#docBanners').textContent || '').includes('삭제되었거나');
        $('#saveError button').click();
        await waitFor(() => $('#choiceDialog').open);
        $('#choiceDialog').close('keepMine');
        await waitFor(() => !d.conflict);
        const saving = Editing.save();
        await waitFor(() => $('#choiceDialog').open);
        $('#choiceDialog').close('yes');
        const savedOk = await saving;
        ok = sawMissingBanner && bannerCleared && !state.missing && savedOk
          && $('#saveState').textContent === '저장됨'
          && Editor.getValue().includes('미저장 ');
      } else if (test === 'paste') {
        await Promise.all([Editing.pasteAtCursor(),Editing.pasteAtCursor()]);
        const links = Editor.getValue().match(/!\[이미지\]\(\.\/assets\/[^)]+\)/g) || [];
        ok = links.length === 2 && new Set(links).size === 2;
      } else throw Error('알 수 없는 시험');
      await report({test,ok,original,text:state.doc && Editing.value(state.doc),status:$('#status').textContent});
    } catch(e) { await report({test,ok:false,error:errText(e)}); }
  }
  async function editEntryCase() {
    await waitFor(() => $('#docBody table td'), '읽기 화면이 준비되지 않았습니다');
    await Editor.load();
    for (const live of [false, true]) {
      LivePreview.setSession(live);
      for (const selector of ['#docBody > p[data-sourcepos]', '#docBody table td']) {
        $(selector).dispatchEvent(new MouseEvent('dblclick', {bubbles:true, button:0}));
        await Editing.exclusive(() => {});
        if (Editing.isEditing() || $('.block-editor, #docBody .structured-value-input')) {
          throw Error('본문을 더블클릭해 편집이 열렸습니다');
        }
      }
    }
    $('#btnEdit').click();
    await waitFor(() => Editing.isEditing() && Editor.isCM(), '편집 버튼으로 라이브 프리뷰가 열리지 않았습니다');
    $('#btnRead').click();
    await waitFor(() => !Editing.isEditing(), '읽기 버튼으로 돌아오지 못했습니다');
    const mac = state.platform === 'macos';
    $('#content').dispatchEvent(new KeyboardEvent('keydown', {
      key:'e', bubbles:true, cancelable:true, metaKey:mac, ctrlKey:!mac,
    }));
    await waitFor(() => Editing.isEditing() && Editor.isCM(), '단축키로 라이브 프리뷰가 열리지 않았습니다');
  }

  async function splitResizeCase() {
    const layout = $('#layout'), handle = $('#splitResize'), key = 'mdv.editSplitWidth';
    const savedWidth = localStorage.getItem(key);
    const layoutWidth = layout.style.width;
    const wasSplit = Editing.isSplitRequested();
    const press = (key) => handle.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}));
    const width = () => {
      const source = $('#sourcePane').offsetWidth;
      return Math.round(source * 100 / (source + $('#content').offsetWidth));
    };
    try {
      layout.style.width = '1200px';
      Editing.setSplitRequested(true, false);
      await waitFor(() => !handle.hidden, '분할 경계가 표시되지 않았습니다');
      press('Home');
      if (width() !== 30) throw Error('분할 원문 최소 너비가 30%가 아닙니다');
      press('End');
      press('ArrowLeft');
      if (width() !== 66 || localStorage.getItem(key) !== '66') throw Error('분할 너비를 조절하거나 저장하지 못했습니다');
      layout.style.width = '700px';
      await waitFor(() => handle.hidden && !$('#content').offsetWidth, '좁은 창에서 원문 단독으로 전환되지 않았습니다');
      layout.style.width = '1200px';
      await waitFor(() => !handle.hidden && width() === 66, '분할 너비가 복원되지 않았습니다');
    } finally {
      layout.style.width = layoutWidth;
      Editing.setSplitRequested(wasSplit, false);
      if (savedWidth === null) localStorage.removeItem(key);
      else localStorage.setItem(key, savedWidth);
    }
  }

  // 읽기 화면에서 F2로 문단을 고치고, Rust 렌더링 반영 뒤 저장한다(§3.3).
  async function blockCase(d) {
    await waitFor(() => $('#docBody > p[data-sourcepos]'), '본문이 렌더링되지 않았습니다');
    const content = $('#content');
    content.focus();
    content.dispatchEvent(new KeyboardEvent('keydown', {key:'F2', bubbles:true, cancelable:true}));
    await waitFor(() => document.activeElement?.closest('.block-editor'), '블록 편집기가 열리지 않았습니다');
    document.execCommand('insertText', false, '블록 ');
    // 편집기는 DOM 입력을 비동기로 읽으므로 문서 버퍼에 들어올 때까지 기다린다.
    await waitFor(() => Editing.value(d).includes('블록 첫 문단'), '블록 입력이 문서 원문에 반영되지 않았습니다');
    const buffered = Editing.dirty(d) && $('#docBody > p[data-sourcepos]').hidden;
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
    await waitFor(() => !d.needsPreview && $('#docBody > p[data-sourcepos]')?.textContent.includes('블록 첫 문단'),
      '블록 수정 뒤 본문이 다시 렌더링되지 않았습니다');
    return buffered && await Editing.save() && !Editing.isEditing();
  }
  async function waitFor(condition, message = '선택 대화상자가 열리지 않았습니다') {
    for (let i=0;i<200;i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve,25));
    }
    throw Error(message);
  }
  return {run};
})();

// 디버그 앱에서 실제 IPC와 CM6 상태 교체를 함께 확인한다.
async function reportTabSelftest() {
  const [a, b] = Tabs.all();
  const undo = () => $('#editor .cm-content')?.dispatchEvent(new KeyboardEvent('keydown', {
    key:'z', code:'KeyZ', ctrlKey:state.platform !== 'macos', metaKey:state.platform === 'macos',
    bubbles:true, cancelable:true,
  }));
  if (state.p11Case === 'restore') {
    const checks = {restoredOrder:a?.name === 'a.md' && b?.name === 'b.md', restoredActive:!!b && state.doc === b};
    await T.event.emitTo('main', 'menu://action', 'close-tab');
    for (let i = 0; i < 40 && state.doc !== a; i++) await new Promise(resolve => setTimeout(resolve, 25));
    checks.nativeCloseTab = !!a && state.doc === a && Tabs.all().length === 1;
    await invoke('debug_report', {report:{phase:'p11', checks}});
    return;
  }
  if (state.p11Case === 'saved-tab') {
    const documents = Tabs.all();
    const checks = {savedTabUndo:false};
    try {
      if (documents.length !== 9) throw new Error('시험 탭 아홉 개를 열지 못했습니다');
      await Tabs.activate(a);
      await Editing.toggle();
      const original = Editor.getValue();
      Editor.insertAtCursor('\n저장 후 실행 취소', original.length);
      if (!await Editing.save() || Editing.dirty(a)) throw new Error('시험 탭을 저장하지 못했습니다');
      for (const tab of documents.slice(1)) await Tabs.activate(tab);
      await Tabs.activate(a);
      const savedText = Editor.getValue();
      undo();
      checks.savedTabUndo = Editing.isEditing() && savedText.endsWith('저장 후 실행 취소') && Editor.getValue() === original;
    } catch (err) {
      await invoke('debug_report', {report:{phase:'p11', checks, error:errText(err)}});
      return;
    }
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
    await new Promise(resolve => setTimeout(resolve, 240));
    checks.sourceOnlyDeferred = a.needsPreview && !$('#docBody').textContent.includes('P11 임시 편집');
    await Editing.toggle();
    checks.readAfterEdit = $('#docBody').textContent.includes('P11 임시 편집');
    await Editing.toggle();
    await Tabs.activate(b);
    checks.otherTabClean = !Editing.dirty(b) && !Editing.isEditing();
    await Tabs.activate(a);
    checks.draft = Editing.isEditing() && Editor.getValue().endsWith('P11 임시 편집');
    checks.draftPreview = $('#docBody').textContent.includes('P11 임시 편집');
    if ($('#editor .cm-content')) {
      undo();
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
