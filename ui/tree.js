// 왼쪽 문서 트리 (SPEC §3.2): 접기/펼치기, 필터, 현재 문서 강조, 너비 조절.
'use strict';

const DocTree = (() => {
  let data = null;               // { rootName, nodes, truncated }
  let loadingRoot = null;
  let createTarget = null;
  let activeRel = '';
  let showHidden = false;
  let onOpen = () => {};
  let onToggleHidden = () => {};
  const collapsed = new Set();
  const nodeByRel = new Map();
  const INDENT_BASE = 6, INDENT = 13;   // 행 들여쓰기(px)   // 접은 폴더 rel (기본: 모두 펼침)

  function init(opts) {
    onOpen = (...args) => {
      if ($('#layout').classList.contains('side-overlay')) toggleSidebar();
      return opts.onOpen(...args);
    };
    if (typeof opts.onToggleHidden === 'function') onToggleHidden = opts.onToggleHidden;
    const treeBox = document.getElementById('tree');
    treeBox.addEventListener('keydown', (e) => {
      const row = e.target.closest('.tree-row');
      if (row?.classList.contains('file') && mod(e) && !e.altKey && !e.shiftKey && !e.isComposing &&
          (e.code === 'KeyC' || e.key.toLowerCase() === 'c')) {
        e.preventDefault();
        if (!e.repeat) copyItem(row.dataset.rel, data.rootGen, true);
        return;
      }
      if (row && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
        const node = nodeByRel.get(row.dataset.rel);
        if (node) {
          e.preventDefault();
          const bounds = row.getBoundingClientRect();
          showContextMenu(bounds.left, bounds.bottom, node);
          return;
        }
      }
      onKey(e);
    });
    // macOS의 네이티브 복사 메뉴가 WebView에 copy 이벤트를 보내는 경우에도 트리 포커스를 확인한다.
    document.addEventListener('copy', (e) => {
      const row = document.activeElement?.closest('#tree .tree-row.file');
      if (e.defaultPrevented || !row || window.getSelection()?.isCollapsed === false) return;
      e.preventDefault();
      copyItem(row.dataset.rel, data.rootGen, true);
    });
    treeBox.addEventListener('click', (e) => {
      const row = e.target.closest('.tree-row');
      if (!row) return;
      const rel = row.dataset.rel;
      const dir = !!row.dataset.dir;
      focusRel = rel;
      row.focus({ preventScroll: true });
      if (!dir && mod(e)) onOpen(rel, { newTab: true });
      else activate(rel, dir);
    });
    treeBox.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      const row = e.target.closest('.tree-row');
      if (!row || row.dataset.dir) return;
      e.preventDefault();
      onOpen(row.dataset.rel, { newTab: true });
    });
    treeBox.addEventListener('contextmenu', (e) => {
      const row = e.target.closest('.tree-row');
      if (!row) return;
      const node = nodeByRel.get(row.dataset.rel);
      if (!node) return;
      e.preventDefault();
      const bounds = row.getBoundingClientRect();
      const keyboard = e.clientX === 0 && e.clientY === 0;
      showContextMenu(keyboard ? bounds.left : e.clientX, keyboard ? bounds.bottom : e.clientY, node);
    });
    $('#btnNewDoc').onclick = () => createDocument('');
    initWorkspaceMenu();
    const dialog = $('#createDocDialog');
    const input = $('#createDocName');
    const cancel = $('#createDocCancel');
    const submit = $('#createDocSubmit');
    cancel.onclick = () => dialog.close();
    dialog.addEventListener('cancel', (e) => { if (submit.disabled) e.preventDefault(); });
    dialog.addEventListener('close', () => { if (!dialog.open) createTarget = null; });
    $('#createDocForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!createTarget || submit.disabled) return;
      const name = input.value.trim();
      if (!name) {
        setCreateDocError('파일 이름을 입력하세요.');
        input.focus();
        return;
      }
      const { dirRel, tree } = createTarget;
      setCreateDocError('');
      input.readOnly = submit.disabled = cancel.disabled = true;
      submit.textContent = '만드는 중…';
      let failure = '새 문서를 만들지 못했습니다. 다시 시도해 주세요.';
      try {
        const opened = await Editing.exclusive(() => {
          if (tree.rootGen !== data?.rootGen) {
            failure = '작업 폴더가 바뀌었습니다. 팝업을 닫고 새 문서를 다시 만들어 주세요.';
            return false;
          }
          return loadDoc('create_doc', { dirRel, name }, name, { onError: (error) => { failure = errText(error); } });
        });
        if (opened) dialog.close();
        else setCreateDocError(failure);
      } finally {
        input.readOnly = submit.disabled = cancel.disabled = false;
        submit.textContent = '만들기';
        if (dialog.open) input.focus();
      }
    });
    input.addEventListener('input', () => {
      setCreateDocError('');
      updateCreateDocHint();
    });
    let savedHidden = false;
    try { savedHidden = localStorage.getItem('mdv.showHidden') === '1'; } catch {}
    setShowHidden(savedHidden, savedHidden);
    initResize();
  }

  function initWorkspaceMenu() {
    const trigger = $('#btnWorkspaceMenu');
    const menu = $('#workspaceMenu');
    const pickFolder = $('#workspacePickFolder');
    const collapseAll = $('#workspaceCollapseAll');
    const toggleHidden = $('#workspaceToggleHidden');
    const recentGroup = $('#workspaceRecentGroup');
    const recentList = $('#workspaceRecentList');

    async function removeRecentFolder(id) {
      try {
        await P4.removeRecentFolder(id);
      } catch (err) {
        setStatus(`최근 폴더 제거 실패: ${errText(err)}`);
        return;
      }
      const row = [...recentList.children].find((item) => item.dataset.recentId === id);
      if (!row) return;
      if (row.contains(document.activeElement)) {
        const neighbor = row.nextElementSibling ?? row.previousElementSibling;
        (neighbor?.firstElementChild ?? toggleHidden).focus();
      }
      row.remove();
      recentGroup.hidden = recentList.children.length === 0;
    }

    function open(last = false) {
      const { activeFolderId, recent } = P4.getSessionView();
      collapseAll.disabled = !$('#tree .dir[aria-expanded="true"]');
      pickFolder.querySelector('kbd').textContent = shortcutLabel('⇧O');
      toggleHidden.querySelector('span').textContent = showHidden ? '숨김 폴더 숨기기' : '숨김 폴더 표시';
      toggleHidden.querySelector('kbd').textContent = shortcutLabel('⇧.');
      const folders = recent.filter((entry) => entry.folder);
      const others = folders.filter((entry) => entry.id !== activeFolderId);
      recentGroup.hidden = others.length === 0;
      recentList.replaceChildren(...others.map((entry) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'app-menu-item workspace-recent-item';
        button.setAttribute('role', 'menuitem');
        button.tabIndex = -1;
        const name = document.createElement('span');
        name.textContent = entry.name;
        button.append(name);
        button.title = entry.name;
        if (entry.parentName && folders.some((other) => other.id !== entry.id && other.name === entry.name)) {
          const parent = document.createElement('span');
          parent.className = 'workspace-recent-parent';
          parent.textContent = entry.parentName;
          button.append(parent);
          button.title = `${entry.parentName} / ${entry.name}`;
        }
        button.onclick = () => { closePopupMenu(true); P4.openRecent(entry.id); };

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'icon-btn icon-sm workspace-recent-remove';
        remove.setAttribute('role', 'menuitem');
        remove.tabIndex = -1;
        remove.title = '최근 목록에서 제거';
        remove.setAttribute('aria-label', `최근 목록에서 ${button.title} 제거`);
        remove.append(icon('i-close'));
        remove.onclick = () => removeRecentFolder(entry.id);

        const row = document.createElement('div');
        row.className = 'workspace-recent-row';
        row.dataset.recentId = entry.id;
        row.append(button, remove);
        return row;
      }));
      showPopupMenu(menu, trigger, { last });
    }
    trigger.onclick = () => { if (menu.hidden) open(); else closePopupMenu(true); };
    trigger.onkeydown = (e) => {
      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      open(e.key === 'ArrowUp');
    };
    pickFolder.onclick = () => {
      closePopupMenu(true);
      invoke('pick_folder').catch((e) => setStatus(errText(e)));
    };
    toggleHidden.onclick = () => {
      closePopupMenu(true);
      toggleShowHidden();
    };
    collapseAll.onclick = () => {
      closePopupMenu(true);
      const pending = [...(data?.nodes ?? [])];
      while (pending.length) {
        const node = pending.pop();
        if (!node.dir) continue;
        collapsed.add(node.rel);
        for (const child of node.children) pending.push(child);
      }
      render();
    };
  }

  function setShowHidden(on, notify = true, persist = true) {
    showHidden = !!on;
    try { localStorage.setItem('mdv.showHidden', showHidden ? '1' : '0'); } catch {}
    if (notify) onToggleHidden(showHidden, persist);
  }

  function toggleShowHidden() {
    setShowHidden(!showHidden, true, true);
  }

  function annotateFileCounts(nodes) {
    let total = 0;
    for (const n of nodes) {
      if (n.dir) {
        n._fileCount = annotateFileCounts(n.children || []);
        total += n._fileCount;
      } else {
        total += 1;
      }
    }
    return total;
  }

  function setData(tree) {
    if (data?.rootGen !== tree.rootGen) {
      collapsed.clear();
      if (!$('#treeCtxMenu').hidden) closePopupMenu(true);
    }
    annotateFileCounts(tree.nodes || []);
    data = tree;
    loadingRoot = null;
    render();
  }
  function setLoading(rootName) {
    if (!$('#treeCtxMenu').hidden) closePopupMenu(true);
    collapsed.clear();
    nodeByRel.clear();
    data = null;
    loadingRoot = rootName || '문서';
    render();
  }
  function setActive(rel) {
    activeRel = rel || '';
    // 현재 문서의 상위 폴더는 자동으로 펼친다
    const parts = activeRel.split('/');
    let unfolded = false;
    for (let i = 1; i < parts.length; i++) {
      if (collapsed.delete(parts.slice(0, i).join('/'))) unfolded = true;
    }
    if (unfolded || !data) {
      render();
      return;
    }
    // 펼칠 폴더가 없으면 전체 DOM을 다시 만들지 않고 활성 표시만 제자리 갱신한다.
    const box = document.getElementById('tree');
    for (const prev of box.querySelectorAll('.tree-row.active')) {
      prev.classList.remove('active');
      prev.removeAttribute('aria-current');
    }
    if (activeRel) {
      const next = visibleRows().find((r) => r.dataset.rel === activeRel);
      if (next) {
        next.classList.add('active');
        next.setAttribute('aria-current', 'page');
      }
    }
  }

  let focusRel = null;   // 키보드 포커스가 있던 항목 (다시 그려도 유지)

  function render() {
    const box = document.getElementById('tree');
    const had = box.contains(document.activeElement);
    const head = document.getElementById('treeRoot');
    $('#btnNewDoc').disabled = !data;
    nodeByRel.clear();
    box.replaceChildren();
    if (!data) {
      head.textContent = loadingRoot || '문서';
      const p = document.createElement('p');
      p.className = 'muted side-empty';
      p.textContent = loadingRoot ? '문서 목록을 불러오는 중…' : '문서나 폴더를 열면 목록이 표시됩니다.';
      box.appendChild(p);
      if (had) $('#btnWorkspaceMenu').focus();
      return;
    }
    head.textContent = data.rootName || '문서';
    head.title = head.textContent;
    const ul = list(data.nodes, 0);
    if (ul.childElementCount === 0) {
      const p = document.createElement('p');
      p.className = 'muted side-empty';
      p.textContent = 'Markdown 문서가 없습니다';
      box.appendChild(p);
    } else box.appendChild(ul);
    if (data.truncated) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = '항목이 많아 일부만 표시합니다';
      box.appendChild(p);
    }
    // 한 항목만 Tab으로 들어올 수 있게 (현재 문서 → 마지막 포커스 → 첫 항목)
    const rows = visibleRows();
    const target = rows.find((r) => r.dataset.rel === focusRel) || rows.find((r) => r.dataset.rel === activeRel) || rows[0];
    if (target) {
      target.tabIndex = 0;
      if (had) target.focus();
    } else if (had) $('#btnWorkspaceMenu').focus();
  }

  function visibleRows() { return [...document.querySelectorAll('#tree .tree-row')]; }

  function activate(rel, dir) {
    if (dir) {
      if (collapsed.has(rel)) collapsed.delete(rel); else collapsed.add(rel);
      render();
    } else onOpen(rel, { newTab: true });
  }

  /** WAI-ARIA 트리 키보드 조작: ↑↓ 이동, → 펼치기/첫 자식, ← 접기/부모, Enter·Space 열기, Home·End */
  function onKey(e) {
    const row = e.target.closest('.tree-row');
    if (!row) return;
    const rows = visibleRows();
    const i = rows.indexOf(row);
    const rel = row.dataset.rel, dir = !!row.dataset.dir;
    const move = (r) => { if (!r) return; rows.forEach((x) => { x.tabIndex = -1; }); r.tabIndex = 0; r.focus(); focusRel = r.dataset.rel; };
    const parentRel = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : null;
    switch (e.key) {
      case 'ArrowDown': move(rows[i + 1]); break;
      case 'ArrowUp': move(rows[i - 1]); break;
      case 'Home': move(rows[0]); break;
      case 'End': move(rows[rows.length - 1]); break;
      case 'ArrowRight':
        if (dir && collapsed.has(rel)) { focusRel = rel; activate(rel, true); }
        else if (dir) move(rows[i + 1]);
        break;
      case 'ArrowLeft':
        if (dir && !collapsed.has(rel)) { focusRel = rel; activate(rel, true); }
        else if (parentRel) move(rows.find((r) => r.dataset.rel === parentRel));
        break;
      case 'Enter': case ' ': focusRel = rel; activate(rel, dir); break;
      default: return;
    }
    e.preventDefault();
  }

  function list(nodes, depth) {
    const ul = document.createElement('ul');
    ul.className = 'tree-list' + (depth > 0 ? ' nested' : '');
    ul.setAttribute('role', depth > 0 ? 'group' : 'tree');
    // 들여쓰기 안내선: 부모 폴더의 펼침 화살표 아래에 세로선
    for (const n of nodes) {
      const li = document.createElement('li');
      const row = document.createElement('div');
      row.className = 'tree-row' + (n.dir ? ' dir' : ' file') + (n.rel === activeRel ? ' active' : '');
      row.style.paddingLeft = `${INDENT_BASE + depth * INDENT}px`;
      row.setAttribute('role', 'treeitem');
      row.dataset.rel = n.rel;
      row.dataset.dir = n.dir ? '1' : '';
      row.tabIndex = -1;
      const open = n.dir && !collapsed.has(n.rel);
      if (n.dir) row.setAttribute('aria-expanded', String(!!open));
      if (n.rel === activeRel) row.setAttribute('aria-current', 'page');
      const twisty = document.createElement('span');
      twisty.className = 'twisty' + (open ? ' open' : '');
      if (n.dir) twisty.appendChild(icon('i-chevron', 'chev'));
      const label = document.createElement('span');
      label.className = 'label';
      const extension = !n.dir && n.name.match(/\.(?:md|markdown)$/i)?.[0];
      label.textContent = extension ? n.name.slice(0, -extension.length) : n.name;
      if (extension) {
        const suffix = document.createElement('span');
        suffix.className = 'tree-extension';
        suffix.textContent = extension;
        label.append(suffix);
      }
      row.title = n.dir ? n.rel : `${n.title ? `${n.title}\n` : ''}${n.rel}${n.status ? `\n상태: ${n.status}` : ''}`;
      row.append(twisty, icon(n.dir ? (open ? 'i-folder-open' : 'i-folder') : 'i-file'), label);
      if (n.dir) row.title = `${n.rel} · 문서 ${countFiles(n)}개`;
      row.setAttribute('aria-label', n.status ? `${n.name} · ${n.status}` : n.name);
      nodeByRel.set(n.rel, n);
      row.setAttribute('aria-haspopup', 'menu');
      li.appendChild(row);
      if (n.dir && open) li.appendChild(list(n.children, depth + 1));
      ul.appendChild(li);
    }
    return ul;
  }

  function countFiles(n) {
    return typeof n._fileCount === 'number'
      ? n._fileCount
      : n.children.reduce((sum, c) => sum + (c.dir ? countFiles(c) : 1), 0);
  }

  function icon(id, cls = 'ico') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', cls);
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${id}`);
    svg.appendChild(use);
    return svg;
  }

  async function copyItem(rel, rootGen, asFile) {
    try {
      await invoke('copy_tree_item', { rel, rootGen, asFile });
      setStatus(asFile ? '파일을 복사했습니다' : '절대 경로를 복사했습니다');
    } catch (err) {
      setStatus(errText(err));
    }
  }

  function showContextMenu(x, y, node) {
    const m = document.getElementById('treeCtxMenu');
    const rootGen = data.rootGen;
    closePopupMenu();
    focusRel = node.rel;
    const dirRel = node.dir ? node.rel : (node.rel.includes('/') ? node.rel.slice(0, node.rel.lastIndexOf('/')) : '');
    const revealLabel = state.platform === 'macos' ? 'Finder에서 보기' :
      state.platform === 'windows' ? '파일 탐색기에서 보기' : '파일 관리자에서 보기';
    const items = [
      { label: revealLabel, action: () => invoke('reveal_path', { rel: node.rel }).catch((e) => setStatus(errText(e))) },
      { label: '절대 경로 복사', action: () => copyItem(node.rel, rootGen, false) },
      { label: '여기에 새 문서 만들기', action: () => createDocument(dirRel) },
    ];
    if (!node.dir) {
      items.unshift(
        { label: '새 탭에서 열기', action: () => onOpen(node.rel, { newTab: true }) },
        { label: '파일 복사', action: () => copyItem(node.rel, rootGen, true) },
      );
    }
    m.replaceChildren();
    for (const it of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'app-menu-item';
      b.setAttribute('role', 'menuitem');
      b.tabIndex = -1;
      b.textContent = it.label;
      b.onclick = () => { closePopupMenu(true); it.action(); };
      m.appendChild(b);
    }
    const restore = () => {
      const rows = visibleRows();
      const target = rows.find((r) => r.dataset.rel === node.rel);
      if (target) rows.forEach((r) => { r.tabIndex = r === target ? 0 : -1; });
      (target || $('#btnWorkspaceMenu')).focus();
    };
    m.style.left = `${Math.max(4, Math.min(x, window.innerWidth - 210))}px`;
    showPopupMenu(m, null, { restore });
    m.style.top = `${Math.max(4, Math.min(y, window.innerHeight - m.offsetHeight - 4))}px`;
  }

  function setCreateDocError(message) {
    const error = $('#createDocError');
    error.textContent = message;
    error.hidden = !message;
    const input = $('#createDocName');
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  function updateCreateDocHint() {
    const name = $('#createDocName').value.trim();
    $('#createDocHint').textContent = name && !/.+\.(md|markdown)$/i.test(name)
      ? `만들 파일 · ${name}.md`
      : '확장자를 생략하면 .md가 붙습니다.';
  }

  function createDocument(dirRel) {
    const dialog = $('#createDocDialog');
    if (!data || dialog.open) return;
    createTarget = { dirRel, tree: data };
    const location = $('#createDocLocation');
    location.textContent = [data.rootName || '작업 폴더', dirRel].filter(Boolean).join('/');
    const input = $('#createDocName');
    input.value = 'untitled.md';
    setCreateDocError('');
    updateCreateDocHint();
    dialog.showModal();
    input.focus();
    input.setSelectionRange(0, input.value.length - 3);
  }

  function allFiles() {
    const out = [];
    const walk = (nodes) => {
      for (const n of nodes || []) {
        if (n.dir) walk(n.children);
        else out.push({ rel: n.rel, name: n.name, title: n.title || '', status: n.status || '' });
      }
    };
    if (data?.nodes) walk(data.nodes);
    return out;
  }

  function initResize() {
    const handle = document.getElementById('sideResize');
    const layout = document.getElementById('layout');
    const sidebar = $('#sidebar');
    const sideMax = parseFloat(getComputedStyle(layout).getPropertyValue('--side-max'));
    const minWidth = () => typeof sideMinWidth === 'function' ? sideMinWidth() : 160;
    const maxWidth = () => Math.max(minWidth(), Math.min(sideMax, parseFloat(getComputedStyle(layout).getPropertyValue('--side-limit')) || sideMax));
    const setWidth = (width, persist) => {
      const css = `${Math.round(Math.min(maxWidth(), Math.max(minWidth(), width)))}px`;
      layout.style.setProperty('--side-w', css);
      if (!persist) return;
      try { localStorage.setItem('mdv.sideWidth', css); } catch {}
      P4.saveSession({ sideWidth: css });
    };
    handle.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
      e.preventDefault();
      const target = e.key === 'Home' ? minWidth() : e.key === 'End' ? maxWidth() : sidebar.offsetWidth + (e.key === 'ArrowRight' ? 16 : -16);
      setWidth(target, true);
    });
    const resizeObserver = new ResizeObserver(() => {
      handle.setAttribute('aria-valuemin', String(minWidth()));
      handle.setAttribute('aria-valuenow', String(sidebar.offsetWidth));
      handle.setAttribute('aria-valuemax', String(maxWidth()));
    });
    resizeObserver.observe(sidebar);
    resizeObserver.observe(layout);
    resizeObserver.observe($('#modeTools'));
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || layout.hasAttribute('data-resizing-panel')) return;
      e.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(e.pointerId);
      layout.dataset.resizingPanel = 'left';
      const start = sidebar.offsetWidth - e.clientX;
      const previous = layout.style.getPropertyValue('--side-w');
      const move = (ev) => { if (ev.pointerId === e.pointerId) setWidth(ev.clientX + start, false); };
      const end = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', end);
        handle.removeEventListener('pointercancel', end);
        handle.removeEventListener('lostpointercapture', end);
        delete layout.dataset.resizingPanel;
        if (ev.type === 'pointerup' && ev.clientX !== e.clientX) setWidth(ev.clientX + start, true);
        else layout.style.setProperty('--side-w', previous);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
      handle.addEventListener('lostpointercapture', end);
    });
    try {
      const w = localStorage.getItem('mdv.sideWidth');
      if (w) layout.style.setProperty('--side-w', w);
    } catch {}
  }

  return { init, setData, setLoading, setActive, setShowHidden, toggleShowHidden, isShowHidden: () => showHidden, allFiles };
})();
