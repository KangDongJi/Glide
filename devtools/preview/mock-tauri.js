// 디자인 미리보기용 Tauri API 모의 객체. 앱 번들에는 포함되지 않는다 (devtools/).
// sample-docs.json은 `cargo run --example render_md`로 앱과 같은 렌더러가 만든 결과다.
(() => {
  'use strict';
  const xhr = new XMLHttpRequest();
  xhr.open('GET', '/devtools/preview/sample-docs.json', false);
  xhr.send();
  const samples = JSON.parse(xhr.responseText);
  const params = new URLSearchParams(location.search);
  const slowStartup = params.has('slowStartup');
  const byRel = {
    'docs/architecture.md': samples[0],
    'docs/adr/007-idempotency.md': samples[1],
    'README.md': samples[2],
    'docs/onboarding.md': samples[3],
    'docs/adr/008-outbox.md': samples[4],
    'docs/preview-cases.md': samples[5],
  };
  const architectureRel = 'docs/architecture.md';
  const changeDemo = params.get('demo') === 'changed';
  const initialRel = !changeDemo && params.get('sample') === 'cases' ? 'docs/preview-cases.md' : architectureRel;
  const changeDemoLines = changeDemo
    ? [...new DOMParser().parseFromString(byRel[architectureRel].html, 'text/html')
      .querySelectorAll('h2[data-sourcepos]')].slice(0, 2).map((heading) => parseInt(heading.dataset.sourcepos, 10))
    : [];
  const tree = {
    rootName: 'payments-docs',
    rootGen: 1,
    truncated: false,
    nodes: [
      { name: 'docs', rel: 'docs', dir: true, children: [
        { name: 'adr', rel: 'docs/adr', dir: true, children: [
          { name: '007-idempotency.md', rel: 'docs/adr/007-idempotency.md', dir: false, title: 'ADR-007 멱등 키 저장소', status: 'approved' },
          { name: '008-outbox.md', rel: 'docs/adr/008-outbox.md', dir: false, title: 'ADR-008 아웃박스 패턴', status: 'draft' },
        ] },
        { name: 'architecture.md', rel: 'docs/architecture.md', dir: false, title: '결제 서비스 아키텍처 설계서', status: 'review' },
        { name: 'onboarding.md', rel: 'docs/onboarding.md', dir: false, title: '온보딩 가이드' },
        { name: 'preview-cases.md', rel: 'docs/preview-cases.md', dir: false, title: 'Glide 미리보기 검증 샘플', status: 'review' },
      ] },
      { name: 'README.md', rel: 'README.md', dir: false, title: '결제 서비스 문서' },
    ],
  };
  const handlers = new Map();
  let docId = 0;
  let nextDocId = 0;
  let activeId = null;
  const tabs = new Map();
  function select(id) {
    const tab = tabs.get(id);
    if (!tab) return false;
    docId = id;
    disk = tab.disk;
    history = tab.history;
    docVersion = tab.version;
    current = disk.rel;
    return true;
  }
  function saveVersion() { tabs.get(docId).version = docVersion; }
  let docVersion = 0;
  let current = initialRel;
  let workspace = tree;
  let activeFolderId = null;
  let requestSeq = 1;
  const openRequests = new Map([[1, initialRel]]);
  const paymentsFolder = { id: 'preview-payments-folder', name: tree.rootName, folder: true };
  const supportFolder = { id: 'preview-support-folder', name: params.get('folder') === 'empty' ? '빈 폴더' : 'support-docs', folder: true };
  const supportNodes = [];
  const folders = [paymentsFolder, supportFolder];
  let sessionPatch = {};
  try { sessionPatch = JSON.parse(localStorage.getItem('mdv.previewSession')) || {}; } catch {}
  const recent = [
    { id: 'preview-architecture', name: 'architecture.md', folder: false, parentName: 'docs' },
    { id: 'preview-adr', name: '007-idempotency.md', folder: false, parentName: 'adr' },
    ...(sessionPatch.recentFolderIds ?? folders.map((folder) => folder.id))
      .map((id) => folders.find((folder) => folder.id === id)).filter(Boolean),
  ];
  const recentRel = new Map([[recent[0].id, architectureRel], [recent[1].id, 'docs/adr/007-idempotency.md']]);
  const savedDocuments = new Map();
  let disk, history;

  function saveSessionPatch() {
    try { localStorage.setItem('mdv.previewSession', JSON.stringify(sessionPatch)); } catch {}
  }

  function saveRecentFolders() {
    sessionPatch.recentFolderIds = recent.filter((entry) => entry.folder).map((entry) => entry.id);
    saveSessionPatch();
  }

  function record(source) {
    const previous = history.at(-1);
    const before = previous?.text.split('\n') ?? [];
    const after = disk.text.split('\n');
    let start = 0, from = before.length, to = after.length;
    while (start < from && start < to && before[start] === after[start]) start++;
    while (from > start && to > start && before[from - 1] === after[to - 1]) { from--; to--; }
    const entry = {
      seq: (previous?.seq ?? 0) + 1, at: Date.now(), source, diskHash: disk.diskHash,
      text: disk.text, added: previous ? to - start : 0, removed: previous ? from - start : 0,
    };
    history.push(entry);
    if (source !== 'open') {
      const { text, ...summary } = entry;
      emit('doc://timeline', {docId, entry: summary, replaced: false});
    }
  }

  function entryFor(id, seq) {
    const entry = id === docId && history?.find(item => item.seq === seq);
    if (!entry) throw {code: 'NotFound', message: '변경 기록 항목을 찾을 수 없습니다'};
    return entry;
  }

  function renderSample(text) {
    const s = byRel[current];
    const body = new DOMParser().parseFromString(s.html, 'text/html').body;
    const lines = text.split('\n');
    for (const item of body.querySelectorAll('li[data-sourcepos]')) {
      const checkbox = item.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox]');
      if (!checkbox) continue;
      const [line, col] = item.dataset.sourcepos.split(/[:-]/).map(Number);
      const marker = lines[line - 1]?.slice(col - 1).match(/^(?:[-+*]|\d+[.)])\s+\[([ xX])\](?:\s|$)/);
      if (marker) checkbox.toggleAttribute('checked', marker[1] !== ' ');
    }
    const originals = s.text.split('\n');
    for (const code of body.querySelectorAll('pre[data-sourcepos] > code')) {
      const [line, col] = code.parentElement.dataset.sourcepos.split(/[:-]/).map(Number);
      const original = StructuredEdit.codeFenceLanguage(originals[line - 1], col);
      const next = StructuredEdit.codeFenceLanguage(lines[line - 1], col);
      if (!original || !next || original.tag === next.tag) continue;
      for (const name of [...code.classList]) {
        if (name.startsWith('language-')) code.classList.remove(name);
      }
      if (next.tag && !/\s/.test(next.tag)) code.classList.add('language-' + next.tag);
    }
    for (const table of body.querySelectorAll('table[data-sourcepos]')) {
      const [from, to] = table.dataset.sourcepos.split('-').map(part => Number.parseInt(part, 10));
      const before = originals.slice(from - 1, to).join('\n');
      const after = lines.slice(from - 1, to).join('\n');
      if (before === after) continue;
      for (const row of table.rows) for (const cell of row.cells) {
        const old = StructuredEdit.tableCell(before, 0, row.rowIndex, cell.cellIndex);
        const next = StructuredEdit.tableCell(after, 0, row.rowIndex, cell.cellIndex);
        if (next && next.source !== old?.source) cell.textContent = next.source.replace(/\\([|\\])/g, '$1');
      }
    }
    return body.innerHTML;
  }

  function sampleFrontmatter(text) {
    const original = byRel[current].frontmatter;
    const range = StructuredEdit.frontmatterRange(text);
    if (!range) return null;
    if (!original?.entries) return original;
    const items = StructuredEdit.properties(text, original.entries);
    const read = item => {
      const raw = item.source;
      if (!raw || /^(?:null|~)$/i.test(raw)) return null;
      if (raw.startsWith('"')) { try { return JSON.parse(raw); } catch { return raw; } }
      if (raw.startsWith("'")) return raw.slice(1, -1).replaceAll("''", "'");
      if (/^(?:true|false)$/i.test(raw)) return raw.toLowerCase() === 'true';
      if (/^[+-]?\d+$/.test(raw)) return Number(raw);
      return raw;
    };
    const entries = original.entries.map(([key, value]) => {
      const values = items.get(key);
      return [key, values?.length ? (Array.isArray(value) ? values.map(read) : read(values[0])) : value];
    });
    return {...original, raw:text.slice(range.from, range.to), entries};
  }
  const emit = (event, payload) => {
    const set = handlers.get(event);
    if (!set) return;
    for (const cb of [...set]) cb({ payload });
  };

  function folderRequest(folder) {
    const requestId = ++requestSeq;
    openRequests.set(requestId, folder);
    return { requestId, name: folder.name, folder: true };
  }

  function useFolder(folder) {
    if (activeFolderId !== folder.id) {
      workspace = { ...tree, rootName: folder.name, rootGen: workspace.rootGen + 1,
        nodes: folder.id === paymentsFolder.id ? tree.nodes : supportNodes };
      activeFolderId = folder.id;
    }
    const index = recent.findIndex((entry) => entry.id === folder.id);
    if (index >= 0) recent.splice(index, 1);
    recent.unshift(folder);
    saveRecentFolders();
    return workspace;
  }

  function loaded(rel, replaceDocId, background = false) {
    const existing = [...tabs.values()].find(tab => tab.disk.rel === rel);
    if (existing) return {docId:existing.disk.docId, alreadyOpen:true};
    const replacedDocId = tabs.has(replaceDocId) ? replaceDocId : null;
    if (tabs.size >= 20 && !replacedDocId) throw {code:'TabLimit', message:'탭을 닫아 주세요'};
    if (replacedDocId) tabs.delete(replacedDocId);
    const s = savedDocuments.get(rel) || byRel[rel] || byRel[architectureRel];
    current = byRel[rel] ? rel : architectureRel;
    docId = ++nextDocId;
    docVersion = 0;
    const parts = current.split('/');
    disk = {
      docId, viewKey: JSON.stringify([activeFolderId, current]), rootGen:workspace.rootGen, replacedDocId,
      name: parts[parts.length - 1], rel: current, dirRel: parts.slice(0, -1).join('/'),
      grant: 'preview', html: s.html, frontmatter: s.frontmatter, diskHash: 'h' + docId,
      text: s.text, textInfo: { ...s.textInfo }, lineCount: s.lineCount, modifiedAt: s.modifiedAt,
    };
    history = [];
    record('open');
    tabs.set(docId, {disk, history, version:docVersion});
    if (!background) activeId = docId;
    return background ? { ...disk, html:null, frontmatter:null } : { ...disk };
  }

  const releasesPage = 'https://github.com/KangDongJi/Glide/releases';
  const demoUpdate = params.get('update') === 'demo';
  const demoInstaller = params.get('update') === 'download';
  const demoUpdateVersion = '0.1.2';
  const demoUpdateKey = 'glide.preview.update';
  let updateChecked = false, updateDownloaded = false, updateFailed = false;
  let appVersionRequest;
  const getVersion = () => demoUpdate && sessionStorage.getItem(demoUpdateKey)
    ? Promise.resolve(demoUpdateVersion)
    : (appVersionRequest ??= fetch('/src-tauri/tauri.conf.json')
      .then((response) => response.json()).then((config) => config.version));
  const renderDelay = Number(new URLSearchParams(location.search).get('renderDelay')) || 0;
  async function invoke(cmd, args = {}) {
    select(args.docId ?? activeId);
    switch (cmd) {
      case 'app_ready':
        await Promise.all(Object.entries(byRel).map(async ([rel, sample]) => {
          try {
            const response = await fetch('/devtools/preview/workspace/' + rel, {method:'HEAD'});
            const stamp = Date.parse(response.headers.get('Last-Modified'));
            if (response.ok && Number.isFinite(stamp)) sample.modifiedAt = Math.floor(stamp / 1000);
          } catch { /* 파일 시각을 알 수 없으면 상태줄에서 생략한다. */ }
        }));
        if (slowStartup) await new Promise((resolve) => setTimeout(resolve, 1600));
        if (params.has('startupError')) throw new Error('시작 실패 시험');
        return {
          localBase: `${location.origin}/mdlocal`, platform: params.get('platform') || 'macos',
          pending: params.get('empty') ? [] : [{ requestId: 1, name: initialRel.split('/').at(-1), folder: false }],
          selftest: false, p2Case: null, p11Case: null, recoveries: [],
        };
      case 'open_doc':
        if (slowStartup) await new Promise((resolve) => setTimeout(resolve, 4000));
        if (params.has('openError')) throw new Error('문서 열기 실패 시험');
        if (!openRequests.has(args.requestId)) throw { message: '이미 사용한 열기 요청입니다' };
        current = openRequests.get(args.requestId);
        openRequests.delete(args.requestId);
        if (activeFolderId !== paymentsFolder.id && args.allowRootSwitch === false) {
          openRequests.set(args.requestId, current);
          throw {code:'RootSwitchRequired', message:'작업 폴더를 바꿔야 합니다'};
        }
        if (activeFolderId !== paymentsFolder.id) {
          tabs.clear(); activeId = null;
        }
        const opened = useFolder(paymentsFolder);
        setTimeout(() => emit('workspace://tree', opened), 0);
        return loaded(current, args.replaceDocId);
      case 'close_doc':
        tabs.delete(args.docId);
        if (activeId === args.docId) activeId = null;
        return null;
      case 'activate_doc':
        if (!tabs.has(args.docId)) throw {code:'NotFound', message:'이미 닫힌 문서입니다'};
        activeId = docId;
        return {docId, version:docVersion, writing:false, missing:false, diskHash:disk.diskHash,
          text:args.render ? disk.text : null, textInfo:disk.textInfo, html:args.render ? disk.html : null,
          frontmatter:disk.frontmatter, lineMap:null};
      case 'open_folder': {
        const folder = openRequests.get(args.requestId);
        if (!folder?.folder) throw { message: '이미 사용한 폴더 열기 요청입니다' };
        const switched = activeFolderId !== folder.id;
        if (switched && args.allowRootSwitch === false) {
          throw {code:'RootSwitchRequired', message:'작업 폴더를 바꿔야 합니다'};
        }
        openRequests.delete(args.requestId);
        const snapshot = useFolder(folder);
        const treeDelay = params.has('treeDelay') ? Math.max(0, Number(params.get('treeDelay')) || 0) : 240;
        setTimeout(() => emit('workspace://tree', snapshot), treeDelay);
        if (switched) { tabs.clear(); activeId = null; }
        return { rootName: snapshot.rootName, rootGen: snapshot.rootGen, switched };
      }
      case 'open_in_root':
        return loaded(args.rel, args.replaceDocId, args.background);
      case 'open_link': {
        const href = String(args.href || '');
        const base = href.startsWith('/') ? [] : current.split('/').slice(0, -1);
        for (const seg of (href.startsWith('/') ? href.slice(1) : href).split('/')) {
          if (seg === '..') base.pop(); else if (seg && seg !== '.') base.push(seg);
        }
        return loaded(base.join('/'), args.replaceDocId);
      }
      case 'render_preview':
        // ?renderDelay=400처럼 지정하면 느린 렌더링을 흉내 낸다.
        if (renderDelay) await new Promise(resolve => setTimeout(resolve, renderDelay));
        return {
          docId: args.docId,
          rev: args.rev,
          html: renderSample(args.text),
          frontmatter: sampleFrontmatter(args.text),
        };
      case 'save_doc_as':
        return null;
      case 'save_doc':
        docVersion += 1;
        disk.text = args.text;
        disk.html = renderSample(disk.text);
        disk.frontmatter = sampleFrontmatter(disk.text);
        disk.diskHash = 'saved-' + docVersion;
        disk.modifiedAt = Math.floor(Date.now() / 1000);
        savedDocuments.set(disk.rel, { ...disk });
        saveVersion();
        record('self');
        return {
          docId: args.docId, rev: args.rev, diskHash: disk.diskHash,
          version: docVersion, textInfo: disk.textInfo, modifiedAt: disk.modifiedAt,
        };
      case 'timeline_list':
        return args.docId === docId ? history.map(({text, ...entry}) => entry) : [];
      case 'timeline_text':
        return {docId, seq: args.seq, text: entryFor(args.docId, args.seq).text};
      case 'timeline_diff': {
        const from = entryFor(args.docId, args.fromSeq).text;
        const to = entryFor(args.docId, args.toSeq).text;
        if (from === to) return {docId, diff: ''};
        const before = from.split('\n');
        const after = to.split('\n');
        const diff = [
          '--- 변경 전', '+++ 변경 후', '@@ -1,' + before.length + ' +1,' + after.length + ' @@',
          ...before.map(line => '-' + line), ...after.map(line => '+' + line),
        ].join('\n');
        return {docId, diff};
      }
      case 'toggle_task': {
        if (args.docId !== docId) throw {code: 'TaskUnavailable', message: '활성 문서를 찾을 수 없습니다'};
        if (args.baseHash !== disk.diskHash) throw {code: 'ConflictDisk', message: '디스크의 문서가 변경되었습니다'};
        const lines = disk.text.split('\n');
        const line = lines[args.line - 1];
        const start = args.col - 1;
        const marker = line?.slice(start).match(/^(?:[-+*]|\d+[.)])\s+\[([ xX])\](?:\s|$)/);
        if (!marker || (marker[1] !== ' ') !== args.expected) {
          throw {code: 'TaskMismatch', message: '체크박스의 원문이 달라졌습니다'};
        }
        const at = start + marker[0].indexOf('[') + 1;
        lines[args.line - 1] = line.slice(0, at) + (args.expected ? ' ' : 'x') + line.slice(at + 1);
        disk.text = lines.join('\n');
        disk.html = renderSample(disk.text);
        disk.diskHash = 'saved-' + (++docVersion);
        saveVersion();
        record('self');
        return {...disk, version: docVersion, modifiedAt: Date.now() / 1000};
      }
      case 'set_code_language': {
        if (args.docId !== docId) throw {code:'CodeLanguageUnavailable', message:'활성 문서를 찾을 수 없습니다'};
        if (args.baseHash !== disk.diskHash) throw {code:'ConflictDisk', message:'디스크의 문서가 변경되었습니다'};
        if (!/^[a-z0-9_+#.\-]{1,48}$/i.test(args.language)) {
          throw {code:'InvalidCodeLanguage', message:'코드 언어 태그가 올바르지 않습니다'};
        }
        const lines = disk.text.split('\n');
        const line = lines[args.line - 1];
        const tag = StructuredEdit.codeFenceLanguage(line, args.col);
        const body = new DOMParser().parseFromString(disk.html, 'text/html');
        const position = `${args.line}:${args.col}-`;
        if (!tag || ![...body.querySelectorAll('pre[data-sourcepos] > code')]
          .some(code => code.parentElement.dataset.sourcepos.startsWith(position))) {
          throw {code:'CodeFenceMismatch', message:'코드 블록의 위치가 바뀌었습니다'};
        }
        lines[args.line - 1] = line.slice(0, tag.from) + args.language + line.slice(tag.to);
        disk.text = lines.join('\n');
        disk.html = renderSample(disk.text);
        disk.diskHash = 'saved-' + (++docVersion);
        disk.modifiedAt = Math.floor(Date.now() / 1000);
        savedDocuments.set(disk.rel, {...disk});
        saveVersion();
        record('self');
        return {...disk, version:docVersion};
      }
      case 'open_in_editor':
        if (args.docId !== docId || !['system', 'vscode', 'cursor', 'zed'].includes(args.editor)) {
          throw {code: 'EditorOpenFailed', message: '열 수 있는 문서나 편집기가 없습니다'};
        }
        return null;
      case 'copy_png':
        return null;
      case 'export_file':
        return { name: args.suggestedName || `diagram.${args.kind || 'svg'}` };
      case 'ddl_to_erd':
        return {
          dialect: args.dialect || 'postgresql',
          tables: [
            { id: 'users', name: 'users', displayName: 'users', quoted: false, columns: [{ name: 'id', type: 'BIGINT', nullable: false }], pk: ['id'], uniques: [] },
            { id: 'orders', name: 'orders', displayName: 'orders', quoted: false, columns: [{ name: 'id', type: 'BIGINT', nullable: false }, { name: 'user_id', type: 'BIGINT', nullable: false }], pk: ['id'], uniques: [] },
          ],
          relations: [
            { id: 'R1', child: 'orders', childCols: ['user_id'], parent: 'users', parentCols: ['id'], parentCard: '||', childCard: 'o{', identifying: false, cardinality: '||..o{' },
          ],
          unsupported: [],
          mermaid: 'erDiagram\n  users {\n    BIGINT id PK\n  }\n  orders {\n    BIGINT id PK\n    BIGINT user_id FK\n  }\n  users ||..o{ orders : "user_id"',
        };
      case 'set_show_hidden':
        if (activeFolderId) setTimeout(() => emit('workspace://tree', workspace), 0);
        return null;
      case 'search_workspace': {
        const q = String(args.query || '').trim().toLowerCase();
        const hits = [];
        if (q && activeFolderId === paymentsFolder.id) {
          for (const [rel, doc] of Object.entries(byRel)) {
            const lines = (savedDocuments.get(rel)?.text ?? doc.text ?? '').split('\n');
            const idx = lines.findIndex((line) => line.toLowerCase().includes(q));
            if (idx < 0) continue;
            const preview = lines[idx];
            const col = Array.from(preview.slice(0, preview.toLowerCase().indexOf(q))).length;
            hits.push({ rel, line: idx + 1, col, matchLen: Array.from(q).length, preview });
          }
        }
        setTimeout(() => {
          if (hits.length) emit('search://result', { reqId: args.reqId, hits });
          emit('search://done', { reqId: args.reqId, total: hits.length, truncated: false, indexLimited: false, cancelled: false });
        }, 10);
        return null;
      }
      case 'cancel_search':
      case 'cancel_link_check':
      case 'reveal_path':
      case 'reveal_recovery':
        return null;
      case 'copy_tree_item': {
        if (!activeFolderId || args.rootGen !== workspace.rootGen) {
          throw {message: '작업 폴더가 변경되었습니다'};
        }
        // 브라우저 미리보기에서는 OS 파일 목록 복사를 흉내 낸다.
        if (!args.asFile) {
          const relative = `${workspace.rootName}/${args.rel}`;
          const path = params.get('platform') === 'windows'
            ? `C:\\Glide\\${relative.replaceAll('/', '\\')}` : `/Glide/${relative}`;
          await navigator.clipboard.writeText(path);
        }
        return null;
      }
      case 'session_save': {
        const { tabs: savedTabs, tabRootGen, ...preferences } = args.patch;
        if (savedTabs && activeFolderId && tabRootGen === workspace.rootGen) {
          sessionPatch.workspaceTabs ??= {};
          sessionPatch.workspaceTabs[activeFolderId] = savedTabs;
        }
        Object.assign(sessionPatch, preferences);
        saveSessionPatch();
        return null;
      }
      case 'get_backlinks':
        return { rel: args.rel || current, items: [], indexedDocs: Object.keys(byRel).length, indexLimited: false };
      case 'check_broken_links':
        return { reqId: args.reqId || 1, cancelled: false, totalDocs: Object.keys(byRel).length, items: [], indexLimited: false };
      case 'git_doc_diff': {
        if (current === architectureRel && changeDemoLines.length === 2) {
          const [modified, added] = changeDemoLines;
          const tab = tabs.get(args.docId);
          if (tab?.version === 0) {
            // 처음 본문이 열린 뒤 모의 외부 변경 이벤트를 한 번만 전달한다.
            setTimeout(() => {
              if (tabs.get(args.docId) !== tab || tab.version !== 0) return;
              tab.version++;
              tab.disk.diskHash = `external-${args.docId}`;
              emit('doc://external-change', {
                ...tab.disk, version: tab.version, lineMap: null,
                changedRanges: [{start: modified, len: 1, kind: 'mod'}, {start: added, len: 1, kind: 'add'}],
              });
            }, 0);
          }
          return {
            available: true, status: 'modified', deleted: [],
            modified: [{start: modified, end: modified}], added: [{start: added, end: added}],
          };
        }
        return { available: false, status: 'unavailable', added: [], modified: [], deleted: [] };
      }
      case 'prepare_export_html':
        return {
          html: `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${String(args.title || 'Glide')}</title></head><body><article class="doc">${String(args.bodyHtml || '')}</article></body></html>`,
          embeddedImages: 0,
          skippedImages: 0,
        };
      case 'create_doc': {
        if (!args.name || /[\\/]/.test(args.name)) throw { message: '파일 이름을 확인하세요' };
        const name = /.+\.(md|markdown)$/i.test(args.name) ? args.name : `${args.name}.md`;
        const rel = args.dirRel ? `${args.dirRel}/${name}` : name;
        const findDir = (nodes) => {
          for (const node of nodes) {
            if (!node.dir) continue;
            if (node.rel === args.dirRel) return node.children;
            const children = findDir(node.children);
            if (children) return children;
          }
          return null;
        };
        const target = args.dirRel ? findDir(workspace.nodes) : workspace.nodes;
        if (!target) throw { code: 'NotFound', message: '대상 폴더가 없습니다' };
        if (target.some((node) => node.name === name)) throw { code: 'AlreadyExists', message: '같은 이름의 파일이 이미 있습니다' };
        byRel[rel] = { html: '', frontmatter: null, text: '', lineCount: 0, textInfo: samples[0].textInfo };
        target.push({ name, rel, dir: false });
        emit('workspace://tree', workspace);
        return loaded(rel, args.replaceDocId);
      }
      case 'session_load': {
        const { workspaceTabs, recentFolderIds, ...preferences } = sessionPatch;
        return { ...preferences, tabs: workspaceTabs?.[activeFolderId], recent: recent.slice(), activeFolderId,
          hasLastDoc: false, hasLastRoot: false, anchors: {} };
      }
      case 'session_remove_recent_folder': {
        const index = recent.findIndex((entry) => entry.folder && entry.id === args.id);
        if (index < 0) return null;
        if (args.id === activeFolderId) throw { code: 'InvalidChoice', message: '현재 작업 폴더는 최근 목록에서 제거할 수 없습니다' };
        recent.splice(index, 1);
        saveRecentFolders();
        return null;
      }
      case 'session_open_recent': {
        const folder = recent.find((entry) => entry.folder && entry.id === args.id);
        if (folder) return folderRequest(folder);
        const rel = recentRel.get(args.id);
        if (!rel) throw { message: '최근 문서를 찾을 수 없습니다' };
        const requestId = ++requestSeq;
        openRequests.set(requestId, rel);
        return { requestId, name: rel.split('/').at(-1), folder: false };
      }
      case 'paste_image':
        throw { code: 'ClipboardUnavailable', message: '미리보기에서는 클립보드 이미지 붙여넣기를 지원하지 않습니다' };
      case 'recover_doc':
        return { id: `preview/${disk?.name || 'doc.md'}`, name: disk?.name || 'doc.md', date: '2026-12-04' };
      case 'resolve_conflict': {
        if (!disk) throw { code: 'NotFound', message: '열린 문서가 없습니다' };
        if (args.choice === 'takeDisk' || args.choice === 'keepMine') {
          docVersion++;
          saveVersion();
        }
        return {
          docId: disk.docId, diskHash: disk.diskHash, text: disk.text, textInfo: disk.textInfo,
          diff: args.choice === 'showDiff' ? '--- 디스크본\n+++ 편집본\n' : null,
          version: docVersion,
        };
      }
      case 'allow_remote_images':
        return { base: `${location.origin}/mdlocal/r-preview/${args.docId}/` };
      case 'font_install': {
        const files = {
          'nanum-gothic': ['NanumGothic.ttf', 'NanumGothicBold.ttf'],
          'nanum-square': ['NanumSquareNeoTTF-bRg.ttf', 'NanumSquareNeoTTF-cBd.ttf'],
          'nanum-myeongjo': ['NanumMyeongjo.ttf', 'NanumMyeongjoBold.ttf'],
        };
        if (!Object.hasOwn(files, args.font)) throw { code: 'InvalidChoice', message: '설치할 수 없는 글꼴입니다.' };
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (params.has('fontInstallError')) throw { code: 'FontNetwork', message: '글꼴 다운로드에 실패했습니다. 네트워크 연결을 확인해 주세요.' };
        return { files: files[args.font], alreadyInstalled: false, registered: false };
      }
      case 'mark_edited':
      case 'print_doc':
      case 'set_native_menu_state':
      case 'debug_report':
        return null;
      case 'check_app_update': {
        if (!demoUpdate && !demoInstaller) return { enabled: false, version: null, completed: null, nextCheckIn: 0 };
        const installed = demoUpdate ? sessionStorage.getItem(demoUpdateKey) : null;
        const completed = args.mode === 'status' && installed === 'installed' ? demoUpdateVersion : null;
        if (completed) sessionStorage.setItem(demoUpdateKey, 'shown');
        if (args.mode !== 'status') updateChecked = true;
        return { enabled: true, downloadOnly: demoInstaller, version: !installed && updateChecked ? demoUpdateVersion : null,
          completed, nextCheckIn: installed || updateChecked ? 7 * 24 * 60 * 60 : 0 };
      }
      case 'download_app_update':
      case 'download_release_installer':
        if (!(cmd === 'download_app_update' ? demoUpdate : demoInstaller) || args.version !== demoUpdateVersion) {
          throw { code: 'UpdateUnavailable', message: '설치할 업데이트가 바뀌었습니다.' };
        }
        if (updateDownloaded) return null;
        for (const percent of [25, 50, 75, 100]) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          if (params.has('updateError') && !updateFailed && percent === 50) {
            updateFailed = true;
            throw { code: 'UpdateDownload', message: '다운로드 또는 업데이트 파일 확인에 실패했습니다.' };
          }
          args.progress.onmessage?.(percent);
        }
        updateDownloaded = true;
        return null;
      case 'open_release_download_folder':
        if (!demoInstaller || !updateDownloaded) throw { code: 'UpdateFolder', message: '다운로드 폴더를 열 수 없습니다.' };
        return null;
      case 'install_app_update':
        if (!updateDownloaded || args.version !== demoUpdateVersion) throw { code: 'UpdateUnavailable', message: '설치할 업데이트가 바뀌었습니다.' };
        setTimeout(() => {
          sessionStorage.setItem(demoUpdateKey, 'installed');
          location.reload();
        }, 500);
        return null;
      case 'open_external':
        if (args.url === releasesPage || args.url?.startsWith('https://fonts.google.com/specimen/')) {
          window.open(args.url, '_blank', 'noopener,noreferrer');
        }
        return null;
      case 'pick_open':
        openRequests.set(++requestSeq, architectureRel);
        emit('open://request', { requestId: requestSeq, name: 'architecture.md', folder: false });
        return null;
      case 'pick_folder':
        emit('open://request', folderRequest(params.get('folder') === 'empty' || activeFolderId === paymentsFolder.id ? supportFolder : paymentsFolder));
        return null;
      default:
        console.warn('[mock] 처리하지 않은 명령', cmd, args);
        return null;
    }
  }
  async function listen(event, cb) {
    let set = handlers.get(event);
    if (!set) { set = new Set(); handlers.set(event, set); }
    set.add(cb);
    return () => set.delete(cb);
  }
  let maximized = false;
  const win = {
    show: async () => {},
    onCloseRequested: async () => () => {},
    onResized: async () => () => {},
    destroy: async () => {},
    close: async () => {},
    minimize: async () => {},
    isMaximized: async () => maximized,
    isFullscreen: async () => false,
    toggleMaximize: async () => { maximized = !maximized; },
  };
  window.__TAURI__ = { app: { getVersion }, core: { invoke, Channel: class { onmessage = null; } }, event: { listen }, window: { getCurrentWindow: () => win } };
  window.__MOCK__ = { emit, tree };
})();
