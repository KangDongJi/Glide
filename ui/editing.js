// 문서 세션별 편집, 미리보기, 저장과 전환 확인 (SPEC §2.7, §3.3, §6).
'use strict';
const Editing = (() => {
  let defaultSync = true;
  try { defaultSync = localStorage.getItem('mdv.syncScroll') !== 'off'; } catch {}
  let inlineEditEnabled = true;
  try { inlineEditEnabled = localStorage.getItem('mdv.inlineEdit') !== 'off'; } catch {}
  let mounted = false, visible = false, sync = defaultSync, scrollOwner = null;
  let inline = null, inlineRequest = 0;
  let previewTimer, structureTimer, navigating = Promise.resolve(), modalQueue = Promise.resolve();
  const live = () => typeof LivePreview !== 'undefined' && LivePreview.enabled();

  function ask(title, detail, choices, filename = '') {
    const show = () => new Promise(resolve => {
      const dialog = $('#choiceDialog');
      $('#choiceTitle').textContent = title;
      $('#choiceDetail').textContent = detail;
      dialog.classList.toggle('close-confirmation', !!filename);
      dialog.setAttribute('role', filename ? 'alertdialog' : 'dialog');
      $('#choiceFile').hidden = !filename;
      $('#choiceFile span').textContent = filename;
      $('#choiceDescription').hidden = !filename;
      // 세 번째 값은 버튼 역할('primary'·'danger'). 지정이 없으면 첫 선택지를 주 버튼으로 둔다
      const anyRole = choices.some(c => c[2]);
      const buttons = choices.map(([value,label,role],i) => {
        const b = document.createElement('button');
        b.textContent = label;
        const r = anyRole ? role : (i === 0 ? 'primary' : '');
        if (r) b.className = r;
        b.onclick = () => dialog.close(value);
        return b;
      });
      $('#choiceButtons').replaceChildren(...buttons);
      dialog.returnValue = '';
      dialog.addEventListener('close', () => resolve(dialog.returnValue), {once:true});
      dialog.showModal();
      (filename ? buttons[0] : buttons.at(-1))?.focus();
    });
    modalQueue = modalQueue.then(show,show);
    return modalQueue;
  }

  function suspend() {
    const d = state.doc;
    if (!d) return;
    d.editorState = mounted ? Editor.snapshot() : d.editorState;
    if (d.needsPreview) {
      d.html = null;
      d.frontmatter = null;
    }
    if (!live() || (!d.missing && !d.textInfo.readOnly)) d.editVisible = visible;
    d.scrollSync = sync;
  }

  function adopt(d, restore = false) {
    const inheritMode = visible;
    inlineRequest++;
    StructuredEdit.cancel();
    closeInline(false);
    suspend();
    clearTimeout(previewTimer);
    clearTimeout(structureTimer);
    if (!d) Editor.dispose();
    mounted = false;
    scrollOwner = null;
    closeFind(false);
    state.doc = d;
    // 라이브 이미지 위젯이 만들어지기 전에 활성 문서의 주소 정책을 적용한다.
    state.remoteImagesAllowed = !!d?.remoteAllowed;
    state.remoteBase = d?.remoteBase ?? null;
    renderSaveError();
    if (d && !restore) Object.assign(d,{rev:0,savedRev:0,version:0,baseText:d.text,previewText:d.text,conflict:null,confirmOverwrite:false});
    // 기존 디버그 보고서는 읽기 화면에서 시작해 직접 모드를 전환한다.
    const defaultMode = (live() && !state.selftest) || (!restore && inheritMode);
    visible = !!d && !d.textInfo.readOnly && (!live() || !d.missing) &&
      (restore ? d.editVisible ?? defaultMode : defaultMode);
    sync = d?.scrollSync ?? defaultSync;
    $('#btnSync').setAttribute('aria-pressed', String(sync));
    if (visible) syncMode(d, true).catch(e => { if (state.doc === d) setStatus(errText(e)); });
    display();
  }
  function display() {
    const d = state.doc;
    $('#sourcePane').hidden = $('#editor').hidden = !visible;
    $('#layout').classList.toggle('editing',visible);
    syncSplit();
    closeFind(false);
    // 읽기·편집 중 현재 모드를 표시한다.
    $('#btnRead').setAttribute('aria-pressed', String(!visible));
    $('#btnEdit').setAttribute('aria-pressed', String(visible));
    updateModeButtons();
    if (visible && !mounted) { Editor.setValue(d.text, d.editorState); mounted = true; }
    if (!visible && d?._bodyDeferred && typeof ensureDocBodyRendered === 'function') ensureDocBodyRendered();
    $('#formatTools').hidden = !visible || !Editor.isCM();
    Enhance.syncRightPanel();
    invoke('set_native_menu_state', { hasDoc: !!d, editEnabled: !$('#btnEdit').disabled, editing: visible })
      .catch((err) => console.warn(errText(err)));
    refresh();
  }
  function updateModeButtons() {
    const d = state.doc;
    const readBtn = $('#btnRead'), editBtn = $('#btnEdit');
    const readLabel = live() ? '읽기' : '미리보기';
    const editLabel = live() ? '편집' : 'Markdown 편집';
    readBtn.title = readLabel;
    readBtn.setAttribute('aria-label', readLabel);
    editBtn.setAttribute('aria-label', editLabel);
    readBtn.disabled = !d;
    // UTF-16은 "UTF-8로 변환해 편집"으로 들어갈 수 있으므로 비활성화하지 않는다 (SPEC §6.3)
    const utf16 = ['UTF-16LE','UTF-16BE'].includes(d?.textInfo?.encoding);
    const locked = !!d?.textInfo?.readOnly && !utf16;
    editBtn.disabled = !d || locked || (live() && !!d.missing);
    editBtn.title = live() && d?.missing ? '파일 없음' : d?.textInfo?.readOnly
      ? (utf16 ? 'UTF-16 문서: UTF-8로 변환한 뒤 편집합니다' : `읽기 전용 문서라 편집할 수 없습니다: ${d.textInfo.readOnly}`)
      : `${editLabel} (${shortcutLabel('E')})`;
  }
  function syncAvailability() {
    const d = state.doc;
    if (!d || !live()) return;
    if (visible && (d.missing || d.textInfo.readOnly)) {
      const line = Editor.getTopLine();
      visible = false;
      syncMode(d, false).catch(e => { if (state.doc === d) setStatus(errText(e)); });
      display();
      return {line, ratio:0, atTop:line === 1};
    }
    const editBtn = $('#btnEdit');
    const wasDisabled = editBtn.disabled;
    updateModeButtons();
    if (editBtn.disabled !== wasDisabled) {
      invoke('set_native_menu_state', {hasDoc:true, editEnabled:!editBtn.disabled, editing:visible})
        .catch(err => console.warn(errText(err)));
    }
  }
  function viewAnchor() {
    if (!live() || !visible || $('#layout').classList.contains('split-edit')) return Viewer.captureAnchor();
    const line = Editor.getTopLine();
    return {line, ratio:0, atTop:Editor.scrollElement().scrollTop === 0};
  }
  function dirty(d) { return d.rev !== d.savedRev; }
  function value(d) { return mounted && state.doc === d ? Editor.getValue() : Editor.snapshotText(d.editorState, d.text); }
  function open(d) { return state.doc === d || Tabs.contains(d); }
  function refresh() {
    const d = state.doc;
    $('#btnConflict').hidden = !d?.conflict;
    const saveState = $('#saveState');
    const label = !d ? '' : d.saving ? '저장 중' : d.conflict ? '외부 변경 충돌' : d.saveError ? '저장 실패' :
      dirty(d) || d.confirmOverwrite ? '미저장' : d.savedHere ? '저장됨' : visible ? '편집 중' : d.diskHash && !state.missing ? '저장됨' : '';
    if (saveState.textContent !== label) saveState.textContent = label;
    saveState.classList.toggle('failed', !!(d?.saveError || d?.conflict));
    saveState.classList.toggle('dirty', label === '미저장');
    $('#modeTools').hidden = !d;
    $('#saveShortcut').hidden = label !== '미저장' && label !== '저장 실패';
    $('#saveShortcut').textContent = shortcutLabel('S');
    $('#saveShortcut').title = `저장 (${shortcutLabel('S')})`;
    $('#btnLinks').disabled = !d;
    $('#btnLinks').hidden = !d;
    if (d) {
      $('#docCrumb').textContent = (d.rel || d.name).split('/').join(' / ');
      $('#docCrumb').hidden = false;
      document.title = `${d.name} — ${APP_NAME}`;
    }
    renderSaveError();
    if (typeof AgentTools !== 'undefined') AgentTools.refresh();
    Tabs.render();
  }
  function syncMode(d, editing) {
    const task = (d.modeUpdate ?? Promise.resolve()).catch(() => {}).then(
      () => invoke('mark_edited', {docId:d.docId, rev:d.rev, editing})
    );
    d.modeUpdate = task;
    return task;
  }
  async function toggle() {
    const d = state.doc;
    if (!d || d.modeChanging) return;
    d.modeChanging = true;
    try {
      inlineRequest++;
      closeInline(false);
      if (typeof AgentTools !== 'undefined') AgentTools.refresh();
      if (d.taskToggle) await d.taskToggle;
      if (state.doc !== d || (!visible && live() && d.missing)) return;
      if (!visible && d.textInfo.readOnly) {
        if (!['UTF-16LE','UTF-16BE'].includes(d.textInfo.encoding)) { setStatus(d.textInfo.readOnly); return; }
        if (await ask('UTF-8로 변환해 편집', '이 파일을 UTF-8로 저장한 뒤 편집합니다.', [['yes','변환'],['','취소']]) !== 'yes') return;
        if (!await save(false,{utf8:true,eol:null}) || state.doc !== d) return;
      }
      if (!visible) await Editor.load();
      if (state.doc !== d) return;
      const next = !visible;
      const line = visible && mounted ? Editor.getTopLine() : Viewer.captureAnchor()?.line;
      await syncMode(d, next);
      if (state.doc !== d || (next && (d.textInfo.readOnly || (live() && d.missing)))) return;
      if (!next && !await ensurePreview(d)) return;
      visible = next;
      d.editVisible = next;
      display();
      if (visible) {
        if (line) Editor.revealLine(line);
        Editor.focus();
      } else if (line) {
        const block = Viewer.blockAtOrAfter(line);
        if (block) Viewer.scrollToBlock(block, 0);
      }
    } finally {
      d.modeChanging = false;
      if (typeof AgentTools !== 'undefined') AgentTools.refresh();
    }
  }
  function changeMode() {
    return exclusive(toggle).then(() => { if (visible) Editor.focus(); });
  }
  let splitRequested = false;
  try { splitRequested = localStorage.getItem('mdv.editSplit') === 'split'; } catch {}
  function setSplitRequested(on, persist = true) {
    splitRequested = !!on;
    if (persist) {
      try { localStorage.setItem('mdv.editSplit', splitRequested ? 'split' : 'source'); } catch {}
      if (typeof P4 !== 'undefined') P4.saveSession({ editSplit: splitRequested });
    }
    syncSplit();
  }
  function setSync(on, persist = true) {
    defaultSync = sync = !!on;
    if (state.doc) state.doc.scrollSync = sync;
    $('#btnSync')?.setAttribute('aria-pressed', String(sync));
    if (persist) {
      try { localStorage.setItem('mdv.syncScroll', sync ? 'on' : 'off'); } catch {}
      if (typeof P4 !== 'undefined') P4.saveSession({ syncScroll: sync });
    }
  }
  function setInlineEditEnabled(on, persist = true) {
    inlineEditEnabled = !!on;
    if (persist) {
      try { localStorage.setItem('mdv.inlineEdit', inlineEditEnabled ? 'on' : 'off'); } catch {}
      if (typeof P4 !== 'undefined') P4.saveSession({ inlineEdit: inlineEditEnabled });
    }
    if (!inlineEditEnabled) {
      StructuredEdit.cancel();
      if (inline) closeInline(true);
    }
  }
  function syncSplit() {
    const layout = $('#layout');
    const dockedWidth = layout.classList.contains('compact-side') ? 0 : $('#sidebar').offsetWidth;
    const split = visible && splitRequested && layout.clientWidth - dockedWidth >= 780;
    if (layout.classList.contains('split-edit') !== split) {
      layout.classList.toggle('split-edit', split);
      if (split && state.doc?._bodyDeferred && typeof ensureDocBodyRendered === 'function') ensureDocBodyRendered();
      if (split && state.doc?.needsPreview) void ensurePreview(state.doc);
      Enhance.syncRightPanel();
    }
    const info = visible && !split ? $('#sourceDocInfo') : $('#doc');
    if ($('#docCrumb').parentNode !== info) info.prepend($('#docCrumb'), $('#saveError'));
    $('#btnSync').hidden = !split;
    if (visible && !split && $('#content').contains(document.activeElement)) Editor.focus();
  }
  async function toggleSplit() {
    if (!visible) {
      await changeMode();
      if (!visible) return;
      setSplitRequested(true, true);
    } else setSplitRequested(!splitRequested, true);
  }

  // 블록 편집을 마치고 원래 블록을 다시 보이며, 바뀐 내용은 Rust 렌더링으로 갱신한다(§3.3).
  function closeInline(render = true) {
    const current = inline;
    if (!current) return true;
    inline = null;
    const {d, element, host, block, wasHidden} = current;
    const content = $('#content');
    const top = host.getBoundingClientRect().top;
    const focused = host.contains(document.activeElement);
    block.dispose();
    host.remove();
    element.hidden = wasHidden;
    if (d !== state.doc) return true;
    if (element.isConnected && !wasHidden) content.scrollTop += element.getBoundingClientRect().top - top;
    if (focused) content.focus({preventScroll:true});
    if (!visible) syncMode(d, false).catch(e => setStatus(errText(e)));
    Enhance.syncRightPanel();
    // 바로 이어서 연 속성·셀 입력란을 지우지 않도록 입력이 끝난 뒤 다시 그린다.
    if (render && d.needsPreview) scheduleStructuredPreview(d);
    return true;
  }

  // 코드 카드의 언어·복사 버튼과 줄 번호처럼 원문에 없는 글자는 빼고 커서 앞 글자 수를 센다.
  function inlineCaret(block, x, y) {
    const point = document.caretPositionFromPoint?.(x, y);
    const fallback = point ? null : document.caretRangeFromPoint?.(x, y);
    const node = point?.offsetNode ?? fallback?.startContainer;
    const offset = point?.offset ?? fallback?.startOffset;
    if (!node || !block?.contains(node)) return null;
    const caret = document.createRange();
    caret.setStart(node, offset);
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let text = '', at = 0;
    for (let item = walker.nextNode(); item; item = walker.nextNode()) {
      if (item.parentElement.closest('.blk-bar, button, .markdown-alert-title, [aria-hidden="true"]')) continue;
      if (item === node) at = text.length + offset;
      else if (caret.comparePoint(item, item.length) < 0) at = text.length + item.length;
      text += item.data;
    }
    return {text, offset:at};
  }

  // 렌더링된 글자 위치를 원문에 차례로 맞춰 커서 위치를 찾는다. 서식 기호와 링크 주소는 건너뛴다.
  function sourceOffset(source, caret) {
    if (!caret) return 0;
    const target = caret.text.slice(0, caret.offset).replace(/\s+/g, '');
    if (!target) return 0;
    let matched = 0;
    for (let i = 0; i < source.length; i++) {
      if (/\s/.test(source[i]) || source[i] !== target[matched]) continue;
      if (++matched === target.length) return i + 1;
    }
    return source.length;
  }

  function blockLines(element) {
    const first = Viewer.startLine(element);
    const last = Number.parseInt(element.dataset.sourcepos.split('-')[1], 10);
    return {first, last:Math.max(first, last || first)};
  }

  // 편집할 요소를 돌려준다. 기다리는 동안 본문을 다시 그렸으면 누른 위치의 새 요소를 찾는다.
  async function prepareBlockEdit(d, element, point = null, selector = '#docBody > [data-sourcepos]') {
    if (!d || !element?.isConnected || visible || inline || d.textInfo.readOnly || state.missing || d.modeChanging ||
        StructuredEdit.busy()) return null;
    const request = ++inlineRequest, version = d.version;
    if (d.taskToggle) await d.taskToggle;
    await Editor.load();
    // 렌더링이 원문보다 늦으면 data-sourcepos 줄 번호를 믿을 수 없다.
    if (d.needsPreview && !await ensurePreview(d)) return null;
    if (!element.isConnected && point) {
      element = document.elementFromPoint(point.x, point.y)?.closest(selector) ?? null;
      if (element && !$('#docBody').contains(element)) element = null;
    }
    if (state.doc !== d || request !== inlineRequest || visible || inline || d.textInfo.readOnly || state.missing ||
        d.version !== version || d.needsPreview || !element?.isConnected || StructuredEdit.busy()) return null;
    if (!mounted) { Editor.setValue(d.text, d.editorState); mounted = true; }
    if (!Editor.isCM()) { setStatus('블록 편집기를 불러오지 못했습니다'); return null; }
    return element;
  }

  async function openInline(target, caret = null, point = null) {
    const d = state.doc;
    try {
      const element = await prepareBlockEdit(d, target, point);
      if (!element) return;
      if (element !== target) caret = point && inlineCaret(element, point.x, point.y);
      const {first, last} = blockLines(element);
      const range = Editor.lineRange(first, last);
      if (!range) return;
      const host = document.createElement('div');
      host.className = 'block-editor';
      if (/^ {0,3}(?:```|~~~|\$\$)/.test(range.text)) host.classList.add('block-editor-code');
      const top = element.getBoundingClientRect().top;
      element.before(host);
      let block;
      block = Editor.openBlock(host, range, sourceOffset(range.text, caret), {onMismatch:() => queueMicrotask(() => {
        if (inline?.block !== block) return;
        setStatus('문서 원문이 바뀌어 블록 편집을 마쳤습니다');
        closeInline();
      })});
      if (!block) {
        host.remove();
        setStatus('블록 편집기를 열지 못했습니다');
        return;
      }
      inline = {d, element, host, block, first, wasHidden:element.hidden};
      element.hidden = true;
      $('#content').scrollTop += host.getBoundingClientRect().top - top;
      block.view.focus();
      syncMode(d, true).catch(e => setStatus(errText(e)));
      Enhance.syncRightPanel();
    } catch (e) {
      if (state.doc === d) {
        closeInline(false);
        setStatus(errText(e));
      }
    }
  }

  // 표 셀은 블록 편집기를 열지 않고 해당 셀의 한 줄 값만 바꾼다(§4.6).
  async function editCell(target, point) {
    const d = state.doc;
    const cell = await prepareBlockEdit(d, target, point, 'td,th');
    const element = cell?.closest('#docBody > [data-sourcepos]');
    if (!element) return;
    const {first, last} = blockLines(element);
    const row = cell.parentElement.rowIndex, col = cell.cellIndex;
    const locate = () => {
      const range = Editor.lineRange(first, last);
      return range && StructuredEdit.tableCell(range.text, range.from, row, col);
    };
    const item = locate();
    if (!item) { void openInline(element, null, point); return; }
    StructuredEdit.openField(cell, {value:item.source.replace(/\\\|/g, '|'), label:`${row + 1}행 ${col + 1}열 편집`,
      commit(next) {
        const fresh = state.doc === d && locate();
        if (!fresh || fresh.from !== item.from || fresh.source !== item.source) {
          setStatus('표가 변경되었습니다. 셀을 다시 선택하세요');
          return false;
        }
        if (!Editor.applyProperty(fresh, StructuredEdit.tableValue(fresh, next), 'input.structure.table')) {
          setStatus('표 셀을 수정하지 못했습니다');
          return false;
        }
        if (cell.isConnected) cell.textContent = next;
        return true;
      }});
  }

  function editViewerDblclick(e) {
    if (!inlineEditEnabled || visible || inline || e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey ||
        e.target.closest('a,button,input,textarea,select,summary,.sec-tools,.blk-actions,.table-bar,.git-marker,.structured-value-input')) return;
    const block = e.target.closest('#docBody > [data-sourcepos]');
    if (!block) return;
    const point = e.clientX || e.clientY ? {x:e.clientX, y:e.clientY} : null;
    const caret = point && inlineCaret(block, point.x, point.y);
    const cell = e.target.closest('td,th');
    document.getSelection()?.removeAllRanges();
    if (live()) { void openLive(block, caret, cell); return; }
    if (cell && block.contains(cell)) void editCell(cell, point);
    else void openInline(block, caret, point);
  }

  // 읽기 화면을 더블클릭하면 같은 자리에 커서를 둔 채 라이브 편집 화면으로 들어간다.
  async function openLive(block, caret, cell) {
    const {first, last} = blockLines(block);
    const row = cell?.parentElement.rowIndex, col = cell?.cellIndex;
    await changeMode();
    if (!visible) return;
    const range = Editor.lineRange(first, last);
    if (!range) return;
    Editor.revealLine(first);
    Editor.select(range.from + sourceOffset(range.text, caret), range.from + sourceOffset(range.text, caret));
    Editor.focus();
    if (row >= 0 && col >= 0) Editor.editTableCell(first, row, col);
  }

  function blockKey(e) {
    const key = e.key.toLowerCase();
    if (e.key === 'Escape' || (mod(e) && e.key === 'Enter')) {
      if (closeInline()) $('#content').focus({preventScroll:true});
    } else if (mod(e) && !e.altKey && !e.shiftKey && (key === 'b' || key === 'i')) {
      if (!inline.block.format(key === 'b' ? 'bold' : 'italic')) setStatus('이 범위에는 서식을 적용할 수 없습니다');
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  async function editProperty(d, key, index, expected, next) {
    if (!inlineEditEnabled || d !== state.doc || d.textInfo.readOnly || state.missing) return false;
    closeInline(false);
    if (d.taskToggle) await d.taskToggle;
    await Editor.load();
    if (d !== state.doc || d.textInfo.readOnly || state.missing) return false;
    if (!mounted) { Editor.setValue(d.text, d.editorState); mounted = true; }
    const item = StructuredEdit.properties(value(d), d.frontmatter?.entries).get(key)?.[index];
    if (!item || item.source !== expected) { setStatus('문서 속성이 바뀌었습니다. 해당 값을 다시 선택하세요'); return false; }
    const insert = StructuredEdit.yamlValue(item, next);
    if (insert === null) { setStatus('기존 속성과 같은 자료형의 값을 입력하세요'); return false; }
    if (!Editor.applyProperty(item, insert)) { setStatus('문서 속성을 수정하지 못했습니다'); return false; }
    return true;
  }

  function applyFormat(kind) {
    if (!visible || !mounted || document.activeElement?.matches('.cm-lp-cell-input')) return;
    if (kind === 'link') {
      const d = state.doc, rev = d.rev;
      const dialog = $('#formatLinkDialog'), input = $('#formatLinkUrl');
      if (dialog.open) return;
      dialog.returnValue = '';
      input.value = '';
      dialog.addEventListener('close', () => {
        if (state.doc !== d || !visible) return;
        if (dialog.returnValue === 'insert' && d.rev === rev && !Editor.format(kind, input.value.trim())) {
          setStatus('한 줄의 텍스트를 선택하고 링크 주소를 입력하세요');
        }
        Editor.focus();
      }, {once:true});
      dialog.showModal();
      input.focus();
    } else if (!Editor.format(kind)) {
      setStatus('이 범위에는 서식을 적용할 수 없습니다');
      Editor.focus();
    }
  }
  function saveAs() { return exclusive(() => save(true)); }
  function changed(structured = false) {
    const d = state.doc;
    const wasDirty = dirty(d);
    d.rev++;
    if (d.rev === d.savedRev + 1 || d.saving) invoke('mark_edited',{docId:d.docId,rev:d.rev}).catch(e => setStatus(errText(e)));
    // 이미 미저장 상태이고 다른 상태 플래그가 바뀌지 않았으면 매 키 입력마다 탭 스트립·상태바 DOM을 재구성하지 않는다.
    if (!wasDirty || d.saving || d.saveError || d.conflict || d.confirmOverwrite || d.savedHere) refresh();
    d.needsPreview = true;
    if ($('#layout').classList.contains('split-edit')) schedulePreview(d);
    else if (structured && !visible) scheduleStructuredPreview(d);
    Enhance.refreshSourceMinimap();
    refreshFind('editor');
  }

  function scheduleStructuredPreview(d) {
    clearTimeout(structureTimer);
    structureTimer = setTimeout(async () => {
      if (state.doc !== d || visible || !d.needsPreview) return;
      if (StructuredEdit.busy() || (!await ensurePreview(d, true) && StructuredEdit.busy())) scheduleStructuredPreview(d);
    }, 120);
  }
  function schedulePreview(d) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if ($('#layout').classList.contains('split-edit')) void ensurePreview(d);
    }, 120);
  }

  async function renderRevision(d, keepField) {
    const rev = d.rev, version = d.version;
    const text = value(d);
    const result = await invoke('render_preview', {docId:d.docId, rev, text});
    if (state.doc !== d || result.docId !== d.docId || result.rev !== d.rev || version !== d.version) return;
    if (keepField && StructuredEdit.busy()) return false;
    Object.assign(d, {html:result.html, frontmatter:result.frontmatter, previewText:text, needsPreview:false});
    renderDoc({anchor:Viewer.captureAnchor(), lineMap:null});
  }

  async function ensurePreview(d, keepField = false) {
    try {
      while (d === state.doc && d.needsPreview) {
        d.rendering ??= renderRevision(d, keepField).finally(() => { d.rendering = null; });
        if (await d.rendering === false) return false;
      }
      return d === state.doc;
    } catch (e) {
      if (d === state.doc) setStatus(errText(e));
      return false;
    }
  }

  function applySaved(d, result, text) {
    if (!open(d) || result.docId !== d.docId || result.rev < d.savedRev) return;
    d.savedRev = result.rev;
    if (result.version >= d.version) {
      if (d !== state.doc && d.previewText !== text) {
        d.html = null;
        d.frontmatter = null;
      }
      d.version = result.version;
      d.diskHash = result.diskHash;
      d.textInfo = result.textInfo;
      if (result.modifiedAt !== undefined) d.modifiedAt = result.modifiedAt;
      d.baseText = text;
      d.text = text;
      d.confirmOverwrite = false;
      d.conflict = null;
    }
    if (state.doc === d) {
      refresh();
      renderStatusbar();
    } else Tabs.render();
  }

  function renderSaveError() {
    const slot = $('#saveError');
    const d = state.doc;
    const conflict = !!d?.conflict;
    const error = d?.saveError;
    const message = conflict ? '디스크의 문서가 바뀌었습니다. 적용할 내용을 선택하세요.' : error;
    slot.hidden = !message;
    if (!message) {
      delete slot.dataset.message;
      delete slot.dataset.kind;
      slot.replaceChildren();
      return;
    }
    const key = conflict ? 'conflict' : 'error';
    if (slot.dataset.kind === key && slot.dataset.message === message) return;
    slot.dataset.kind = key;
    slot.dataset.message = message;
    const current = slot.firstElementChild;
    if (current?.dataset.kind === key && current.querySelector('p').textContent === message) return;
    const alert = document.createElement('div');
    alert.className = 'doc-alert';
    alert.dataset.kind = key;
    const copy = document.createElement('div');
    copy.className = 'doc-alert-copy';
    const title = document.createElement('strong');
    title.textContent = conflict ? '외부 변경 충돌' : '저장 실패';
    const detail = document.createElement('p');
    detail.textContent = message;
    copy.append(noticeIcon(conflict ? '#i-alert' : '#i-error'), title, detail);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pill';
    button.textContent = conflict ? '충돌 해결' : '다시 저장';
    button.onclick = conflict ? () => exclusive(() => resolve(state.doc)) : () => save();
    alert.append(copy, button);
    slot.replaceChildren(alert);
  }

  function noticeIcon(id) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const use = document.createElementNS(ns, 'use');
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', id);
    svg.append(use);
    return svg;
  }

  async function store(d, job) {
    if (d.conflict && !job.as) { await resolve(d); return false; }
    if (d.confirmOverwrite && !job.as &&
      await ask('외부 변경을 덮어쓸까요?', d.name, [['yes','내 변경 저장'],['','취소']]) !== 'yes') return false;
    const {text,rev,as,options} = job;
    while (open(d)) {
      try {
        const args = {docId:d.docId,rev,text,baseHash:d.diskHash,options};
        const saved = await invoke(as ? 'save_doc_as' : 'save_doc',args);
        if (!open(d)) return false;
        if (as) {
          if (saved) await Tabs.savedAs(d, saved);
          else if (d === state.doc) setStatus('다른 작업 폴더에 저장했습니다');
        } else {
          d.savedHere = true;
          d.saveError = null;
          applySaved(d,saved,text);
          if (d === state.doc) {
            renderSaveError();
            if (typeof P5 !== 'undefined') P5.onDocSaved();
          }
        }
        return true;
      } catch (e) {
        if (!open(d)) return false;
        if (d !== state.doc) {
          d.saveError = errText(e);
          Tabs.render();
          return false;
        }
        if (e.code === 'Cancelled') return false;
        if (e.code === 'EncodingUnrepresentable') {
          if (await ask('원본 인코딩을 UTF-8로 바꿀까요?',e.message,[['yes','UTF-8로 변환해 저장'],['','취소']]) !== 'yes') return false;
          options.utf8 = true;
        } else if (e.code === 'MixedEol') {
          options.eol = await ask('혼합 개행을 통일합니다',d.name,[['LF','LF'],['CRLF','CRLF'],['','취소']]);
          if (!options.eol) return false;
        } else {
          d.saveError = errText(e);
          renderSaveError();
          if (e.code === 'ConflictDisk') {
            try {
              const disk = await inspect(d,'inspect');
              if (d === state.doc) { d.conflict = disk; refresh(); }
            } catch {}
          }
          return false;
        }
      }
    }
    return false;
  }
  function save(as = false, options = {utf8:false,eol:null}, d = state.doc) {
    if (!d) return Promise.resolve(false);
    // 저장 시점의 원문을 바로 잡아야 저장 중 입력이 다음 저장으로 남는다(§6.1).
    if (StructuredEdit.idle()) return saveDraft(as, options, d);
    return StructuredEdit.flush().then(ok => ok && saveDraft(as, options, d));
  }

  function saveDraft(as, options, d) {
    if (!open(d)) return Promise.resolve(false);
    if (d.taskToggle) return d.taskToggle.then(() => open(d) && save(as, options, d));
    const job = {rev:d.rev,text:value(d),as,options};
    const done = new Promise(resolve => job.finish = resolve);
    if (d.pendingSave) d.pendingSave.finish(false);
    d.pendingSave = job;
    if (!d.saving) {
      d.saving = (async () => {
        // Promise를 먼저 게시한 뒤 큐를 소비한다.
        await Promise.resolve();
        while (d.pendingSave) {
          const next = d.pendingSave;
          d.pendingSave = null;
          try { next.finish(await store(d,next)); }
          catch(e) {
            d.saveError = errText(e);
            if (d === state.doc) renderSaveError();
            next.finish(false);
          }
        }
        d.saving = null;
        if (d === state.doc) refresh();
        else Tabs.render();
      })();
      refresh();
    }
    return done;
  }

  function reloadFromDisk(d) {
    if (state.doc !== d || !mounted) return;
    const line = Editor.getTopLine();
    Editor.setValue(d.text);
    Editor.revealLine(line);
  }

  function applyTask(d, saved) {
    if (d !== state.doc || saved.docId !== d.docId || saved.version <= d.version || dirty(d)) return false;
    closeInline(false);
    const anchor = Viewer.captureAnchor();
    d.savedRev = ++d.rev;
    d.savedHere = true;
    d.saveError = null;
    renderSaveError();
    Object.assign(d, {
      version:saved.version, diskHash:saved.diskHash, html:saved.html, frontmatter:saved.frontmatter,
      needsPreview:false, text:saved.text, baseText:saved.text, previewText:saved.text, textInfo:saved.textInfo,
      modifiedAt:saved.modifiedAt ?? d.modifiedAt,
    });
    if (mounted) Editor.replaceValue(saved.text, {silent:true});
    renderDoc({anchor, lineMap:null});
    if (typeof P5 !== 'undefined') P5.onDocSaved();
    return true;
  }

  function restoreTimeline(d, text) {
    return exclusive(async () => {
      if (d !== state.doc || state.writing || d.textInfo.readOnly) return false;
      if (d.taskToggle) await d.taskToggle;
      if (d.saving) await d.saving;
      if (dirty(d) && await ask('변경 기록을 편집본에 적용할까요?', '현재 편집 내용을 바꿉니다.',
        [['restore','이 시점으로 되돌리기'],['','취소']]) !== 'restore') return false;
      if (d !== state.doc || state.writing || d.textInfo.readOnly) return false;
      if (state.missing) return store(d, {text, rev:d.rev, as:true, options:{utf8:false, eol:null}});
      if (!visible) await toggle();
      if (d !== state.doc || !visible || state.writing || d.textInfo.readOnly) return false;
      if (state.missing) return store(d, {text, rev:d.rev, as:true, options:{utf8:false, eol:null}});
      if (value(d) !== text) Editor.replaceValue(text);
      return true;
    }).then(restored => {
      if (restored && d === state.doc && visible) Editor.focus();
      return restored;
    });
  }

  function revealSource(line) {
    const d = state.doc;
    return exclusive(async () => {
      if (!d || d !== state.doc || d.textInfo.readOnly) return false;
      if (!visible) await toggle();
      if (d !== state.doc || !visible) return false;
      Editor.revealLine(line, true);
      return true;
    }).then(revealed => {
      if (revealed && d === state.doc && visible) Editor.focus();
      return revealed;
    });
  }

  function external(ch, synced = true) {
    const d = state.doc;
    if (!d || ch.docId !== d.docId || ch.version <= d.version) return false;
    d.version = ch.version;
    if (!synced || dirty(d) || d.saving || d.conflict || d.confirmOverwrite) {
      d.conflict = { version: ch.version, diskHash: ch.diskHash };
      d.modifiedAt = ch.modifiedAt ?? d.modifiedAt;
      renderStatusbar();
      refresh();
      return false;
    }
    closeInline(false);
    d.savedRev = ++d.rev;
    d.needsPreview = false;
    d.text = d.baseText = d.previewText = ch.text;
    if (mounted) {
      const line = Editor.getTopLine();
      Editor.setValue(ch.text);
      Editor.revealLine(ch.lineMap ? Viewer.mapLine(ch.lineMap,line).line : line);
    }
    if (ch.textInfo.readOnly && visible) {
      visible = false;
      syncMode(d, false).catch(e => { if (state.doc === d) setStatus(errText(e)); });
      display();
    }
    return true;
  }
  function inspect(d,choice) {
    return invoke('resolve_conflict',{docId:d.docId,rev:d.rev,choice,text:value(d),expected:d.conflict?.diskHash ?? null}).finally(() => {
      if (d === state.doc && typeof AgentTools !== 'undefined') AgentTools.refresh(true);
    });
  }
  async function resolve(d) {
    if (!d?.conflict) return;
    let detail = '디스크의 변경 내용과 편집 중인 내용이 다릅니다.';
    while (d === state.doc && d.conflict) {
      const reviewed = d.conflict;
      const choice = await ask('외부 변경 충돌',detail,[['keepMine','내 변경 유지','primary'],['takeDisk','내 편집 버리고 디스크 내용 사용','danger'],['showDiff','변경 비교'],['','취소']]);
      if (!choice || state.doc !== d) return;
      if (reviewed !== d.conflict) { detail = '선택하는 동안 디스크가 다시 바뀌었습니다.'; continue; }
      try {
        const reviewedRev = d.rev;
        const disk = await inspect(d,choice);
        if (state.doc !== d) return;
        if (choice === 'showDiff') { detail = disk.diff || '텍스트 차이가 없습니다.'; continue; }
        if (disk.version < d.version) continue;
        if (choice === 'takeDisk' && d.rev !== reviewedRev) {
          detail = '선택하는 동안 편집 내용이 바뀌었습니다.';
          continue;
        }
        d.version = disk.version;
        // textInfo는 Rust가 정한 저장 형식: takeDisk면 디스크본, keepMine이면 편집본 형식 그대로
        d.diskHash = disk.diskHash; d.baseText = disk.text; d.textInfo = disk.textInfo; d.conflict = null;
        d.confirmOverwrite = choice === 'keepMine';
        state.missing = false;
        renderBanners();
        if (choice === 'takeDisk') {
          closeInline(false);
          d.saveError = null;
          d.savedHere = false;
          renderSaveError();
          d.text = disk.text; d.previewText = disk.text; d.savedRev = d.rev;
          if (mounted) Editor.setValue(disk.text);
          if (d.textInfo.readOnly && visible) {
            visible = false;
            syncMode(d, false).catch(e => { if (state.doc === d) setStatus(errText(e)); });
            display();
          }
          d.needsPreview = true;
          await ensurePreview(d);
        } else if (!dirty(d)) { changed(); }
        refresh(); renderStatusbar();
        return;
      } catch(e) {
        detail = errText(e);
        if (e.code !== 'ConflictDisk') { setStatus(detail); return; }
        d.conflict = await inspect(d,'inspect');
      }
    }
  }

  function exclusive(action) {
    const run = async () => {
      const editor = $('#editor');
      editor.inert = true;
      try {
        if (!await StructuredEdit.flush()) return false;
        const pastes = state.doc?.pastes;
        if (pastes?.size) await Promise.allSettled([...pastes]);
        return await action();
      } finally { editor.inert = false; }
    };
    navigating = navigating.then(run, run).catch(e => setStatus(errText(e)));
    return navigating;
  }
  function pasteAtCursor(fallbackText = '') {
    const d = state.doc;
    d.pastes ??= new Set();
    const operation = paste(d, fallbackText);
    d.pastes.add(operation);
    return operation.finally(() => d.pastes.delete(operation));
  }
  async function paste(d, fallbackText) {
    const mark = Editor.bookmark();
    try {
      const result = await invoke('paste_image',{docId:d.docId,rev:d.rev,insertAt:mark.pos});
      if (d === state.doc && Editor.valid(mark) && result.docId === d.docId) Editor.insertAtCursor(result.markdown,mark.pos);
    } catch(e) {
      if (d === state.doc) {
        setStatus(errText(e));
        if (fallbackText && Editor.valid(mark)) Editor.insertAtCursor(fallbackText,mark.pos);
      }
    } finally { Editor.forget(mark); }
  }

  function scroll(fromEditor) {
    if (!visible || !sync || !$('#layout').classList.contains('split-edit') ||
        (fromEditor ? scrollOwner !== 'editor' : scrollOwner !== 'preview')) return;
    if (fromEditor) {
      const block = Viewer.blockAtOrAfter(Editor.getTopLine());
      if (block) Viewer.scrollToBlock(block,0);
    } else {
      Editor.revealLine(Viewer.captureAnchor()?.line || 1);
    }
  }
  async function init() {
    // CodeMirror 번들은 백그라운드로 병렬 선로드해 app_ready 및 첫 화면 표시를 차단하지 않는다.
    void Editor.load();
    Editor.init($('#editorInput'),changed,() => { Enhance.refreshSourceMinimap(); scroll(true); });
    for (const [selector, side] of [['#editor','editor'],['#content','preview']]) {
      for (const event of ['pointerdown','wheel','touchstart','focusin','keydown']) {
        $(selector).addEventListener(event,() => scrollOwner = side,{passive:true});
      }
    }
    let syncScrollRaf = 0;
    $('#content').addEventListener('scroll',() => {
      if (syncScrollRaf) return;
      syncScrollRaf = requestAnimationFrame(() => { syncScrollRaf = 0; scroll(false); });
    }, {passive:true});
    // 블록 밖을 누르면 블록 편집을 마친다. 대화상자와 찾기 막대는 제외한다.
    document.addEventListener('pointerdown', e => {
      if (inline && !inline.host.contains(e.target) && !e.target.closest('dialog,#findBar')) closeInline();
    }, true);
    $('#content').addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229 || modalOpen()) return;
      if (inline?.host.contains(e.target)) blockKey(e);
      else if (inlineEditEnabled && !live() && !visible && !inline && e.key === 'F2' && e.target === $('#content')) {
        e.preventDefault();
        void openInline(Viewer.blockAtOrAfter(Viewer.captureAnchor()?.line || 1));
      }
    }, true);
    $('#docBody').addEventListener('dblclick',e => {
      const block = e.target.closest('[data-sourcepos]');
      if (visible && block) Editor.revealLine(Viewer.startLine(block),true);
      else editViewerDblclick(e);
    });
    $('#btnEdit').onclick = () => { if (!visible) changeMode(); };
    $('#btnRead').onclick = () => {
      if (inline) void StructuredEdit.flush().then(ok => { if (ok) closeInline(); });
      else if (visible) changeMode();
    };
    $('#formatTools').addEventListener('mousedown', e => {
      if (e.button === 0 && e.target.closest('[data-format]')) e.preventDefault();
    });
    $('#formatTools').addEventListener('click', e => {
      const command = e.target.closest('[data-format]')?.dataset.format;
      if (command) applyFormat(command);
    });
    const splitObserver = new ResizeObserver(syncSplit);
    splitObserver.observe($('#layout'));
    splitObserver.observe($('#sidebar'));
    $('#btnConflict').onclick = () => {
      const action = $('#saveError button');
      if (action?.getClientRects().length) action.focus();
      else void exclusive(() => resolve(state.doc));
    };
    $('#btnSync').onclick = () => { sync = !sync; $('#btnSync').setAttribute('aria-pressed',String(sync)); };
    const onPaste = e => {
      if (e.target.matches?.('.cm-lp-cell-input')) return;
      if ((!visible && !inline) || !Array.from(e.clipboardData?.items || []).some(i => i.type.startsWith('image/'))) return;
      e.preventDefault(); e.stopPropagation();
      if (inline) { setStatus('이미지는 원문 편집에서 붙여넣을 수 있습니다'); return; }
      pasteAtCursor(e.clipboardData.getData('text/plain'));
    };
    $('#editor').addEventListener('paste', onPaste, true);
    $('#docBody').addEventListener('paste', onPaste, true);
    await T.window.getCurrentWindow().onCloseRequested(e => {
      e.preventDefault();
      exclusive(async () => {
        if (await Tabs.confirmAll(true)) await T.window.getCurrentWindow().destroy();
      });
    });
    initFind();
    document.addEventListener('keydown',e => {
      if (!mod(e) || e.altKey || modalOpen() || $('#editor').inert || e.isComposing || e.keyCode === 229) return;
      const key = e.key.toLowerCase();
      if (key === 'e' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); changeMode(); }
      if (key === 's') { e.preventDefault(); e.stopPropagation(); if (e.shiftKey) saveAs(); else save(); }
      if (key === 'y' && e.shiftKey && visible) { e.preventDefault(); e.stopPropagation(); sync = !sync; $('#btnSync').setAttribute('aria-pressed', String(sync)); }
    },true);
  }

  function clearFindHighlights() {
    if (typeof CSS !== 'undefined' && CSS.highlights) {
      CSS.highlights.delete('mdv-find');
      CSS.highlights.delete('mdv-find-current');
    }
  }

  let findInDocument;
  let closeFind = () => {};
  let refreshFind = () => {};
  function initFind() {
    let inEditor = false, index = -1, matches = [], limited = false;
    let returnFocus = null, fallbackRange = null;
    let worker = null, deadline = null, searchSeq = 0;
    const options = { caseSensitive: false, wholeWord: false, regexp: false };
    const bar = $('#findBar');
    const input = $('#findText');
    const count = $('#findCount');
    const prev = $('#findPrev');
    const next = $('#findNext');
    const replaceToggle = $('#findReplaceToggle');
    const replaceRow = $('#findReplaceRow');
    const replaceInput = $('#replaceText');
    const replaceOne = $('#replaceOne');
    const replaceAll = $('#replaceAll');
    function setReplaceVisible(open) {
      replaceRow.hidden = !open;
      replaceToggle.setAttribute('aria-expanded', String(open));
      replaceToggle.setAttribute('aria-label', open ? '바꾸기 닫기' : '바꾸기 열기');
    }
    function updateReplaceButtons() {
      const d = state.doc;
      const locked = !d || !!d.textInfo?.readOnly || state.missing;
      const disabled = locked || !input.value || !matches.length;
      replaceOne.disabled = disabled;
      replaceAll.disabled = disabled;
      const reason = !d ? '' : d.textInfo?.readOnly ? '읽기 전용 문서에서는 바꿀 수 없습니다' : state.missing ? '파일이 없어 바꿀 수 없습니다' : '';
      replaceOne.title = reason || '현재 항목 바꾸기 (Enter)';
      replaceAll.title = reason || '모두 바꾸기';
    }
    function formatReplacement(matched, replacement) {
      if (!options.regexp) return replacement;
      try {
        return matched.replace(new RegExp(input.value, options.caseSensitive ? 'u' : 'iu'), replacement);
      } catch {
        return replacement;
      }
    }
    async function applyReplacement(all) {
      const d = state.doc;
      const query = input.value;
      if (!d || !query || d.textInfo?.readOnly || state.missing || !matches.length) return;
      await exclusive(async () => {
        if (state.doc !== d || d.textInfo?.readOnly || state.missing) return;
        closeInline(false);
        if (d.taskToggle) await d.taskToggle;
        await Editor.load();
        if (state.doc !== d || d.textInfo?.readOnly || state.missing) return;
        if (!mounted) { Editor.setValue(d.text, d.editorState); mounted = true; }
        const text = value(d);
        let sourceMatches;
        if (inEditor && visible) {
          sourceMatches = matches;
        } else {
          let res;
          try { res = FindPattern.search({ ...options, query, texts: [text] }); }
          catch { return; }
          if (!res.matches?.length) return;
          sourceMatches = res.matches.map(([, start, end]) => [start, end]);
        }
        if (!sourceMatches.length) return;
        const replacement = replaceInput.value;
        let edits;
        if (all) {
          edits = sourceMatches.map(([from, to]) => ({ from, to, insert: formatReplacement(text.slice(from, to), replacement) }));
        } else {
          const targetIdx = Math.max(0, Math.min(index, sourceMatches.length - 1));
          const [from, to] = sourceMatches[targetIdx];
          edits = [{ from, to, insert: formatReplacement(text.slice(from, to), replacement) }];
        }
        Editor.replaceRanges(edits);
        if (!visible) await ensurePreview(d);
        setStatus(all ? `${edits.length}곳을 바꿨습니다` : '1곳을 바꿨습니다');
        search(true);
      });
    }
    function stopSearch(terminate = false) {
      clearTimeout(deadline);
      deadline = null;
      searchSeq++;
      if (terminate && worker) {
        worker.terminate();
        worker = null;
      }
    }
    function clearFallback() {
      const selection = getSelection();
      if (fallbackRange && selection?.rangeCount && selection.getRangeAt(0) === fallbackRange) selection.removeAllRanges();
      fallbackRange = null;
    }
    function clearMatches() {
      clearFindHighlights();
      clearFallback();
      matches = [];
      index = -1;
      limited = false;
      prev.disabled = next.disabled = true;
      updateReplaceButtons();
    }
    function updateCount(message, { error = false, invalid = false, detail = message } = {}) {
      count.textContent = message;
      count.title = detail;
      count.toggleAttribute('data-error', error);
      input.setAttribute('aria-invalid', String(invalid));
    }
    closeFind = (restore = true) => {
      if (bar.hidden) return;
      bar.hidden = true;
      stopSearch(true);
      clearMatches();
      if (restore) {
        if (returnFocus?.getClientRects().length && returnFocus !== document.body) returnFocus.focus({ preventScroll: true });
        else if (inEditor) Editor.focus();
        else $('#content').focus({ preventScroll: true });
      }
      returnFocus = null;
    };
    function showFind(target, withReplace = false) {
      P4.closeWorkspaceSearch();
      const targetInBar = bar.contains(target);
      const nextInEditor = (visible && ($('#editor').contains(target) || !$('#content').getClientRects().length));
      if (bar.hidden) {
        inEditor = nextInEditor;
        returnFocus = target instanceof HTMLElement ? target : null;
        bar.hidden = false;
        search();
      } else if (!targetInBar && nextInEditor !== inEditor) {
        inEditor = nextInEditor;
        returnFocus = target instanceof HTMLElement ? target : returnFocus;
        search();
      }
      if (withReplace) setReplaceVisible(true);
      updateReplaceButtons();
      if (withReplace && input.value) {
        replaceInput.focus({ preventScroll: true });
        replaceInput.select();
      } else {
        input.focus({ preventScroll: true });
        input.select();
      }
    }
    findInDocument = () => {
      if (!state.doc) return;
      showFind(document.activeElement);
    };
    function previewBlocks() {
      const blocks = [];
      for (const block of document.querySelectorAll('#docBody > :not(#docMeta, .block-editor), #docMeta details[open] :is(dt,dd,pre)')) {
        if (block.closest('[hidden]')) continue;
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        const nodes = [];
        let text = '';
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.length || node.parentElement.closest('[hidden], .sec-tools, .blk-actions, .table-bar, .git-marker, .inline-toc')) continue;
          nodes.push({ node, start: text.length, end: text.length + node.length });
          text += node.data;
        }
        if (nodes.length) blocks.push({ text, nodes });
      }
      return blocks;
    }
    function toRanges(offsets, blocks) {
      let previous = -1, first = 0, last = 0;
      return offsets.map(([block, start, end]) => {
        if (block !== previous) {
          previous = block;
          first = last = 0;
        }
        const { nodes } = blocks[block];
        while (nodes[first].end <= start) first++;
        last = Math.max(last, first);
        while (nodes[last].end < end) last++;
        const range = new Range();
        range.setStart(nodes[first].node, start - nodes[first].start);
        range.setEnd(nodes[last].node, end - nodes[last].start);
        return range;
      });
    }
    const highlights = window.CSS?.highlights;
    function step(direction, reveal = true) {
      if (!matches.length) return;
      const previous = matches[index];
      index = (index + direction + matches.length) % matches.length;
      const message = `${index + 1} / ${matches.length}${limited ? '+' : ''}`;
      updateCount(message, { detail: limited ? '정규식 검색의 처음 10,000개 결과를 표시합니다.' : message });
      const match = matches[index];
      if (inEditor) {
        if (reveal) Editor.select(...match);
        return;
      }
      if (highlights) {
        const all = highlights.get('mdv-find');
        if (previous) all.add(previous);
        all.delete(match);
        highlights.set('mdv-find-current', new Highlight(match));
      } else {
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(match);
        fallbackRange = selection.getRangeAt(0);
      }
      if (reveal) match.startContainer.parentElement?.scrollIntoView({ block: 'center' });
    }
    function search(reveal = true) {
      stopSearch();
      clearMatches();
      const query = input.value;
      $('#findClear').hidden = !query;
      updateCount('');
      if (!query || !state.doc) return;
      const blocks = inEditor ? [] : previewBlocks();
      const request = { ...options, query, texts: inEditor ? [value(state.doc)] : blocks.map(block => block.text) };
      function failed(message = '정규식 검색을 실행할 수 없습니다.', invalid = false, terminate = true) {
        stopSearch(terminate);
        updateCount(message, { error: true, invalid });
      }
      function showResult(result) {
        if (!result.matches) {
          if (result.invalid) failed('정규식 형식이 올바르지 않습니다.', true, false);
          else failed();
          return;
        }
        if (!result.matches.length) { updateCount('결과 없음'); return; }
        matches = inEditor ? result.matches.map(([, start, end]) => [start, end]) : toRanges(result.matches, blocks);
        limited = result.limited;
        if (!inEditor && highlights) {
          const all = new Highlight();
          for (const match of matches) all.add(match);
          highlights.set('mdv-find', all);
        }
        prev.disabled = next.disabled = false;
        updateReplaceButtons();
        step(1, reveal);
      }
      if (!options.regexp) { showResult(FindPattern.search(request)); return; }
      updateCount('검색 중…');
      const seq = searchSeq;
      try {
        // 정상 Worker는 찾기 바가 열려 있는 동안 재사용하고, 시간 초과·오류·닫기 시 즉시 종료한다.
        const job = worker ?? (worker = new Worker('find-pattern.js'));
        job.onmessage = ({ data }) => {
          if (seq !== searchSeq) return;
          clearTimeout(deadline);
          deadline = null;
          showResult(data);
        };
        job.onerror = () => { if (seq === searchSeq) failed(); };
        deadline = setTimeout(() => { if (seq === searchSeq) failed('정규식 검색 시간이 초과되었습니다.'); }, 1000);
        job.postMessage(request);
      } catch { failed(); }
    }
    refreshFind = (scope) => {
      if (!bar.hidden && (inEditor ? 'editor' : 'preview') === scope) search(false);
    };
    document.addEventListener('keydown',e => {
      if (modalOpen() || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && !bar.hidden && !$('#workspaceSearchDialog').open &&
          !openMenu && $('#tocPane').hidden && $('#linksPane').hidden) {
        e.preventDefault(); e.stopPropagation(); closeFind();
      }
      if (!mod(e) || e.shiftKey || !state.doc) return;
      const key = e.key.toLowerCase();
      if (key === 'f' && e.altKey) {
        e.preventDefault(); e.stopPropagation(); showFind(e.target, true);
      } else if (key === 'h' && !e.altKey && state.platform !== 'macos') {
        e.preventDefault(); e.stopPropagation(); showFind(e.target, true);
      } else if (key === 'f' && !e.altKey) {
        e.preventDefault(); e.stopPropagation(); showFind(e.target, false);
      }
    },true);
    for (const button of bar.querySelectorAll('[data-find-option]')) {
      button.onclick = () => {
        const key = button.dataset.findOption;
        options[key] = !options[key];
        button.setAttribute('aria-pressed', String(options[key]));
        search();
      };
    }
    bar.onsubmit = e => { e.preventDefault(); step(1); };
    prev.onclick = () => step(-1);
    input.oninput = (e) => { if (!e.isComposing) search(); };
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && e.shiftKey && !e.isComposing) { e.preventDefault(); step(-1); }
    };
    $('#findClear').onclick = () => { input.value = ''; search(); input.focus(); };
    $('#findClose').onclick = () => closeFind();
    replaceToggle.onclick = () => {
      const open = replaceRow.hidden;
      setReplaceVisible(open);
      updateReplaceButtons();
      if (open) { replaceInput.focus({ preventScroll: true }); replaceInput.select(); }
    };
    replaceOne.onclick = () => { void applyReplacement(false); };
    replaceAll.onclick = () => { void applyReplacement(true); };
    replaceInput.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        void applyReplacement(mod(e));
      }
    };
  }
  return {init,adopt,refresh,toggle,changeMode,toggleSplit,setSplitRequested,isSplitRequested:()=>splitRequested,save,saveAs,findInDocument:()=>findInDocument(),closeFind,refreshFind,external,exclusive,dirty,resolve,renderSaveError,reloadFromDisk,applySaved,applyTask,restoreTimeline,revealSource,pasteAtCursor,value,ask,ensurePreview,closeInline,editProperty,updateModeButtons,syncAvailability,viewAnchor,isEditing:()=>visible || !!inline,isInlineEditEnabled:()=>inlineEditEnabled,setInlineEditEnabled,claimPreviewScroll:()=>{scrollOwner='preview';},toggleSync:()=>setSync(!sync,true),setSync,isSync:()=>sync};
})();
