// 문서 세션별 편집, 미리보기, 저장과 전환 확인 (SPEC §2.7, §3.3, §6).
'use strict';
const Editing = (() => {
  let mounted = false, visible = false, sync = true, scrollOwner = null;
  let previewTimer, navigating = Promise.resolve(), modalQueue = Promise.resolve();

  function ask(title, detail, choices) {
    const show = () => new Promise(resolve => {
      const dialog = $('#choiceDialog');
      $('#choiceTitle').textContent = title;
      $('#choiceDetail').textContent = detail;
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
      buttons.at(-1)?.focus();
    });
    modalQueue = modalQueue.then(show,show);
    return modalQueue;
  }

  function suspend() {
    const d = state.doc;
    if (!d) return;
    d.editorState = mounted ? Editor.snapshot() : d.editorState;
    if (dirty(d) && Editor.snapshotText(d.editorState, d.text) !== d.previewText) {
      d.html = null;
      d.frontmatter = null;
    }
    d.editVisible = visible;
    d.scrollSync = sync;
  }

  function adopt(d, restore = false) {
    const inheritMode = visible;
    suspend();
    clearTimeout(previewTimer);
    if (!d) Editor.dispose();
    mounted = false;
    scrollOwner = null;
    $('#findBar').hidden = true;
    state.doc = d;
    renderSaveError();
    if (d && !restore) Object.assign(d,{rev:0,savedRev:0,version:0,baseText:d.text,previewText:d.text,conflict:null,confirmOverwrite:false});
    visible = !!d && !d.textInfo.readOnly && (restore ? !!d.editVisible : inheritMode);
    sync = d?.scrollSync ?? true;
    $('#btnSync').setAttribute('aria-pressed', String(sync));
    if (visible) syncMode(d, true).catch(e => { if (state.doc === d) setStatus(errText(e)); });
    display();
  }
  function display() {
    const d = state.doc;
    $('#editor').hidden = !visible;
    $('#layout').classList.toggle('editing',visible);
    Enhance.syncRightPanel();
    // 읽기 | 편집 세그먼트: 현재 모드를 눌린 상태로 표시. 읽기 전용 문서는 편집 비활성
    $('#btnRead').setAttribute('aria-pressed', String(!visible));
    $('#btnEdit').setAttribute('aria-pressed', String(visible));
    $('#btnRead').disabled = !d;
    // UTF-16은 "UTF-8로 변환해 편집"으로 들어갈 수 있으므로 비활성화하지 않는다 (SPEC §6.3)
    const utf16 = ['UTF-16LE','UTF-16BE'].includes(d?.textInfo?.encoding);
    const locked = !!d?.textInfo?.readOnly && !utf16;
    $('#btnEdit').disabled = !d || locked;
    const editBtn = $('#btnEdit');
    if (d?.textInfo?.readOnly) {
      editBtn.dataset.baseTitle ??= editBtn.title;   // 단축키가 붙은 원래 툴팁 보관
      editBtn.title = utf16 ? 'UTF-16 문서: UTF-8로 변환한 뒤 편집합니다' : `읽기 전용 문서라 편집할 수 없습니다: ${d.textInfo.readOnly}`;
    } else if (editBtn.dataset.baseTitle) editBtn.title = editBtn.dataset.baseTitle;
    $('#btnSave').disabled = !d;
    $('#btnSync').hidden = !visible;
    if (visible && !mounted) { Editor.setValue(d.text, d.editorState); mounted = true; }
    invoke('set_native_menu_state', { hasDoc: !!d, editEnabled: !editBtn.disabled, editing: visible })
      .catch((err) => console.warn(errText(err)));
    refresh();
  }
  function dirty(d) { return d.rev !== d.savedRev; }
  function value(d) { return mounted && state.doc === d ? Editor.getValue() : Editor.snapshotText(d.editorState, d.text); }
  function open(d) { return state.doc === d || Tabs.contains(d); }
  function refresh() {
    const d = state.doc;
    $('#btnConflict').hidden = !d?.conflict;
    // 저장할 내용이 있으면 읽기 모드에서도 저장 버튼을 보인다
    document.body.classList.toggle('has-unsaved', !!d && (dirty(d) || !!d.conflict || !!d.confirmOverwrite));
    const saveState = $('#saveState');
    const label = !d ? '' : d.saving ? '저장 중' : d.saveError ? '저장 실패' :
      dirty(d) || d.conflict || d.confirmOverwrite ? '미저장' : d.savedHere ? '저장됨' : '';
    if (saveState.textContent !== label) saveState.textContent = label;
    saveState.classList.toggle('failed', label === '저장 실패');
    if (d) {
      $('#docTitle').textContent = d.name;
      $('#docCrumb').textContent = d.dirRel ? `${d.dirRel.split('/').join(' / ')} /` : '';
      document.title = `${d.name} — ${APP_NAME}`;
    }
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
      if (typeof AgentTools !== 'undefined') AgentTools.refresh();
      if (d.taskToggle) await d.taskToggle;
      if (state.doc !== d) return;
      if (!visible && d.textInfo.readOnly) {
        if (!['UTF-16LE','UTF-16BE'].includes(d.textInfo.encoding)) { setStatus(d.textInfo.readOnly); return; }
        if (await ask('UTF-8로 변환해 편집', '이 파일을 UTF-8로 저장한 뒤 편집합니다.', [['yes','변환'],['','취소']]) !== 'yes') return;
        if (!await save(false,{utf8:true,eol:null}) || state.doc !== d) return;
      }
      if (!visible) await Editor.load();
      if (state.doc !== d) return;
      const next = !visible;
      await syncMode(d, next);
      if (state.doc !== d || (next && d.textInfo.readOnly)) return;
      visible = next;
      display();
      if (visible) Editor.focus();
    } finally {
      d.modeChanging = false;
      if (typeof AgentTools !== 'undefined') AgentTools.refresh();
    }
  }
  function changeMode() {
    return exclusive(toggle).then(() => { if (visible) Editor.focus(); });
  }
  function saveAs() { return exclusive(() => save(true)); }
  function changed() {
    const d = state.doc;
    d.rev++;
    if (d.rev === d.savedRev + 1 || d.saving) invoke('mark_edited',{docId:d.docId,rev:d.rev}).catch(e => setStatus(errText(e)));
    refresh();
    schedulePreview(d);
  }
  function schedulePreview(d) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => preview(d),120);
  }
  async function preview(d) {
    if (d !== state.doc) return;
    if (d.rendering) { d.previewPending = true; return; }
    d.rendering = true;
    const rev = d.rev;
    const srcText = value(d);
    try {
      const p = await invoke('render_preview',{docId:d.docId,rev,text:srcText});
      if (d !== state.doc || p.docId !== d.docId || p.rev !== d.rev) return;
      d.html = p.html; d.frontmatter = p.frontmatter; d.previewText = srcText;
      renderDoc({anchor:Viewer.captureAnchor(),lineMap:null});
    } catch (e) { if (d === state.doc) setStatus(errText(e)); }
    finally {
      d.rendering = false;
      if (d.previewPending) { d.previewPending = false; if (d === state.doc) preview(d); }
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
      d.previewText = text;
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
    const message = d?.saveError;
    if (!message) {
      slot.hidden = true;
      slot.replaceChildren();
      return;
    }
    slot.replaceChildren(banner(`${d.name}: ${message} · 저장 버튼으로 다시 시도하세요.`));
    slot.hidden = false;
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
    const anchor = Viewer.captureAnchor();
    d.savedRev = ++d.rev;
    d.savedHere = true;
    d.saveError = null;
    renderSaveError();
    Object.assign(d, {
      version:saved.version, diskHash:saved.diskHash, html:saved.html, frontmatter:saved.frontmatter,
      text:saved.text, baseText:saved.text, previewText:saved.text, textInfo:saved.textInfo,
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

  function external(ch) {
    const d = state.doc;
    if (!d || ch.docId !== d.docId || ch.version <= d.version) return false;
    d.version = ch.version;
    if (dirty(d) || d.saving || d.conflict) {
      d.conflict = ch;
      setStatus('디스크의 문서가 변경되었습니다');
      refresh();
      return false;
    }
    d.savedRev = ++d.rev;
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
          await preview(d);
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
        const pastes = state.doc?.pastes;
        if (pastes?.size) await Promise.allSettled([...pastes]);
        return await action();
      } finally { editor.inert = false; }
    };
    navigating = navigating.then(run, run).catch(e => setStatus(errText(e)));
    return navigating;
  }
  function transition(action, closing = false) {
    return exclusive(async () => {
      const d = state.doc;
      if (d?.taskToggle) await d.taskToggle;
      if (d?.saving) await d.saving;
      if (d && (dirty(d) || d.conflict)) {
        if (closing && d.conflict) await invoke('recover_doc',{docId:d.docId,text:value(d)});
        const answer = await ask('변경 내용을 저장할까요?',d.name,[['save','저장'],['discard','저장 안 함'],['','취소']]);
        if (!answer || (answer === 'save' && (!await save() || dirty(d) || d.conflict))) return false;   // 취소: 호출자(뒤로/앞으로)가 기록을 바꾸지 않게
      }
      return await action();
    });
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
    if (!visible || !sync || (fromEditor ? scrollOwner !== 'editor' : scrollOwner !== 'preview')) return;
    if (fromEditor) {
      const block = Viewer.blockAtOrAfter(Editor.getTopLine());
      if (block) Viewer.scrollToBlock(block,0);
    } else {
      Editor.revealLine(Viewer.captureAnchor()?.line || 1);
    }
  }
  async function init() {
    Editor.init($('#editor'),changed,() => scroll(true));
    for (const [selector, side] of [['#editor','editor'],['#content','preview']]) {
      for (const event of ['pointerdown','wheel','touchstart','focusin','keydown']) {
        $(selector).addEventListener(event,() => scrollOwner = side,{passive:true});
      }
    }
    $('#content').addEventListener('scroll',() => scroll(false));
    $('#docBody').addEventListener('dblclick',e => {
      const block = e.target.closest('[data-sourcepos]');
      if (visible && block) Editor.revealLine(Viewer.startLine(block),true);
    });
    $('#btnEdit').onclick = () => { if (!visible) changeMode(); };
    $('#btnRead').onclick = () => { if (visible) changeMode(); };
    $('#btnSave').onclick = () => save();
    $('#btnConflict').onclick = () => exclusive(() => resolve(state.doc));
    $('#btnSync').onclick = () => { sync = !sync; $('#btnSync').setAttribute('aria-pressed',String(sync)); };
    $('#editor').addEventListener('paste',e => {
      if (!visible || !Array.from(e.clipboardData?.items || []).some(i => i.type.startsWith('image/'))) return;
      e.preventDefault(); e.stopPropagation();
      pasteAtCursor(e.clipboardData.getData('text/plain'));
    },true);
    await T.window.getCurrentWindow().onCloseRequested(e => {
      e.preventDefault();
      exclusive(async () => {
        if (await Tabs.confirmAll(true)) await T.window.getCurrentWindow().destroy();
      });
    });
    initFind();
    document.addEventListener('keydown',e => {
      if (!mod(e) || modalOpen() || $('#editor').inert || e.isComposing || e.keyCode === 229) return;
      const key = e.key.toLowerCase();
      if (key === 'e' && !e.shiftKey) { e.preventDefault(); changeMode(); }
      if (key === 's') { e.preventDefault(); if (e.shiftKey) saveAs(); else save(); }
      if (key === 'y' && e.shiftKey && visible) { e.preventDefault(); sync = !sync; $('#btnSync').setAttribute('aria-pressed', String(sync)); }
    },true);
  }

  function clearFindHighlights() {
    if (typeof CSS !== 'undefined' && CSS.highlights) {
      CSS.highlights.delete('mdv-find');
      CSS.highlights.delete('mdv-find-current');
    }
  }

  let findInDocument;
  function initFind() {
    let inEditor = false, index = -1;
    function showFind(target) {
      inEditor = visible && $('#editor').contains(target);
      index = -1;
      $('#findBar').hidden = false;
      $('#findText').focus();
      $('#findText').select();
    }
    findInDocument = () => {
      if (!state.doc) return;
      const target = document.activeElement;
      if (visible && Editor.isCM() && $('#editor').contains(target)) {
        // 내장 CM6의 기존 찾기 바인딩을 그대로 실행한다.
        const mac = state.platform === 'macos';
        target.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'f', code: 'KeyF', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true,
        }));
      } else {
        showFind(target);
      }
    };
    function find(direction) {
      const query = $('#findText').value;
      const matches = [];
      clearFindHighlights();
      if (query && state.doc) {
        const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'), 'giu');
        if (inEditor) {
          for (const m of value(state.doc).matchAll(pattern)) matches.push([m.index, m.index + m[0].length]);
        } else {
          for (const block of document.querySelectorAll('#docBody > *, #docMeta dt, #docMeta dd, #docMeta pre')) {
            const walker = document.createTreeWalker(block,NodeFilter.SHOW_TEXT);
            const nodes = [];
            let text = '';
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              if (node.length) nodes.push({node, start:text.length, end:text.length + node.length});
              text += node.data;
            }
            let first = 0, last = 0;
            for (const m of text.matchAll(pattern)) {
              const end = m.index + m[0].length;
              while (nodes[first].end <= m.index) first++;
              last = Math.max(last,first);
              while (nodes[last].end < end) last++;
              matches.push([nodes[first].node, m.index - nodes[first].start, nodes[last].node, end - nodes[last].start]);
            }
          }
        }
      }
      index = matches.length ? (index+direction+matches.length)%matches.length : -1;
      $('#findCount').textContent = matches.length ? (index+1)+' / '+matches.length : '0건';
      if (index < 0) return;
      if (inEditor) { Editor.select(...matches[index]); $('#findText').focus(); }
      else {
        const ranges = matches.map(([f, s, l, en]) => {
          const r = new Range();
          r.setStart(f, s);
          r.setEnd(l, en);
          return r;
        });
        if (typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined') {
          const others = ranges.filter((_, i) => i !== index);
          if (others.length) CSS.highlights.set('mdv-find', new Highlight(...others));
          CSS.highlights.set('mdv-find-current', new Highlight(ranges[index]));
        } else {
          const sel = getSelection(); sel.removeAllRanges(); sel.addRange(ranges[index]);
        }
        matches[index][0].parentElement.scrollIntoView({block:'center'});
      }
    }
    document.addEventListener('keydown',e => {
      if (e.key === 'Escape') { $('#findBar').hidden = true; clearFindHighlights(); }
      if (!mod(e) || e.shiftKey || e.key.toLowerCase() !== 'f' || $('#choiceDialog').open || !state.doc) return;
      if (visible && Editor.isCM() && $('#editor').contains(e.target)) return;
      e.preventDefault(); showFind(e.target);
    },true);
    $('#findBar').onsubmit = e => { e.preventDefault(); find(1); };
    $('#findPrev').onclick = () => find(-1);
    $('#findText').oninput = () => { index = -1; find(1); };
    $('#findClose').onclick = () => { $('#findBar').hidden = true; clearFindHighlights(); };
  }
  return {init,adopt,refresh,toggle,changeMode,save,saveAs,findInDocument:()=>findInDocument(),external,transition,exclusive,dirty,resolve,renderSaveError,reloadFromDisk,applySaved,applyTask,restoreTimeline,revealSource,pasteAtCursor,value,ask,preview,isEditing:()=>visible,toggleSync:()=>{sync=!sync;$('#btnSync').setAttribute('aria-pressed',String(sync));},isSync:()=>sync};
})();
