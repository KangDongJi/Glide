// 한 작업 폴더에 열린 문서 탭과 활성 문서 전환 (SPEC §14.5).
'use strict';

const Tabs = (() => {
  const MAX_TABS = 20;
  const CACHE_SIZE = 5;
  let documents = [];
  let closed = [];
  let rootGen = null;
  let clock = 0;
  let ready = false;
  let autoOpen = false;
  let pauseSession = 0;

  const contains = doc => documents.includes(doc);
  const find = id => documents.find(doc => doc.docId === id);
  const unsaved = doc => Editing.dirty(doc) || !!doc.conflict || !!doc.confirmOverwrite;
  const clean = doc => !unsaved(doc) && !doc.saving && !doc.taskToggle && !doc.modeChanging && !doc.pastes?.size;
  const name = doc => doc.name.replace(/\.(?:md|markdown)$/i, '');

  function slot(newTab = false) {
    const active = state.doc;
    if (!newTab && active && clean(active)) return active.docId;
    if (documents.length < MAX_TABS) return null;
    return documents.filter(clean).sort((a, b) => a.lastActive - b.lastActive)[0]?.docId ?? null;
  }

  function remember(doc) {
    if (!doc) return;
    doc.anchor = Viewer.captureAnchor();
    doc.tailFollow = Enhance.isTailFollow();
    doc.remoteAllowed = state.remoteImagesAllowed;
    doc.remoteBase = state.remoteBase;
  }

  function saveSession(force = false, anchorPatch = null) {
    if (!ready || (pauseSession && !force) || rootGen === null) return anchorPatch && P4.saveSession(anchorPatch);
    return P4.saveSession({...anchorPatch, tabRootGen: rootGen, tabs: {
      active: state.doc?.rel ?? null,
      items: documents.map(doc => ({rel: doc.rel, anchor: doc === state.doc ? (anchorPatch?.anchor ?? Viewer.captureAnchor()) : doc.anchor ?? null})),
    }});
  }

  function reset(nextRoot) {
    documents = [];
    closed = [];
    rootGen = nextRoot ?? null;
    Editing.adopt(null);
    render();
  }

  function remove(doc, rememberClosed = true) {
    documents = documents.filter(item => item !== doc);
    if (doc.editorState) {
      Editor.detachIfState(doc.editorState);
      doc.editorState = null;
    }
    if (rememberClosed && !doc.missing) {
      closed = [doc.rel, ...closed.filter(rel => rel !== doc.rel)].slice(0, 10);
    }
  }

  function reveal(doc, restore, opts = {}) {
    if (state.doc !== doc && contains(state.doc)) remember(state.doc);
    Editing.adopt(doc, restore);
    doc.lastActive = ++clock;
    showActiveDoc(doc, { ...opts, restoreAnchor: opts.restoreAnchor ?? doc.anchor });
    trimCache();
    render();
    saveSession();
  }

  function trimCache() {
    const cached = [...documents].sort((a, b) => b.lastActive - a.lastActive);
    for (const inactive of cached.slice(CACHE_SIZE)) {
      inactive.html = null;
      inactive.frontmatter = null;
    }
  }

  async function opened(result, opts = {}) {
    if (result.alreadyOpen) {
      const doc = find(result.docId);
      if (!doc) throw new Error('열린 탭을 찾을 수 없습니다');
      if (doc === state.doc) showActiveDoc(doc, { ...opts, restoreAnchor: Viewer.captureAnchor() });
      else await activate(doc, opts);
      return doc;
    }
    const nextRoot = result.rootGen ?? rootGen;
    if (rootGen !== null && rootGen !== nextRoot) reset(nextRoot);
    rootGen = nextRoot;
    const previous = find(result.replacedDocId);
    const index = documents.indexOf(previous);
    if (previous) remove(previous);
    result.anchor = opts.restoreAnchor ?? null;
    documents.splice(index < 0 ? documents.length : index, 0, result);
    if (opts.background) {
      Object.assign(result, {rev:0, savedRev:0, version:0, baseText:result.text, previewText:result.text, lastActive:0, editVisible:false});
      trimCache();
      render();
    } else reveal(result, false, opts);
    return result;
  }

  async function prepare(doc) {
    const dirty = unsaved(doc);
    const pending = doc.pendingExternal;
    const needDisk = !dirty && (!!pending || doc.html == null);
    const response = await invoke('activate_doc', {
      docId: doc.docId, render: needDisk, fromText: pending ? doc.baseText : null,
    });
    if (!contains(doc)) return null;
    if (response.version >= (doc.pendingExternal?.version ?? doc.version)) {
      doc.writing = response.writing;
      doc.missing = response.missing;
    }
    if (needDisk && response.html !== null && response.version >= (doc.pendingExternal?.version ?? doc.version)) {
      if (response.diskHash !== doc.diskHash) {
        doc.editorState = null;
        if (doc.anchor && response.lineMap) {
          const mapped = Viewer.mapLine(response.lineMap, doc.anchor.line);
          doc.anchor = {line: mapped.line, ratio: mapped.exact ? doc.anchor.ratio : 0};
        }
      }
      Object.assign(doc, {
        version: response.version, diskHash: response.diskHash, text: response.text, baseText: response.text,
        needsPreview:false, previewText: response.text, textInfo: response.textInfo, html: response.html, frontmatter: response.frontmatter,
        modifiedAt: pending?.modifiedAt ?? doc.modifiedAt,
      });
      doc.pendingExternal = null;
    }
    if (doc.html == null) {
      const text = Editing.value(doc);
      const preview = await invoke('render_preview', {docId:doc.docId, rev:doc.rev, text});
      if (!contains(doc)) return null;
      if (preview.rev === doc.rev) Object.assign(doc, {html:preview.html, frontmatter:preview.frontmatter, previewText:text, needsPreview:false});
    }
    return response;
  }

  async function activate(doc, opts = {}) {
    if (!contains(doc) || doc === state.doc) return;
    await prepare(doc);
    if (!contains(doc)) return;
    if (doc.pendingExternal && doc.html == null && !unsaved(doc)) await prepare(doc);
    reveal(doc, true, opts);
    if (doc.conflict && !opts.skipConflict) void Editing.exclusive(() => Editing.resolve(doc));
  }

  async function confirm(doc, closingWindow = false) {
    if (doc.taskToggle) await doc.taskToggle;
    if (doc.saving) await doc.saving;
    if (!unsaved(doc)) return true;
    if (closingWindow && doc.conflict) {
      await invoke('recover_doc', {docId: doc.docId, text: Editing.value(doc)});
    }
    const answer = await Editing.ask('변경 내용을 저장할까요?', doc.name,
      [['save','저장'],['discard','저장 안 함'],['','취소']]);
    if (answer === 'discard') return true;
    if (answer !== 'save') return false;
    if (doc !== state.doc && doc.conflict) await activate(doc, {skipConflict:true});
    return await Editing.save(false, {utf8:false, eol:null}, doc) && !unsaved(doc);
  }

  async function confirmAll(closingWindow = false) {
    for (const doc of [...documents]) if (!await confirm(doc, closingWindow)) return false;
    return true;
  }

  async function close(list) {
    for (const doc of list) {
      if (!contains(doc)) continue;
      if (!await confirm(doc)) break;
      const active = doc === state.doc;
      const index = documents.indexOf(doc);
      await invoke('close_doc', {docId:doc.docId});
      remove(doc);
      if (active) {
        Editing.adopt(null);
        const next = documents[Math.min(index, documents.length - 1)];
        if (next) await activate(next);
        else showEmpty();
      }
    }
    render();
    saveSession();
  }

  async function savedAs(old, result) {
    if (old === state.doc) {
      const doc = await opened(result);
      doc.savedHere = true;
      Editing.refresh();
    } else {
      const doc = await opened(result, {background:true});
      doc.savedHere = true;
      if (state.doc) await invoke('activate_doc', {docId:state.doc.docId, render:false});
      saveSession();
    }
  }

  function backgroundChange(ch, conflict) {
    const doc = find(ch.docId);
    if (!doc || ch.version <= Math.max(doc.version, doc.pendingExternal?.version ?? 0)) return;
    doc.missing = false;
    doc.externalBadge = true;
    if (conflict || unsaved(doc) || doc.saving) {
      doc.version = ch.version;
      doc.conflict = { version: ch.version, diskHash: ch.diskHash };
    } else {
      doc.pendingExternal = { version: ch.version, modifiedAt: ch.modifiedAt };
      doc.html = null;
      doc.frontmatter = null;
    }
    render();
  }

  function flag(id, key, value) {
    const doc = find(id);
    if (doc) doc[key] = value;
    render();
  }

  function menu(e, doc, button) {
    e.preventDefault();
    const popup = $('#docTabsMenu');
    const index = documents.indexOf(doc);
    const items = [
      ['닫기', () => close([doc])],
      ['다른 탭 닫기', () => close(documents.filter(item => item !== doc)), documents.length === 1],
      ['오른쪽 탭 닫기', () => close(documents.slice(index + 1)), index === documents.length - 1],
      ['상대 경로 복사', () => navigator.clipboard.writeText(doc.rel)],
      [state.platform === 'macos' ? 'Finder에서 보기' : '파일 탐색기에서 보기', () => invoke('reveal_path', {rel:doc.rel}), doc.missing],
    ];
    popup.replaceChildren(...items.map(([label, run, disabled]) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'app-menu-item';
      item.setAttribute('role','menuitem');
      item.textContent = label;
      item.disabled = !!disabled;
      item.onclick = () => {
        closePopupMenu(true);
        void Editing.exclusive(run);
      };
      return item;
    }));
    const rect = button.getBoundingClientRect();
    popup.style.left = Math.min(e.clientX || rect.left, window.innerWidth - 180) + 'px';
    popup.style.top = (e.clientY || rect.bottom) + 'px';
    showPopupMenu(popup, button);
  }

  function render() {
    const strip = $('#docTabs');
    if (!strip) return;
    strip.hidden = documents.length < 2;
    const focused = document.activeElement?.dataset.tab;
    const existing = new Map([...strip.children].map(button => [Number(button.dataset.tab), button]));
    for (const doc of documents) {
      let button = existing.get(doc.docId);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'doc-tab';
        button.dataset.tab = String(doc.docId);
        button.setAttribute('role','tab');
        button.setAttribute('aria-controls','content');
        button.onclick = () => void Editing.exclusive(() => activate(doc));
        button.oncontextmenu = e => menu(e, doc, button);
      }
      const label = documents.some(other => other !== doc && other.name === doc.name)
        ? name(doc) + ' (' + (doc.dirRel.split('/').at(-1) || '작업 폴더') + ')' : name(doc);
      const status = doc.conflict ? '충돌' : doc.saveError ? '저장 실패' : doc.saving ? '저장 중'
        : doc.writing ? '작성 중' : doc.externalBadge && doc !== state.doc ? '외부 변경됨' : '';
      const text = (unsaved(doc) ? '● ' : '') + label + (status ? ' · ' + status : '');
      if (button.textContent !== text) button.textContent = text;
      button.title = doc.rel;
      button.classList.toggle('missing', !!doc.missing);
      button.setAttribute('aria-selected', String(doc === state.doc));
      button.tabIndex = doc === state.doc ? 0 : -1;
      if (strip.children[documents.indexOf(doc)] !== button) strip.insertBefore(button, strip.children[documents.indexOf(doc)] ?? null);
      existing.delete(doc.docId);
    }
    for (const button of existing.values()) button.remove();
    if (focused && !strip.hidden && !strip.contains(document.activeElement)) {
      strip.querySelector('[aria-selected="true"]')?.focus();
    }
  }

  async function restore(saved, preferred) {
    if (!saved?.items?.length) return;
    let missing = 0;
    for (const item of saved.items) {
      const doc = documents.find(doc => doc.rel === item.rel);
      if (doc) { doc.anchor = item.anchor; continue; }
      if (!await loadDoc('open_in_root', {rel:item.rel}, item.rel, {
        newTab:true, background:true, restoreAnchor:item.anchor, quiet:true,
      })) missing++;
    }
    const order = new Map(saved.items.map((item, index) => [item.rel, index]));
    documents.sort((a, b) => (order.get(a.rel) ?? 20) - (order.get(b.rel) ?? 20));
    const next = documents.find(doc => doc.rel === (preferred ?? saved.active)) ?? state.doc ?? documents[0];
    if (next === state.doc && next) {
      await invoke('activate_doc', {docId:next.docId, render:false});
      if (next.anchor) Viewer.restoreAnchor(next.anchor, null);
    } else if (next) await activate(next);
    render();
    if (missing) setStatus('복원할 수 없는 문서 ' + missing + '개를 건너뛰었습니다');
  }

  function setAutoOpen(value, persist = false) {
    autoOpen = !!value;
    if (persist) P4.saveSession({autoOpenTabs:autoOpen});
  }

  async function openCreated(paths) {
    if (!autoOpen || paths.length > 3 || documents.length + paths.length > MAX_TABS) return;
    const active = state.doc;
    for (const rel of paths) {
      if (!documents.some(doc => doc.rel === rel)) {
        await loadDoc('open_in_root', {rel}, rel, {newTab:true, background:!!active, quiet:true});
      }
    }
    if (active && state.doc === active) await invoke('activate_doc', {docId:active.docId, render:false});
    saveSession();
  }

  function closeActive() {
    if (state.doc) return close([state.doc]);
  }

  function reopen() {
    const rel = closed.shift();
    return rel && loadDoc('open_in_root', {rel}, rel, {newTab:true});
  }

  function keydown(e) {
    if (modalOpen() || e.altKey || e.isComposing || e.keyCode === 229) return;
    const key = e.key.toLowerCase();
    let run;
    if (e.ctrlKey && !e.metaKey && key === 'tab' && documents.length > 1) {
      const index = documents.indexOf(state.doc);
      run = () => activate(documents[(index + (e.shiftKey ? -1 : 1) + documents.length) % documents.length]);
    } else if (mod(e)) {
      if (key === 't' && e.shiftKey) run = reopen;
      else if (!e.shiftKey && /^[1-9]$/.test(key)) {
        const doc = key === '9' ? documents.at(-1) : documents[Number(key) - 1];
        if (doc) run = () => activate(doc);
      }
    }
    if (!run) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    void Editing.exclusive(run);
  }

  function init() {
    document.addEventListener('keydown', keydown, true);
    $('#docTabs').addEventListener('keydown', e => {
      if (e.altKey || mod(e) || !['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
      const index = documents.findIndex(doc => String(doc.docId) === e.target.dataset.tab);
      if (index < 0) return;
      e.preventDefault();
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? documents.length - 1
        : (index + (e.key === 'ArrowRight' ? 1 : -1) + documents.length) % documents.length;
      $('#docTabs').children[next]?.focus();
      void Editing.exclusive(() => activate(documents[next]));
    });
    ready = true;
  }

  return {init, restore, setAutoOpen, openCreated, isAutoOpen:()=>autoOpen, contains, find, slot, opened, reset, render, savedAs, confirmAll, backgroundChange, flag,
    closeActive, saveSession, getRoot:() => rootGen,
    all:() => documents.slice(), activate, reopen,
    suspendSession:() => {pauseSession++;}, resumeSession:() => {pauseSession--;}, prepare};
})();
