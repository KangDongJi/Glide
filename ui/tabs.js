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
  const clean = doc => !unsaved(doc) && !doc.saving && !doc.readEdit && !doc.modeChanging && !doc.pastes?.size;
  const name = doc => doc.name.replace(/\.(?:md|markdown)$/i, '');

  function tabLabel(doc) {
    const base = name(doc);
    const duplicate = documents.some(other => other !== doc && name(other) === base);
    return duplicate ? `${base} · ${doc.dirRel || $('#treeRoot').textContent}` : base;
  }

  function tabIcon(id) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS(svg.namespaceURI, 'use');
    use.setAttribute('href', id);
    svg.setAttribute('aria-hidden', 'true');
    svg.append(use);
    return svg;
  }

  function revealActiveTab(strip = $('#docTabs')) {
    const selected = strip.querySelector('[aria-selected="true"]')?.closest('.doc-tab');
    if (!selected || strip.hidden) return;
    const viewport = strip.getBoundingClientRect();
    const tab = selected.getBoundingClientRect();
    if (tab.left < viewport.left) strip.scrollLeft += tab.left - viewport.left - 2;
    else if (tab.right > viewport.right) strip.scrollLeft += tab.right - viewport.right + 2;
  }

  function slot(newTab = false) {
    const active = state.doc;
    if (!newTab && active && clean(active)) return active.docId;
    if (documents.length < MAX_TABS) return null;
    return documents.filter(clean).sort((a, b) => a.lastActive - b.lastActive)[0]?.docId ?? null;
  }

  function remember(doc) {
    if (!doc) return;
    doc.anchor = Editing.viewAnchor();
    doc.tailFollow = Enhance.isTailFollow();
    doc.remoteAllowed = state.remoteImagesAllowed;
    doc.remoteBase = state.remoteBase;
  }

  function saveSession(force = false, anchorPatch = null, reportError = false) {
    if (!ready || (pauseSession && !force) || rootGen === null) return anchorPatch && P4.saveSession(anchorPatch, reportError);
    return P4.saveSession({...anchorPatch, tabRootGen: rootGen, tabs: {
      active: state.doc?.rel ?? null,
      items: documents.map(doc => ({rel: doc.rel, anchor: doc === state.doc ? (anchorPatch?.anchor ?? Editing.viewAnchor()) : doc.anchor ?? null})),
    }}, reportError);
  }

  function reset(nextRoot) {
    for (const doc of documents) Viewer.dropBody(doc);
    documents = [];
    closed = [];
    rootGen = nextRoot ?? null;
    Editing.adopt(null);
    render();
  }

  function remove(doc, rememberClosed = true) {
    Viewer.dropBody(doc);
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
      Viewer.dropBody(inactive);
      inactive.html = null;
      inactive.frontmatter = null;
      if (clean(inactive) && inactive.previewText === inactive.text) inactive.previewText = null;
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
      Object.assign(result, {rev:0, savedRev:0, version:0, baseText:result.text, previewText:result.text, lastActive:0});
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
    if (!contains(doc)) return;
    if (doc === state.doc) { revealActiveTab(); return; }
    await prepare(doc);
    if (!contains(doc)) return;
    if (doc.pendingExternal && doc.html == null && !unsaved(doc)) await prepare(doc);
    reveal(doc, true, { ...opts, reuseBody:true });
    if (doc.conflict && !opts.skipConflict) void Editing.exclusive(() => Editing.resolve(doc));
  }

  async function confirm(doc, closingWindow = false, updating = false) {
    if (doc.readEdit) await doc.readEdit;
    if (doc.saving) await doc.saving;
    if (!unsaved(doc)) return true;
    if (closingWindow && doc.conflict) {
      await invoke('recover_doc', {docId: doc.docId, text: Editing.value(doc)});
    }
    const answer = await Editing.ask('변경 내용을 저장할까요?', '', [
      ['', '취소'],
      ['discard', updating ? '저장하지 않고 계속' : '저장하지 않고 닫기', 'danger'],
      ['save', updating ? '저장 후 계속' : '저장 후 닫기', 'primary'],
    ], doc.name);
    if (answer === 'discard') return true;
    if (answer !== 'save') return false;
    if (doc !== state.doc && doc.conflict) await activate(doc, {skipConflict:true});
    return await Editing.save(false, {utf8:false, eol:null}, doc) && !unsaved(doc);
  }

  async function confirmAll(closingWindow = false, updating = false) {
    for (const doc of [...documents]) if (!await confirm(doc, closingWindow, updating)) return false;
    return true;
  }

  async function close(list, { keepTab = null, focusTab = false } = {}) {
    const targets = list.filter(contains);
    for (const doc of targets) if (!await confirm(doc)) return;
    for (const doc of targets) {
      const active = doc === state.doc;
      const index = documents.indexOf(doc);
      await invoke('close_doc', {docId:doc.docId});
      remove(doc);
      if (active) {
        Editing.adopt(null);
        const next = contains(keepTab) ? keepTab : documents[Math.min(index, documents.length - 1)];
        if (next) await activate(next);
        else showEmpty();
      }
    }
    render();
    saveSession();
    if (focusTab) ($('#docTabs [aria-selected="true"]') || $('#emptyPrimary'))?.focus({ preventScroll: true });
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
      Viewer.dropBody(doc);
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
    closePopupMenu();
    const popup = $('#docTabsMenu');
    const index = documents.indexOf(doc);
    const left = documents.slice(0, index);
    const right = documents.slice(index + 1);
    const closeAroundTab = targets => close(targets, { keepTab: doc, focusTab: true });
    const items = [
      [documents.length === 1 ? '문서 닫기' : '탭 닫기', () => close([doc], { focusTab: true })],
      null,
      ['다른 탭 닫기', () => closeAroundTab([...left, ...right]), documents.length === 1],
      ['왼쪽 탭 닫기', () => closeAroundTab(left), !left.length],
      ['오른쪽 탭 닫기', () => closeAroundTab(right), !right.length],
      null,
      ['모든 탭 닫기', () => close([...documents], { focusTab: true })],
    ];
    popup.replaceChildren(...items.map(entry => {
      if (!entry) {
        const separator = document.createElement('hr');
        separator.setAttribute('role', 'separator');
        return separator;
      }
      const [label, run, disabled] = entry;
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'app-menu-item';
      item.setAttribute('role', 'menuitem');
      item.tabIndex = -1;
      item.textContent = label;
      item.disabled = !!disabled;
      item.onclick = () => {
        closePopupMenu(true);
        void Editing.exclusive(run);
      };
      return item;
    }));
    const rect = button.getBoundingClientRect();
    showPopupMenu(popup, button);
    popup.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 8))}px`;
    popup.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - popup.offsetHeight - 8))}px`;
  }

  function showOpenTabs(last = false) {
    const popup = $('#openTabsMenu');
    const trigger = $('#openTabsButton');
    if (!popup.hidden) { closePopupMenu(true); return; }
    const rect = trigger.getBoundingClientRect();
    popup.style.right = `${innerWidth - rect.right}px`;
    popup.style.top = `${rect.bottom + 6}px`;
    popup.replaceChildren(...documents.map((doc) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'app-menu-item';
      item.setAttribute('role', 'menuitemradio');
      const selected = doc === state.doc;
      const dirty = unsaved(doc);
      item.setAttribute('aria-checked', String(selected));
      const copy = document.createElement('span');
      copy.className = 'open-tab-copy';
      const label = document.createElement('span');
      label.textContent = doc.name;
      copy.append(label);
      const folder = doc.dirRel.split('/').join(' / ');
      if (folder) {
        const path = document.createElement('small');
        path.className = 'open-tab-path';
        path.textContent = folder;
        copy.append(path);
      }
      if (dirty) item.setAttribute('aria-label', [doc.name, folder, '미저장'].filter(Boolean).join(' · '));
      const status = document.createElement('span');
      status.className = 'open-tab-status';
      status.setAttribute('aria-hidden', 'true');
      if (dirty) {
        const dot = document.createElement('span');
        dot.className = 'tab-dot';
        status.append(dot);
      }
      if (selected) status.append(tabIcon('#i-check'));
      item.append(copy, status);
      item.title = doc.rel;
      item.onclick = () => {
        closePopupMenu(true);
        void Editing.exclusive(() => activate(doc));
      };
      return item;
    }));
    showPopupMenu(popup, trigger, { last });
    if (!last) popup.querySelector('[aria-checked="true"]')?.focus();
  }

  function render() {
    const strip = $('#docTabs');
    if (!strip) return;
    strip.hidden = documents.length === 0;
    $('#tabZone').hidden = strip.hidden;
    $('#openTabsButton').hidden = documents.length < 2;
    if (documents.length < 2 && !$('#openTabsMenu').hidden) closePopupMenu();
    const focused = document.activeElement?.closest('.doc-tab');
    const existing = new Map([...strip.children].map(tab => [Number(tab.dataset.tab), tab]));
    for (const [index, doc] of documents.entries()) {
      let tab = existing.get(doc.docId);
      if (!tab) {
        tab = document.createElement('div');
        tab.className = 'doc-tab';
        tab.dataset.tab = String(doc.docId);
        tab.setAttribute('role', 'presentation');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tab-label';
        button.setAttribute('role', 'tab');
        button.setAttribute('aria-controls', 'content');
        button.setAttribute('aria-keyshortcuts', 'Delete');
        const title = document.createElement('span');
        title.className = 'tab-title';
        const dot = document.createElement('span');
        dot.className = 'tab-dot';
        dot.setAttribute('aria-hidden', 'true');
        button.append(title, dot);
        button.onclick = () => void Editing.exclusive(() => activate(doc));
        tab.oncontextmenu = e => menu(e, doc, button);

        const closeButton = document.createElement('button');
        closeButton.type = 'button';
        closeButton.className = 'icon-btn tab-close';
        closeButton.tabIndex = -1;
        closeButton.title = '탭 닫기 (Delete)';
        closeButton.append(tabIcon('#i-close'));
        closeButton.onclick = () => void Editing.exclusive(() => close([doc]));
        tab.append(button, closeButton);
      }
      const [button, closeButton] = tab.children;
      const [title, dot] = button.children;
      const label = tabLabel(doc);
      const dirty = unsaved(doc);
      const status = doc.conflict ? '충돌' : doc.saveError ? '저장 실패' : doc.saving ? '저장 중'
        : doc.writing ? '작성 중' : doc.externalBadge && doc !== state.doc ? '외부 변경됨' : '';
      const text = label + (status ? ' · ' + status : '');
      if (title.textContent !== text) title.textContent = text;
      dot.hidden = !dirty;
      button.setAttribute('aria-label', text + (dirty ? ' · 미저장' : ''));
      tab.title = doc.rel;
      button.title = doc.rel + (dirty ? ' · 미저장' : '');
      closeButton.setAttribute('aria-label', `${label} 탭 닫기`);
      button.classList.toggle('missing', !!doc.missing);
      button.setAttribute('aria-selected', String(doc === state.doc));
      button.tabIndex = doc === state.doc ? 0 : -1;
      if (strip.children[index] !== tab) strip.insertBefore(tab, strip.children[index] ?? null);
      existing.delete(doc.docId);
    }
    for (const button of existing.values()) button.remove();
    revealActiveTab(strip);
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

  function moveTab(doc, before) {
    const index = documents.indexOf(doc);
    const destination = before ? documents.indexOf(before) : documents.length;
    if (index < 0 || destination < 0 || index === destination || index + 1 === destination) return;
    documents.splice(index, 1);
    documents.splice(destination > index ? destination - 1 : destination, 0, doc);
    render();
    return saveSession();
  }

  function initTabDrag(strip) {
    let drag = null;
    let marker = null;
    let frame = 0;
    let blockClick = false;

    function inside(x, y, rect) {
      return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
    }

    function mark(tab, side) {
      if (marker !== tab) marker?.removeAttribute('data-drop-side');
      marker = tab;
      if (tab && tab.dataset.dropSide !== side) tab.dataset.dropSide = side;
    }

    function place(x) {
      const siblings = [...strip.children].filter(tab => tab !== drag.tab);
      const next = siblings.find(tab => {
        const rect = tab.getBoundingClientRect();
        return x < rect.left + rect.width / 2;
      });
      mark(next ?? siblings.at(-1) ?? null, next ? 'before' : 'after');
      return next;
    }

    function update() {
      frame = 0;
      const rect = strip.getBoundingClientRect();
      if (!inside(drag.x, drag.y, rect)) {
        mark(null);
        return;
      }
      const edge = 24;
      const left = strip.scrollLeft;
      if (drag.x < rect.left + edge) strip.scrollLeft -= 10;
      if (drag.x > rect.right - edge) strip.scrollLeft += 10;
      place(drag.x);
      if (strip.scrollLeft !== left) frame = requestAnimationFrame(update);
    }

    function stop() {
      const {tab, id} = drag;
      drag = null;
      cancelAnimationFrame(frame);
      frame = 0;
      mark(null);
      strip.classList.remove('reordering');
      tab.classList.remove('dragging');
      if (strip.hasPointerCapture(id)) strip.releasePointerCapture(id);
    }

    strip.addEventListener('pointerdown', e => {
      const tab = e.target.closest('.doc-tab');
      if (!tab || e.target.closest('.tab-close') || drag || e.button !== 0 || modalOpen()) return;
      blockClick = false;
      if (e.pointerType === 'touch') return;
      drag = {tab, id:e.pointerId, x:e.clientX, y:e.clientY, started:false};
    });
    window.addEventListener('pointermove', e => {
      if (e.pointerId !== drag?.id) return;
      if (!drag.started) {
        if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
        if (drag.tab.parentElement !== strip) { stop(); return; }
        drag.started = true;
        blockClick = true;
        strip.setPointerCapture(e.pointerId);
        strip.classList.add('reordering');
        drag.tab.classList.add('dragging');
      }
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (!frame) frame = requestAnimationFrame(update);
    });
    window.addEventListener('pointerup', e => {
      if (e.pointerId !== drag?.id) return;
      const dropped = drag.started && drag.tab.parentElement === strip &&
        inside(e.clientX, e.clientY, strip.getBoundingClientRect());
      const doc = dropped && find(Number(drag.tab.dataset.tab));
      const next = dropped && place(e.clientX);
      const before = next && find(Number(next.dataset.tab));
      stop();
      if (doc) void Editing.exclusive(() => moveTab(doc, before));
    });
    const cancel = e => { if (e.pointerId === drag?.id) stop(); };
    window.addEventListener('pointercancel', cancel);
    strip.addEventListener('lostpointercapture', cancel);
    window.addEventListener('blur', () => { if (drag) stop(); });
    window.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !drag?.started) return;
      e.preventDefault();
      e.stopPropagation();
      stop();
    }, true);
    strip.addEventListener('click', e => {
      if (!blockClick || !e.detail) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);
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
    const trigger = $('#openTabsButton');
    trigger.onclick = () => showOpenTabs();
    trigger.onkeydown = (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      showOpenTabs(event.key === 'ArrowUp');
    };
    document.addEventListener('keydown', keydown, true);
    const strip = $('#docTabs');
    let middleTabId = null;
    let middleHandled = false;
    function finishMiddleClose(e) {
      const tab = e.target.closest('.doc-tab');
      const id = tab?.dataset.tab ?? null;
      const expected = middleTabId;
      middleTabId = null;
      if (e.button !== 1 || !tab || modalOpen()) return;
      if (expected !== null && expected !== id) return;
      e.preventDefault();
      const doc = find(Number(id));
      if (doc) void Editing.exclusive(() => close([doc]));
    }
    strip.addEventListener('mousedown', e => {
      if (e.button !== 1) return;
      const tab = e.target.closest('.doc-tab');
      middleTabId = tab?.dataset.tab ?? null;
      middleHandled = false;
      if (tab) e.preventDefault();
    });
    strip.addEventListener('mouseup', e => {
      if (e.button !== 1 || middleTabId === null) return;
      middleHandled = true;
      setTimeout(() => { middleHandled = false; }, 0);
      finishMiddleClose(e);
    });
    window.addEventListener('mouseup', () => { middleTabId = null; });
    strip.addEventListener('auxclick', e => {
      if (e.button !== 1 || middleHandled) return;
      finishMiddleClose(e);
    });
    initTabDrag(strip);
    new ResizeObserver(() => revealActiveTab(strip)).observe(strip);
    strip.addEventListener('keydown', e => {
      if (e.altKey || mod(e) || e.isComposing || !e.target.matches('.tab-label')) return;
      const index = documents.findIndex(doc => String(doc.docId) === e.target.parentElement.dataset.tab);
      if (index < 0) return;
      if (e.key === 'Delete') {
        e.preventDefault();
        const doc = documents[index];
        void Editing.exclusive(() => close([doc]));
        return;
      }
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        menu(e, documents[index], e.target);
        return;
      }
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
      e.preventDefault();
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? documents.length - 1
        : (index + (e.key === 'ArrowRight' ? 1 : -1) + documents.length) % documents.length;
      strip.children[next]?.firstElementChild.focus();
      void Editing.exclusive(() => activate(documents[next]));
    });
    ready = true;
  }

  return {init, restore, setAutoOpen, openCreated, isAutoOpen:()=>autoOpen, contains, find, slot, opened, reset, render, savedAs, confirmAll, backgroundChange, flag,
    closeActive, saveSession, getRoot:() => rootGen,
    all:() => documents.slice(), activate, reopen,
    suspendSession:() => {pauseSession++;}, resumeSession:() => {pauseSession--;}, prepare};
})();
