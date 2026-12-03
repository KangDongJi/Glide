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
  };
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
      ] },
      { name: 'README.md', rel: 'README.md', dir: false, title: 'README' },
    ],
  };
  const handlers = {};
  let docId = 0;
  let docVersion = 0;
  let current = 'docs/architecture.md';
  let workspace = tree;
  let activeFolderId = null;
  let requestSeq = 1;
  const openRequests = new Map([[1, current]]);
  const paymentsFolder = { id: 'preview-payments-folder', name: tree.rootName, folder: true };
  const supportFolder = { id: 'preview-support-folder', name: params.get('folder') === 'empty' ? '빈 폴더' : 'support-docs', folder: true };
  const supportNodes = [];
  const recent = [
    { id: 'preview-architecture', name: 'architecture.md', folder: false },
    { id: 'preview-adr', name: '007-idempotency.md', folder: false },
    paymentsFolder,
    supportFolder,
  ];
  const recentRel = new Map([[recent[0].id, current], [recent[1].id, 'docs/adr/007-idempotency.md']]);
  let sessionPatch = {};
  try { sessionPatch = JSON.parse(localStorage.getItem('mdv.previewSession')) || {}; } catch {}
  const emit = (event, payload) => handlers[event] && handlers[event]({ payload });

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
    return workspace;
  }

  function loaded(rel) {
    const s = byRel[rel] || byRel['docs/architecture.md'];
    current = byRel[rel] ? rel : 'docs/architecture.md';
    docId += 1;
    docVersion = 0;
    const parts = current.split('/');
    return {
      docId, name: parts[parts.length - 1], rel: current, dirRel: parts.slice(0, -1).join('/'),
      grant: 'preview', html: s.html, frontmatter: s.frontmatter, diskHash: `h${docId}`,
      text: s.text, textInfo: { ...s.textInfo }, lineCount: s.lineCount,
    };
  }

  async function invoke(cmd, args = {}) {
    switch (cmd) {
      case 'app_ready':
        if (slowStartup) await new Promise((resolve) => setTimeout(resolve, 1600));
        if (params.has('startupError')) throw new Error('시작 실패 시험');
        return {
          localBase: `${location.origin}/mdlocal`, platform: params.get('platform') || 'macos',
          pending: params.get('empty') ? [] : [{ requestId: 1, name: 'architecture.md', folder: false }],
          selftest: false, p2Case: null, recoveries: [],
        };
      case 'open_doc':
        if (slowStartup) await new Promise((resolve) => setTimeout(resolve, 4000));
        if (params.has('openError')) throw new Error('문서 열기 실패 시험');
        if (!openRequests.has(args.requestId)) throw { message: '이미 사용한 열기 요청입니다' };
        current = openRequests.get(args.requestId);
        openRequests.delete(args.requestId);
        const opened = useFolder(paymentsFolder);
        setTimeout(() => emit('workspace://tree', opened), 0);
        return loaded(current);
      case 'open_folder': {
        const folder = openRequests.get(args.requestId);
        if (!folder?.folder) throw { message: '이미 사용한 폴더 열기 요청입니다' };
        openRequests.delete(args.requestId);
        const snapshot = useFolder(folder);
        setTimeout(() => emit('workspace://tree', snapshot), 240);
        return { rootName: snapshot.rootName, rootGen: snapshot.rootGen };
      }
      case 'open_in_root':
        return loaded(args.rel);
      case 'open_link': {
        const href = String(args.href || '');
        const base = href.startsWith('/') ? [] : current.split('/').slice(0, -1);
        for (const seg of (href.startsWith('/') ? href.slice(1) : href).split('/')) {
          if (seg === '..') base.pop(); else if (seg && seg !== '.') base.push(seg);
        }
        return loaded(base.join('/'));
      }
      case 'render_preview':
        return {
          docId: args.docId,
          rev: args.rev,
          html: byRel[current].html,
          frontmatter: byRel[current].frontmatter,
        };
      case 'save_doc':
        docVersion += 1;
        return {
          docId: args.docId,
          rev: args.rev,
          diskHash: `saved${args.rev}`,
          version: docVersion,
          textInfo: { ...byRel[current].textInfo },
        };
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
        if (q) {
          for (const [rel, doc] of Object.entries(byRel)) {
            (doc.text || '').split('\n').forEach((line, idx) => {
              const col = line.toLowerCase().indexOf(q);
              if (col >= 0) hits.push({ rel, line: idx + 1, col, matchLen: q.length, preview: line });
            });
          }
        }
        setTimeout(() => {
          if (hits.length) emit('search://result', { reqId: args.reqId, hits });
          emit('search://done', { reqId: args.reqId, total: hits.length, truncated: false, cancelled: false });
        }, 10);
        return null;
      }
      case 'cancel_search':
      case 'cancel_link_check':
      case 'reveal_path':
      case 'reveal_recovery':
        return null;
      case 'session_save':
        Object.assign(sessionPatch, args.patch);
        try { localStorage.setItem('mdv.previewSession', JSON.stringify(sessionPatch)); } catch {}
        return null;
      case 'get_backlinks':
        return { rel: args.rel || current, items: [], indexedDocs: Object.keys(byRel).length };
      case 'check_broken_links':
        return { reqId: args.reqId || 1, cancelled: false, totalDocs: Object.keys(byRel).length, items: [] };
      case 'git_doc_diff':
        return { available: false, status: 'unavailable', added: [], modified: [], deleted: [] };
      case 'prepare_export_html':
        return {
          html: `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${String(args.title || 'MarkGlide')}</title></head><body><article class="doc">${String(args.bodyHtml || '')}</article></body></html>`,
          embeddedImages: 0,
          skippedImages: 0,
        };
      case 'create_doc': {
        if (!args.name || /[\\/]/.test(args.name)) throw { message: '파일 이름을 확인하세요' };
        const name = /\.(md|markdown)$/i.test(args.name) ? args.name : `${args.name}.md`;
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
        if (!target || target.some((node) => node.name === name)) throw { message: '같은 이름의 파일이 있거나 폴더를 찾을 수 없습니다' };
        byRel[rel] = { html: '', frontmatter: null, text: '', lineCount: 0, textInfo: samples[0].textInfo };
        target.push({ name, rel, dir: false });
        emit('workspace://tree', workspace);
        return loaded(rel);
      }
      case 'session_load':
        return { ...sessionPatch, recent: recent.slice(), activeFolderId, hasLastDoc: false, hasLastRoot: false, anchors: {} };
      case 'session_open_recent': {
        const folder = recent.find((entry) => entry.folder && entry.id === args.id);
        if (folder) return folderRequest(folder);
        const rel = recentRel.get(args.id);
        if (!rel) throw { message: '최근 문서를 찾을 수 없습니다' };
        const requestId = ++requestSeq;
        openRequests.set(requestId, rel);
        return { requestId, name: rel.split('/').at(-1), folder: false };
      }
      case 'allow_remote_images':
        return { base: `${location.origin}/mdlocal/r-preview/${args.docId}/` };
      case 'mark_edited':
      case 'print_doc':
      case 'set_native_menu_state':
      case 'open_external':
        return null;
      case 'pick_open':
        openRequests.set(++requestSeq, 'docs/architecture.md');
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
  async function listen(event, cb) { handlers[event] = cb; return () => {}; }
  let maximized = false;
  const win = {
    show: async () => {},
    onCloseRequested: async () => () => {},
    onResized: async () => () => {},
    destroy: async () => {},
    close: async () => {},
    minimize: async () => {},
    isMaximized: async () => maximized,
    toggleMaximize: async () => { maximized = !maximized; },
  };
  window.__TAURI__ = { core: { invoke }, event: { listen }, window: { getCurrentWindow: () => win } };
  window.__MOCK__ = { emit, tree };
})();
