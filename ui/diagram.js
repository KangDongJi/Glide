// Mermaid 다이어그램 렌더링, 오류 격리, 캐시, 줌·팬, 원본 기준 내보내기 (SPEC §4.4, §5.1, §5.2).
'use strict';

const Diagram = (() => {
  const CONFIG_VERSION = 'v1-strict';
  const MAX_CACHE = 150;
  const MAX_CACHE_BYTES = 16 * 1024 * 1024;
  const cache = new Map(); // key -> { svgText, box: { x, y, width, height }, model, bytes }
  let cacheBytes = 0;

  let renderGen = 0;
  let lastInitKey = '';
  let errorConfirmTimer = null;
  let uidCounter = 0;
  let mermaidQueue = Promise.resolve();
  const activeCards = new Set(); // 현재 본문에 연결된 .mermaid-card
  let panObserver = null;

  /* ---------- Mermaid 버전별 SVG 어댑터 (Mermaid 11.x 격리, SPEC §4.7 · §10 P3b ⑨) ---------- */
  const MermaidAdapter = (() => {
    const VERSION = '11.17.x';
    const norm = (s) => String(s || '').replace(/[^0-9A-Za-z\uAC00-\uD7A3]/g, '').toUpperCase();

    function entityGroups(svgEl) {
      if (!svgEl) return [];
      // Mermaid 11.17+ 통합 렌더러: `<g class="node ..." id="<diagramId>-entity-<name>-<idx>">`
      // Mermaid 11.4.x 레거시 렌더러: `<g id="entity-<name>-<uuid>">`
      const all = [...svgEl.querySelectorAll('g.node[id*="-entity-"], g[id^="entity-"]')].filter(
        (g) => !g.id.endsWith('-background'),
      );
      return all.filter((g) => !all.some((other) => other !== g && other.contains(g)));
    }

    function rawEntityKey(g) {
      const id = g.id || '';
      const idx = id.indexOf('entity-');
      const tail = idx >= 0 ? id.slice(idx + 'entity-'.length) : id;
      return tail
        .replace(/-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i, '')
        .replace(/-\d+$/, '');
    }

    function parseEdgeDataId(dataId, entityIdByFullKey) {
      // Mermaid 11.17+ 통합 ER 간선 data-id: `id_entity-USERS-0_entity-ORDERS-1_0`
      if (!dataId || !dataId.startsWith('id_')) return null;
      const body = dataId.slice(3).replace(/_\d+$/, '');
      const fullKeys = [...entityIdByFullKey.keys()];
      for (const ka of fullKeys) {
        if (body.startsWith(ka + '_')) {
          const rest = body.slice(ka.length + 1);
          if (entityIdByFullKey.has(rest)) {
            return { a: entityIdByFullKey.get(ka), b: entityIdByFullKey.get(rest) };
          }
        }
      }
      return null;
    }

    function screenPt(path, len) {
      const p = path.getPointAtLength(len);
      const m = path.getScreenCTM();
      if (!m) return { x: p.x, y: p.y };
      return { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f };
    }

    function boxDistance(pt, rect) {
      const dx = Math.max(rect.left - pt.x, 0, pt.x - rect.right);
      const dy = Math.max(rect.top - pt.y, 0, pt.y - rect.bottom);
      return Math.hypot(dx, dy);
    }

    function nearestEntity(pt, boxes) {
      let best = null, bestDist = Infinity, secondDist = Infinity;
      for (const b of boxes) {
        const d = boxDistance(pt, b.rect);
        if (d < bestDist) {
          secondDist = bestDist;
          bestDist = d;
          best = b.id;
        } else if (d < secondDist) {
          secondDist = d;
        }
      }
      // 끝점이 어느 상자에도 가깝지 않거나 두 상자에 거의 같은 거리로 모호하면 실패 판정
      if (!best || bestDist > 96) return { id: null, ambiguous: true };
      if (boxes.length > 1 && bestDist > 4 && (secondDist - bestDist) < 4) return { id: null, ambiguous: true };
      return { id: best, ambiguous: false };
    }

    /**
     * 모델의 테이블 ID와 Mermaid 11.x ER SVG 요소를 대응시킨다.
     * 매핑이 모호하면(동일 정규화 이름 충돌, 중복 매칭, 선 끝점 모호) ok:false를 돌려 강조만 끄게 한다.
     */
    function mapErSvg(svgEl, model) {
      const tables = model?.tables || [];
      const entityMap = new Map();
      const groupToId = new Map();
      const entityIdByFullKey = new Map();
      if (!svgEl || !tables.length) {
        return { version: VERSION, ok: false, reason: '테이블 정보가 없습니다', entityMap, groupToId, edges: [], labels: [] };
      }

      // 1. 모델 테이블 간 정규화 키 충돌 검사 (예: USER_ID vs USERID는 Mermaid SVG id에서 모호)
      const normCounts = new Map();
      for (const t of tables) {
        const k = norm(t.id);
        if (!k) return { version: VERSION, ok: false, reason: '비어 있는 엔티티 ID가 있습니다', entityMap, groupToId, edges: [], labels: [] };
        normCounts.set(k, (normCounts.get(k) || 0) + 1);
      }
      for (const [k, cnt] of normCounts) {
        if (cnt > 1) {
          return { version: VERSION, ok: false, reason: `엔티티 ID 정규화 충돌(${k})로 매핑이 모호합니다`, entityMap, groupToId, edges: [], labels: [] };
        }
      }

      // 2. SVG 엔티티 그룹 ↔ 모델 테이블 1:1 매칭
      const groups = entityGroups(svgEl);
      for (const g of groups) {
        const raw = rawEntityKey(g);
        let hits = tables.filter((t) => t.id === raw);
        if (!hits.length) hits = tables.filter((t) => t.id.toLowerCase() === raw.toLowerCase());
        if (!hits.length) {
          const nk = norm(raw);
          hits = tables.filter((t) => norm(t.id) === nk);
        }
        if (hits.length !== 1) {
          return { version: VERSION, ok: false, reason: `SVG 엔티티(${raw}) 대응이 모호합니다`, entityMap, groupToId, edges: [], labels: [] };
        }
        const tid = hits[0].id;
        if (entityMap.has(tid)) {
          return { version: VERSION, ok: false, reason: `엔티티(${tid})에 SVG 요소가 중복 대응됩니다`, entityMap, groupToId, edges: [], labels: [] };
        }
        entityMap.set(tid, g);
        groupToId.set(g, tid);
        const eIdx = (g.id || '').indexOf('entity-');
        if (eIdx >= 0) entityIdByFullKey.set(g.id.slice(eIdx), tid);
      }
      if (entityMap.size !== tables.length) {
        return { version: VERSION, ok: false, reason: '일부 테이블의 SVG 요소를 찾지 못했습니다', entityMap, groupToId, edges: [], labels: [] };
      }

      // 3. 관계선 매칭: data-id 우선(Mermaid 11.17+ 통합 렌더러), 없으면 끝점 기하 판정
      const boxes = [...entityMap.entries()].map(([id, g]) => ({ id, rect: g.getBoundingClientRect() }));
      const hasLayout = boxes.every((b) => b.rect.width > 0 && b.rect.height > 0);
      const lineEls = [...svgEl.querySelectorAll('path.relationshipLine, g.edgePaths path')];
      const edges = [];
      for (const p of lineEls) {
        const byId = parseEdgeDataId(p.getAttribute('data-id') || p.id || '', entityIdByFullKey);
        let L = 0;
        try { L = p.getTotalLength(); } catch {}
        const mid = L > 0 ? screenPt(p, L / 2) : { x: 0, y: 0 };
        if (byId) {
          edges.push({ el: p, a: byId.a, b: byId.b, mid });
          continue;
        }
        if (!hasLayout || !(L > 0)) continue;
        const a = nearestEntity(screenPt(p, 0), boxes);
        const b = nearestEntity(screenPt(p, L), boxes);
        if (a.ambiguous || b.ambiguous) {
          return { version: VERSION, ok: false, reason: '관계선 끝점 판정이 모호합니다', entityMap, groupToId, edges: [], labels: [] };
        }
        edges.push({ el: p, a: a.id, b: b.id, mid });
      }

      // 4. 관계 라벨 매칭
      const labelEls = [...svgEl.querySelectorAll('g.edgeLabel, g.relationshipLabel, text.relationshipLabel')];
      const labels = labelEls.map((el) => {
        const r = el.getBoundingClientRect();
        const c = { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
        let bestIdx = -1, bestD = Infinity;
        edges.forEach((e, idx) => {
          const d = Math.hypot(e.mid.x - c.x, e.mid.y - c.y);
          if (d < bestD) { bestD = d; bestIdx = idx; }
        });
        return { el, edgeIdx: bestD < 80 ? bestIdx : -1 };
      });

      return { version: VERSION, ok: true, entityMap, groupToId, edges, labels };
    }

    // Mermaid 11.17.2의 공개 진입점으로 읽고, 버전에 의존하는 DB 필드는 이곳에서만 다룬다.
    async function readFlow(src) {
      const diagram = await window.mermaid.mermaidAPI.getDiagramFromText(src);
      const db = diagram.db;
      const vertices = db.getVertices();
      const subgraphs = db.getSubGraphs();
      const rendered = db.getData();
      if (!(vertices instanceof Map) || !Array.isArray(subgraphs) || !Array.isArray(rendered.edges)) return null;

      const groups = subgraphs.map((group) => ({
        id: group.id, title: group.title || group.id, nodes: [...group.nodes],
      }));
      const groupIds = new Set(groups.map(({ id }) => id));
      const parent = new Map();
      for (const group of groups) {
        for (const id of group.nodes) parent.set(id, group.id);
      }
      const nodes = [...vertices.values()].filter(({ id }) => !groupIds.has(id)).map((node) => ({
        id: node.id,
        label: String(node.text || node.id),
        shape: node.type || 'square',
        subgraph: parent.get(node.id),
        domId: node.domId,
      }));
      const known = new Set([...nodes.map(({ id }) => id), ...groupIds]);
      const edges = rendered.edges.map((edge) => ({
        id: edge.id, from: edge.start, to: edge.end, label: String(edge.label || ''),
        kind: edge.pattern || 'normal', hidden: edge.pattern === 'invisible',
        bidirectional: edge.arrowTypeStart !== 'none' && edge.arrowTypeEnd !== 'none',
      }));
      if (edges.some(({ from, to }) => !known.has(from) || !known.has(to))) return null;
      if (new Set(edges.map(({ id }) => id)).size !== edges.length) return null;
      return { nodes, edges, groups };
    }

    function mapFlowSvg(svg, model) {
      const groups = new Map();
      for (const el of svg.querySelectorAll('g.node[id]')) {
        const id = el.id;
        groups.set(id, groups.has(id) ? null : el);
      }
      const nodes = new Map();
      for (const node of model.nodes) {
        const el = groups.get(svg.id + '-' + node.domId) || groups.get(node.domId);
        if (!el) return null;
        nodes.set(node.id, el);
      }
      const edges = new Map();
      for (const path of svg.querySelectorAll('path[data-et="edge"][data-id]')) {
        const id = path.getAttribute('data-id');
        if (!edges.has(id)) edges.set(id, []);
        edges.get(id).push(path);
      }
      if (model.edges.some(({ id, hidden }) => !hidden && edges.get(id)?.length !== 1)) return null;
      return { svg, nodes, edges };
    }

    return { VERSION, mapErSvg, entityGroups, rawEntityKey, readFlow, mapFlowSvg };
  })();

  /** 첫 유효 줄이 erDiagram인지 확인 (SPEC §2.6.4, §4.7) */
  function isErDiagramSource(src) {
    const lines = String(src || '').split('\n');
    for (const raw of lines) {
      const l = raw.trim();
      if (!l) continue;
      return /^erDiagram\b/.test(l);
    }
    return false;
  }

  function effectiveTheme() {
    const t = document.documentElement.dataset.theme;
    if (t === 'dark') return 'dark';
    if (t === 'light') return 'light';
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  /** FNV-1a 이중 32비트 해시 (빠른 캐시 키 생성용) */
  function hashText(s) {
    let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
    }
    return (h1 >>> 0).toString(36) + '-' + (h2 >>> 0).toString(36) + '-' + s.length;
  }

  function cacheKey(src, theme, extra = '') {
    return `${hashText(src)}|${theme}|${CONFIG_VERSION}${extra ? '|' + extra : ''}`;
  }

  function cacheGet(key) {
    const v = cache.get(key);
    if (!v) return null;
    // LRU 갱신
    cache.delete(key);
    cache.set(key, v);
    return v;
  }

  function cacheSet(key, val) {
    const prev = cache.get(key);
    if (prev) {
      cacheBytes -= prev.bytes || 0;
      cache.delete(key);
    }
    const bytes = (val.svgText?.length || 0) * 2;
    const entry = { ...val, bytes };
    cache.set(key, entry);
    cacheBytes += bytes;
    while (cache.size > MAX_CACHE || (cacheBytes > MAX_CACHE_BYTES && cache.size > 1)) {
      const oldestKey = cache.keys().next().value;
      const oldest = cache.get(oldestKey);
      cacheBytes -= oldest?.bytes || 0;
      cache.delete(oldestKey);
    }
  }

  function cssVar(name, fallback) {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      if (v) return v;
    } catch {}
    return fallback;
  }

  function mermaidConfig(theme, htmlLabels = true) {
    const dark = theme === 'dark';
    return {
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: dark ? 'dark' : 'default',
      flowchart: { htmlLabels },
      themeVariables: {
        background: cssVar('--doc-bg', ''),
        primaryColor: cssVar('--shell-panel', ''),
        primaryTextColor: cssVar('--doc-text', ''),
        primaryBorderColor: cssVar('--accent', ''),
        lineColor: cssVar('--ui-foreground-muted', ''),
        secondaryColor: cssVar('--shell-sidebar', ''),
        tertiaryColor: cssVar('--doc-code-block-bg', ''),
      },
    };
  }

  function ensureMermaid(theme, htmlLabels = true) {
    if (typeof window.mermaid === 'undefined') return false;
    const initKey = `${theme}|${htmlLabels}|${CONFIG_VERSION}`;
    if (lastInitKey !== initKey) {
      window.mermaid.initialize(mermaidConfig(theme, htmlLabels));
      lastInitKey = initKey;
    }
    return true;
  }

  function isFlowSource(src) {
    return typeof Flowchart !== 'undefined' && !!Flowchart.header(src);
  }

  function cardSource(card, alternate = !!card._flowAlternate) {
    const src = card.dataset.src || '';
    return alternate && isFlowSource(src) ? Flowchart.alternateSource(src) : src;
  }

  // 파싱 DB와 Mermaid 설정을 공유하므로 렌더링·모델 복사를 한 작업으로 직렬화한다.
  function renderMermaid(id, src, theme, { htmlLabels = true, captureFlow = false, restoreTheme } = {}) {
    const render = async () => {
      if (typeof window.mermaid === 'undefined' && typeof Vendor !== 'undefined') {
        await Promise.all([Vendor.mermaid(), Vendor.svgPanZoom().catch(() => {})]);
      }
      if (!ensureMermaid(theme, htmlLabels)) throw new Error('Mermaid 라이브러리를 불러오지 못했습니다');
      try {
        const res = await window.mermaid.render(id, src);
        let model = null;
        if (captureFlow && src.length <= 50_000 && isFlowSource(src)) {
          try { model = await MermaidAdapter.readFlow(src); }
          catch { /* 이미 렌더링한 SVG를 유지하고 탐색 도구만 생략한다. */ }
        }
        return { svgText: inertFlowSvg(src, res.svg), model };
      } finally {
        document.getElementById('d' + id)?.remove();
        if (restoreTheme) ensureMermaid(restoreTheme, true);
      }
    };
    const next = mermaidQueue.then(render);
    mermaidQueue = next.catch(() => {});
    return next;
  }

  // Mermaid의 엄격 모드에서도 URL을 가진 click 지시가 SVG 링크로 남을 수 있다.
  function inertFlowSvg(src, svgText) {
    if (!isFlowSource(src)) return svgText;
    const parsed = new DOMParser().parseFromString(svgText, 'text/html');
    const links = [...parsed.querySelectorAll('svg a')].filter((link) =>
      link.hasAttribute('href') || link.hasAttributeNS('http://www.w3.org/1999/xlink', 'href'));
    if (!links.length) return svgText;
    for (const link of links) {
      link.removeAttribute('href');
      link.removeAttributeNS('http://www.w3.org/1999/xlink', 'href');
    }
    return parsed.body.innerHTML;
  }

  // 같은 SVG를 캐시에서 여러 블록에 붙여도 ID·마커·스타일의 참조가 섞이지 않는다.
  function scopeFlowSvg(svg) {
    const rootId = svg.id;
    const scope = 'mdv-flow-svg-' + (++uidCounter);
    const elements = [svg, ...svg.querySelectorAll('*')];
    const ids = new Map();
    let index = 0;
    for (const el of elements) {
      if (!el.id) continue;
      const scoped = el === svg ? scope : scope + '-' + (++index);
      if (!ids.has(el.id)) ids.set(el.id, scoped);
      el.id = scoped;
    }
    const rewriteUrls = (value) => value.replace(/url\(\s*(["']?)[^'"#)]*#([^'"()\s]+)\1\s*\)/g,
      (all, quote, id) => ids.has(id) ? 'url(#' + ids.get(id) + ')' : all);
    const idRefs = new Set(['aria-labelledby', 'aria-describedby']);
    for (const el of elements) {
      for (const attr of [...el.attributes]) {
        let value = attr.value;
        if (value.includes('url(')) value = rewriteUrls(value);
        if (attr.localName === 'href' && value.startsWith('#') && ids.has(value.slice(1))) {
          value = '#' + ids.get(value.slice(1));
        }
        if (idRefs.has(attr.name)) value = value.split(/\s+/).map((id) => ids.get(id) || id).join(' ');
        if (value !== attr.value) attr.value = value;
      }
      if (el.localName === 'style' && rootId) {
        const selector = new RegExp('#' + rootId.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') + '(?![\\w-])', 'g');
        el.textContent = rewriteUrls(el.textContent.replace(selector, '#' + scope));
      }
    }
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

  function parseViewBox(svgEl) {
    const vb = svgEl.getAttribute('viewBox');
    if (vb) {
      const parts = vb.trim().split(/[\s,]+/).map(Number);
      if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
        return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
      }
    }
    try {
      const b = svgEl.getBBox();
      if (b && b.width > 0 && b.height > 0) {
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      }
    } catch {}
    const w = parseFloat(svgEl.getAttribute('width')) || 600;
    const h = parseFloat(svgEl.getAttribute('height')) || 400;
    return { x: 0, y: 0, width: w, height: h };
  }

  /** 원본 SVG 문자열을 독립 파일·PNG 변환에 쓸 수 있게 명시적 viewBox/크기로 정규화한다 */
  function buildStandaloneSvg(svgText, box, bgColor) {
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const svg = doc.documentElement;
    if (!svg || svg.nodeName.toLowerCase() !== 'svg') return svgText;
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const w = Math.ceil(box.width);
    const h = Math.ceil(box.height);
    svg.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', String(h));
    svg.removeAttribute('style');
    if (bgColor) {
      const rect = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', String(box.x));
      rect.setAttribute('y', String(box.y));
      rect.setAttribute('width', String(box.width));
      rect.setAttribute('height', String(box.height));
      rect.setAttribute('fill', bgColor);
      svg.insertBefore(rect, svg.firstChild);
    }
    return new XMLSerializer().serializeToString(svg);
  }

  async function renderToPngBase64(card) {
    const theme = effectiveTheme();
    const bg = cssVar('--doc-bg', theme === 'dark' ? 'Canvas' : 'Canvas');
    const tryRaster = (svgStr, box) => new Promise((resolve, reject) => {
      const scale = Math.min(2, 4096 / Math.max(box.width || 1, box.height || 1));
      const w = Math.max(1, Math.round(box.width * scale));
      const h = Math.max(1, Math.round(box.height * scale));
      const standalone = buildStandaloneSvg(svgStr, box, bg);
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const url = canvas.toDataURL('image/png');
          resolve({ base64: url.slice('data:image/png;base64,'.length), width: w, height: h });
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error('SVG 이미지 변환 실패'));
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(standalone);
    });

    try {
      return await tryRaster(card._origSvg, card._origBox);
    } catch {
      // WKWebView에서 foreignObject(htmlLabels)가 canvas 오염 오류를 낼 경우 htmlLabels:false로 재렌더링해 내보낸다
      const id = 'mdv-mexp-' + (++uidCounter);
      const { svgText } = await renderMermaid(id, cardSource(card).trim(), theme, { htmlLabels: false, restoreTheme: theme });
      const tpl = document.createElement('template');
      tpl.innerHTML = svgText;
      const svgEl = tpl.content.querySelector('svg');
      const box = svgEl ? parseViewBox(svgEl) : card._origBox;
      return tryRaster(svgText, box);
    }
  }

  function destroyPanZoom(card) {
    if (card._pz) {
      try { card._pz.destroy(); } catch {}
      card._pz = null;
    }
  }

  function ensurePanZoom(card) {
    if (card._pz || typeof window.svgPanZoom !== 'function') return card._pz;
    const svgEl = card.querySelector('.mermaid-stage > svg');
    if (!svgEl || !card.isConnected) return null;
    try {
      // 일반 휠은 페이지 스크롤로 두고, 확대·축소는 Ctrl/Cmd+휠로만 동작한다 (SPEC §10 P3a+ ⑤)
      card._pz = window.svgPanZoom(svgEl, {
        zoomEnabled: true,
        mouseWheelZoomEnabled: false,
        dblClickZoomEnabled: false,
        panEnabled: true,
        controlIconsEnabled: false,
        fit: true,
        center: true,
        minZoom: 0.25,
        maxZoom: 8,
        zoomScaleSensitivity: 0.2,
      });
    } catch {
      card._pz = null;
    }
    return card._pz;
  }

  function resetCardZoom(card) {
    if (!card._pz) return;
    try {
      card._pz.resetZoom();
      card._pz.resetPan();
      card._pz.fit();
      card._pz.center();
    } catch {}
  }

  function resetAllZoom() {
    for (const card of activeCards) {
      if (card.isConnected) resetCardZoom(card);
    }
  }

  function openFullscreen(card) {
    let dialog = document.getElementById('diagramModal');
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.id = 'diagramModal';
      dialog.className = 'diagram-modal';
      const head = document.createElement('div');
      head.className = 'diagram-modal-head';
      const title = document.createElement('span');
      title.textContent = '다이어그램 전체화면';
      const tools = document.createElement('div');
      tools.className = 'diagram-modal-tools';
      const btnIn = makeIconBtn('i-plus', '확대', () => dialog._pz?.zoomIn());
      const btnOut = makeIconBtn('i-minus', '축소', () => dialog._pz?.zoomOut());
      const btnReset = makeBtn('1:1', '리셋', () => { dialog._pz?.resetZoom(); dialog._pz?.resetPan(); dialog._pz?.fit(); dialog._pz?.center(); });
      const btnClose = makeBtn('닫기', '닫기 (Esc)', () => dialog.close());
      tools.append(btnIn, btnOut, btnReset, btnClose);
      head.append(title, tools);
      const stage = document.createElement('div');
      stage.className = 'diagram-modal-stage';
      dialog.append(head, stage);
      dialog.addEventListener('close', () => {
        if (dialog._pz) { try { dialog._pz.destroy(); } catch {} dialog._pz = null; }
        stage.replaceChildren();
      });
      document.body.appendChild(dialog);
    }
    const stage = dialog.querySelector('.diagram-modal-stage');
    stage.replaceChildren();
    if (card._origSvg) {
      const tpl = document.createElement('template');
      tpl.innerHTML = card._origSvg;
      const svgEl = tpl.content.querySelector('svg');
      if (svgEl) {
        svgEl.removeAttribute('style');
        svgEl.setAttribute('width', '100%');
        svgEl.setAttribute('height', '100%');
        stage.appendChild(svgEl);
      }
    }
    dialog.showModal();
    requestAnimationFrame(async () => {
      if (!dialog.open) return;
      if (typeof window.svgPanZoom !== 'function' && typeof Vendor !== 'undefined') {
        try { await Vendor.svgPanZoom(); } catch {}
      }
      if (!dialog.open) return;
      if (dialog._pz) { try { dialog._pz.destroy(); } catch {} dialog._pz = null; }
      const svgEl = stage.querySelector('svg');
      if (svgEl && typeof window.svgPanZoom === 'function') {
        try {
          dialog._pz = window.svgPanZoom(svgEl, {
            zoomEnabled: true, panEnabled: true, controlIconsEnabled: false,
            fit: true, center: true, minZoom: 0.2, maxZoom: 12,
          });
        } catch {}
      }
    });
  }

  function makeBtn(label, title, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'blk-btn';
    b.textContent = label;
    b.title = title;
    b.setAttribute('aria-label', title || label);
    b.onclick = onClick;
    return b;
  }

  function makeIconBtn(symbolId, title, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'blk-btn icon-sm';
    b.title = title;
    b.setAttribute('aria-label', title);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${symbolId}`);
    svg.appendChild(use);
    b.appendChild(svg);
    b.onclick = onClick;
    return b;
  }

  async function copyText(text, okMsg) {
    try {
      await navigator.clipboard.writeText(text);
      if (typeof setStatus === 'function') setStatus(okMsg);
    } catch {
      // 클립보드 API 폴백
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); if (typeof setStatus === 'function') setStatus(okMsg); } catch {}
      ta.remove();
    }
  }

  function createCard(pre, src) {
    const card = document.createElement('div');
    card.className = 'mermaid-card';
    if (pre.dataset.sourcepos) card.dataset.sourcepos = pre.dataset.sourcepos;
    card.dataset.src = src;

    const bar = document.createElement('div');
    bar.className = 'blk-bar';
    const tag = document.createElement('span');
    tag.className = 'blk-lang';
    tag.textContent = 'mermaid';
    const badge = document.createElement('span');
    badge.className = 'mermaid-badge';
    badge.hidden = true;
    const actions = document.createElement('div');
    actions.className = 'blk-actions';
    bar.append(tag, badge, actions);

    const stage = document.createElement('div');
    stage.className = 'mermaid-stage';

    const srcBox = document.createElement('pre');
    srcBox.className = 'mermaid-source';
    srcBox.hidden = true;
    const srcCode = document.createElement('code');
    srcCode.textContent = src;
    srcBox.appendChild(srcCode);

    card.append(bar, stage, srcBox);
    pre.replaceWith(card);
    return card;
  }

  function clearFlowTools(card) {
    const expanded = card._flowTools?.panel.hidden === false;
    card._flowTools?.panel.remove();
    card._flowTools = null;
    return expanded;
  }

  function mountSvg(card, svgText, box, flowModel) {
    const flowExpanded = clearFlowTools(card);
    destroyPanZoom(card);
    card.classList.remove('mermaid-error', 'mermaid-writing');
    card.classList.add('mermaid-ok');
    card._origSvg = svgText;
    card._origBox = box;

    const badge = card.querySelector('.mermaid-badge');
    badge.hidden = true;
    badge.textContent = '';

    const stage = card.querySelector('.mermaid-stage');
    stage.hidden = false;
    const srcBox = card.querySelector('.mermaid-source');
    srcBox.hidden = true;

    // Mermaid securityLevel:'strict' 내장 DOMPurify를 거친 SVG만 삽입
    const tpl = document.createElement('template');
    tpl.innerHTML = svgText;
    const svgEl = tpl.content.querySelector('svg');
    if (!svgEl) {
      mountError(card, '렌더링 결과에 SVG 요소가 없습니다');
      return;
    }
    let flowMapping = null;
    if (isFlowSource(card.dataset.src || '')) {
      try {
        if (flowModel) flowMapping = MermaidAdapter.mapFlowSvg(svgEl, flowModel);
        scopeFlowSvg(svgEl);
      } catch {
        flowMapping = null;
      }
    }
    // viewBox 보장 (SPEC §4.4: 적용 전 원본 SVG·viewBox 보관)
    stage.replaceChildren(svgEl);
    if (!box || !(box.width > 0 && box.height > 0)) {
      box = parseViewBox(svgEl);
      card._origBox = box;
    }
    svgEl.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
    const naturalH = Math.max(140, Math.min(640, Math.ceil(box.height + 24)));
    stage.style.height = `${naturalH}px`;
    svgEl.setAttribute('width', '100%');
    svgEl.setAttribute('height', '100%');
    svgEl.removeAttribute('style');

    const actions = card.querySelector('.blk-actions');
    const btnIn = makeIconBtn('i-plus', '확대 (Ctrl/Cmd+휠)', () => ensurePanZoom(card)?.zoomIn());
    const btnOut = makeIconBtn('i-minus', '축소 (Ctrl/Cmd+휠)', () => ensurePanZoom(card)?.zoomOut());
    const btnReset = makeBtn('1:1', '줌·팬 리셋', () => { ensurePanZoom(card); resetCardZoom(card); });
    const btnFull = makeBtn('전체화면', '전체화면 보기', () => openFullscreen(card));
    const btnSrc = makeBtn('원문', '다이어그램 원문 보기', () => {
      const showSrc = srcBox.hidden;
      srcBox.hidden = !showSrc;
      stage.hidden = showSrc;
      btnSrc.setAttribute('aria-pressed', String(showSrc));
      if (card._flowTools && showSrc) {
        card._flowTools.panel.hidden = true;
        card._flowTools.panelToggle.setAttribute('aria-expanded', 'false');
      }
    });
    btnSrc.classList.add('flowchart-source-view');
    const btnSvg = makeBtn('SVG', '원본 기준 SVG 저장', async () => {
      try {
        const standalone = buildStandaloneSvg(card._origSvg, card._origBox, null);
        await invoke('export_file', {
          kind: 'svg',
          suggestedName: 'diagram.svg',
          dataBase64: utf8ToBase64(standalone),
        });
        if (typeof setStatus === 'function') setStatus('SVG로 저장했습니다');
      } catch (e) {
        if (e?.code !== 'Cancelled' && typeof setStatus === 'function') setStatus(`SVG 저장 실패: ${errText(e)}`);
      }
    });
    const btnPng = makeBtn('PNG', '원본 기준 PNG 저장', async () => {
      try {
        const { base64 } = await renderToPngBase64(card);
        await invoke('export_file', {
          kind: 'png',
          suggestedName: 'diagram.png',
          dataBase64: base64,
        });
        if (typeof setStatus === 'function') setStatus('PNG로 저장했습니다');
      } catch (e) {
        if (e?.code !== 'Cancelled' && typeof setStatus === 'function') setStatus(`PNG 저장 실패: ${errText(e)}`);
      }
    });
    const btnCopyPng = makeBtn('복사', 'PNG 클립보드 복사', async () => {
      try {
        const { base64 } = await renderToPngBase64(card);
        await invoke('copy_png', { pngBase64: base64 });
        if (typeof setStatus === 'function') setStatus('다이어그램 PNG를 복사했습니다');
      } catch (e) {
        if (typeof setStatus === 'function') setStatus(`PNG 복사 실패: ${errText(e)}`);
      }
    });
    const baseActions = [btnIn, btnOut, btnReset, btnFull, btnSrc, btnSvg, btnPng, btnCopyPng];
    actions.replaceChildren(...baseActions);

    // 드래그 팬 준비 + 휠 확대는 Ctrl/Cmd를 누를 때만 (일반 휠은 페이지 스크롤, SPEC §10 P3a+ ⑤)
    if (!card._pzBound) {
      card._pzBound = true;
      stage.addEventListener('pointerdown', () => ensurePanZoom(card), { passive: true });
      stage.addEventListener('wheel', (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const pz = ensurePanZoom(card);
        if (!pz) return;
        const rect = stage.getBoundingClientRect();
        const pt = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        if (typeof pz.zoomAtPointBy === 'function') pz.zoomAtPointBy(factor, pt);
        else if (e.deltaY < 0) pz.zoomIn();
        else pz.zoomOut();
      }, { passive: false });
    }
    if (panObserver) panObserver.observe(card);
    activeCards.add(card);

    if (flowMapping) {
      try {
        const openingLine = Number(card.dataset.sourcepos?.split(':')[0]);
        const lines = Flowchart.sourceLines(card.dataset.src, new Set(flowModel.nodes.map(({ id }) => id)), openingLine);
        const model = { ...flowModel, nodes: flowModel.nodes.map((node) => ({ ...node, line: lines.get(node.id) })) };
        card._flowTools = Flowchart.attach(card, {
          model, mapping: flowMapping, alternate: !!card._flowAlternate, makeBtn,
          expanded: flowExpanded,
          panZoom: () => ensurePanZoom(card),
          toggleDirection: () => renderOne(card, effectiveTheme(), renderGen, false, !card._flowAlternate),
          openSource: typeof openFlowSource === 'function' ? openFlowSource : null,
        });
      } catch {
        card.querySelector('.flowchart-tools')?.remove();
        card.querySelector('.flowchart-toggle')?.remove();
      }
    }

    // 첫 줄이 erDiagram이면 ERD 도구 연결 (SPEC §2.6.4, §4.7)
    if (typeof Erd !== 'undefined' && (card._erdModel || isErDiagramSource(card.dataset.src || ''))) {
      Erd.attach(card, {
        mermaidSrc: card.dataset.src || '',
        model: card._erdModel || null,
        isDdl: !!card._isDdlErd,
      });
    }
  }

  function mountWriting(card, label = '작성 중') {
    clearFlowTools(card);
    destroyPanZoom(card);
    card._origSvg = null;
    card._origBox = null;
    card.classList.remove('mermaid-ok', 'mermaid-error');
    card.classList.add('mermaid-writing');
    const badge = card.querySelector('.mermaid-badge');
    badge.textContent = label;
    badge.hidden = false;
    card.querySelector('.blk-actions').replaceChildren();
    const stage = card.querySelector('.mermaid-stage');
    stage.hidden = true;
    stage.replaceChildren();
    card.querySelector('.mermaid-source').hidden = false;
  }

  function mountError(card, message) {
    clearFlowTools(card);
    destroyPanZoom(card);
    card._origSvg = null;
    card._origBox = null;
    card.classList.remove('mermaid-ok', 'mermaid-writing');
    card.classList.add('mermaid-error');
    const src = card.dataset.src || '';
    const badge = card.querySelector('.mermaid-badge');
    badge.textContent = '구문 오류';
    badge.hidden = false;

    const copyBtn = makeBtn('오류 복사', '오류 메시지와 원문을 함께 복사', () => {
      copyText(`Mermaid 오류:\n${message}\n\n원문:\n${src}`, '오류와 원문을 복사했습니다');
    });
    card.querySelector('.blk-actions').replaceChildren(copyBtn);

    const stage = card.querySelector('.mermaid-stage');
    stage.hidden = false;
    stage.style.height = '';
    const msgEl = document.createElement('div');
    msgEl.className = 'mermaid-err-msg';
    msgEl.textContent = message;
    stage.replaceChildren(msgEl);
    card.querySelector('.mermaid-source').hidden = false;
    // SPEC §4.7: 오류가 나면 ERD 모델·선택·목록·상세를 모두 초기화한다
    if (typeof Erd !== 'undefined') Erd.resetOnError(card);
  }

  async function renderOne(card, theme, gen, isWriting, requestedDirection) {
    const alternate = requestedDirection ?? !!card._flowAlternate;
    const src = cardSource(card, alternate).trim();
    if (!src) {
      mountError(card, '빈 Mermaid 블록입니다');
      return;
    }
    const key = cacheKey(src, theme, alternate ? 'alternate-direction' : '');
    try {
      let rendered = cacheGet(key);
      if (!rendered) {
        const id = 'mdv-m-' + (++uidCounter);
        const { svgText, model } = await renderMermaid(id, src, theme, { captureFlow: true });
        const tpl = document.createElement('template');
        tpl.innerHTML = svgText;
        const svgEl = tpl.content.querySelector('svg');
        const box = svgEl ? parseViewBox(svgEl) : { x: 0, y: 0, width: 600, height: 400 };
        rendered = { svgText, box, model };
        cacheSet(key, rendered);
      }
      if (gen !== renderGen || !card.isConnected) return;
      card._flowAlternate = alternate;
      mountSvg(card, rendered.svgText, rendered.box, rendered.model);
    } catch (err) {
      if (gen !== renderGen || !card.isConnected) return;
      if (requestedDirection !== undefined) {
        if (typeof setStatus === 'function') setStatus('플로차트 방향을 바꾸지 못했습니다');
        return;
      }
      const msg = (err && (err.str || err.message)) ? String(err.str || err.message) : String(err);
      if (isWriting) {
        // SPEC §5.1: 작성 중에는 오류를 깜빡이지 않고 1초 조용할 때 확정
        mountWriting(card, '작성 중');
        card.dataset.pendingError = '1';
        scheduleErrorConfirm();
      } else {
        mountError(card, msg);
      }
    }
  }

  function scheduleErrorConfirm() {
    clearTimeout(errorConfirmTimer);
    errorConfirmTimer = setTimeout(() => {
      flushDeferred();
    }, 1000);
  }

  function cleanupCards(forceAll = false) {
    for (const c of activeCards) {
      if (forceAll || !c.isConnected) {
        panObserver?.unobserve(c);
        c._erdAbort?.abort();
        c._erdAbort = null;
        destroyPanZoom(c);
        activeCards.delete(c);
      }
    }
  }

  function initObserver() {
    if (panObserver || typeof IntersectionObserver !== 'function') return;
    panObserver = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          ensurePanZoom(e.target);
          panObserver.unobserve(e.target);
        }
      }
    }, { root: document.getElementById('content'), rootMargin: '120px' });
  }

  /** 본문 안의 모든 mermaid 코드 블록을 처리한다. 반환: Promise<{total, ok, error, deferred, cacheHits}> */
  async function renderAll(root, opts = {}) {
    const gen = ++renderGen;
    clearTimeout(errorConfirmTimer);
    cleanupCards();
    initObserver();

    const isWriting = !!opts.isWriting;
    const theme = effectiveTheme();
    const lastBlock = opts.lastBlock || null;

    const pres = [...root.querySelectorAll('pre')].filter((pre) => {
      const code = pre.querySelector(':scope > code');
      return code && code.classList.contains('language-mermaid');
    });

    const stats = { total: pres.length, ok: 0, error: 0, deferred: 0, cacheHits: 0 };
    if (pres.length === 0) return stats;

    const pending = [];
    for (const pre of pres) {
      const code = pre.querySelector(':scope > code');
      const src = code.textContent || '';
      const card = createCard(pre, src);
      const isLast = !!(lastBlock && (pre === lastBlock || lastBlock.contains(card)));
      if (isWriting && isLast) {
        mountWriting(card, '작성 중');
        card.dataset.deferred = '1';
        stats.deferred++;
        continue;
      }
      const key = cacheKey(src.trim(), theme);
      const hit = cacheGet(key);
      if (hit) {
        mountSvg(card, hit.svgText, hit.box, hit.model);
        stats.ok++;
        stats.cacheHits++;
      } else {
        pending.push(card);
      }
    }

    // 캐시 미적중 블록만 순차 비동기 렌더링 (블록별 오류 격리)
    for (const card of pending) {
      if (gen !== renderGen) return stats;
      await renderOne(card, theme, gen, isWriting);
      if (card.classList.contains('mermaid-ok')) stats.ok++;
      else if (card.classList.contains('mermaid-error')) stats.error++;
      else if (card.classList.contains('mermaid-writing')) stats.deferred++;
    }

    if (gen === renderGen && typeof opts.onComplete === 'function') opts.onComplete(stats);
    return stats;
  }

  /** 작성 중 종료 또는 1초 정지 후 유예된 Mermaid 블록을 확정 렌더링한다 */
  async function flushDeferred() {
    clearTimeout(errorConfirmTimer);
    const body = document.getElementById('docBody');
    if (!body) return;
    const cards = [...body.querySelectorAll('.mermaid-card[data-deferred], .mermaid-card[data-pending-error]')];
    if (!cards.length) return;
    const gen = ++renderGen;
    const theme = effectiveTheme();
    for (const card of cards) {
      delete card.dataset.deferred;
      delete card.dataset.pendingError;
      if (gen !== renderGen || !card.isConnected) return;
      await renderOne(card, theme, gen, false);
    }
  }

  /** 테마 변경 시 본문의 모든 Mermaid 카드를 새 테마로 다시 그린다 */
  async function onThemeChange() {
    const body = document.getElementById('docBody');
    if (!body) return;
    const cards = [...body.querySelectorAll('.mermaid-card')];
    if (!cards.length) return;
    const gen = ++renderGen;
    const theme = effectiveTheme();
    for (const card of cards) {
      if (card.dataset.deferred) continue;
      if (gen !== renderGen || !card.isConnected) return;
      await renderOne(card, theme, gen, false);
    }
  }

  /** 자체 시험·디버그용: 원본 기준 SVG·PNG 생성 결과와 줌 상태를 검증 */
  async function exportSnapshot(card) {
    const standaloneSvg = buildStandaloneSvg(card._origSvg, card._origBox, null);
    const png = await renderToPngBase64(card);
    return {
      origBox: card._origBox,
      svgHasViewBox: standaloneSvg.includes('viewBox='),
      svgLength: standaloneSvg.length,
      pngWidth: png.width,
      pngHeight: png.height,
      pngBytes: Math.floor(png.base64.length * 3 / 4),
    };
  }

  window.addEventListener('beforeprint', resetAllZoom);
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (!document.documentElement.dataset.theme) onThemeChange();
  });

  /** SQL DDL → ERD 변환 결과를 기존 Mermaid 렌더링·캐시·내보내기 파이프라인으로 표시한다 */
  async function renderErdCard(card, mermaidSrc, erdModel) {
    card.dataset.src = mermaidSrc;
    card._erdModel = erdModel;
    card._isDdlErd = true;
    const srcCode = card.querySelector('.mermaid-source code');
    if (srcCode) srcCode.textContent = mermaidSrc;
    const gen = renderGen;
    const theme = effectiveTheme();
    await renderOne(card, theme, gen, false);
  }

  /** 빈 Mermaid 카드 DOM을 생성한다 (SQL DDL 토글에서 사용) */
  function createStandaloneCard(src = '') {
    const card = document.createElement('div');
    card.className = 'mermaid-card';
    card.dataset.src = src;

    const bar = document.createElement('div');
    bar.className = 'blk-bar';
    const tag = document.createElement('span');
    tag.className = 'blk-lang';
    tag.textContent = 'erd';
    const badge = document.createElement('span');
    badge.className = 'mermaid-badge';
    badge.hidden = true;
    const actions = document.createElement('div');
    actions.className = 'blk-actions';
    bar.append(tag, badge, actions);

    const stage = document.createElement('div');
    stage.className = 'mermaid-stage';

    const srcBox = document.createElement('pre');
    srcBox.className = 'mermaid-source';
    srcBox.hidden = true;
    const srcCode = document.createElement('code');
    srcCode.textContent = src;
    srcBox.appendChild(srcCode);

    card.append(bar, stage, srcBox);
    return card;
  }

  /** 단일 HTML 내보내기용: 라이트(인쇄용) 테마 기준 정화 SVG 문자열을 반환한다 (SPEC §10 P5 ④). */
  async function renderLightSvgForExport(card) {
    if (!card) return '';
    const src = cardSource(card).trim();
    if (!src) return '';
    const build = (svgText, box) => {
      const standalone = buildStandaloneSvg(svgText, box, null);
      if (!isFlowSource(src)) return standalone;
      const parsed = new DOMParser().parseFromString(standalone, 'text/html');
      const svg = parsed.querySelector('svg');
      if (svg) scopeFlowSvg(svg);
      return parsed.body.innerHTML;
    };
    const theme = effectiveTheme();
    if (theme === 'light' && card._origSvg) {
      return build(card._origSvg, card._origBox || { x: 0, y: 0, width: 600, height: 400 });
    }
    const key = cacheKey(src, 'light', card._flowAlternate ? 'alternate-direction' : '');
    const hit = cacheGet(key);
    if (hit) return build(hit.svgText, hit.box);
    const id = 'mdv-mhtml-' + (++uidCounter);
    try {
      const { svgText, model } = await renderMermaid(id, src, 'light', { captureFlow: true, restoreTheme: theme });
      const tpl = document.createElement('template');
      tpl.innerHTML = svgText;
      const svgEl = tpl.content.querySelector('svg');
      const box = svgEl ? parseViewBox(svgEl) : (card._origBox || { x: 0, y: 0, width: 600, height: 400 });
      cacheSet(key, { svgText, box, model });
      return build(svgText, box);
    } catch {
      return card._origSvg ? build(card._origSvg, card._origBox) : '';
    }
  }

  // 라이브 프리뷰 위젯처럼 카드 밖에서 그림만 필요할 때 쓴다. 읽기 화면과 같은 캐시·직렬화·정화 경로를 쓴다.
  async function renderSvgElement(src) {
    const theme = effectiveTheme();
    const key = cacheKey(src, theme, '');
    let rendered = cacheGet(key);
    if (!rendered) {
      const { svgText, model } = await renderMermaid('mdv-m-' + (++uidCounter), src, theme, { captureFlow: true });
      const probe = document.createElement('template');
      probe.innerHTML = svgText;
      const probeSvg = probe.content.querySelector('svg');
      rendered = { svgText, box: probeSvg ? parseViewBox(probeSvg) : { x: 0, y: 0, width: 600, height: 400 }, model };
      cacheSet(key, rendered);
    }
    // Mermaid securityLevel:'strict' 내장 DOMPurify를 거친 SVG만 삽입
    const tpl = document.createElement('template');
    tpl.innerHTML = rendered.svgText;
    const svg = tpl.content.querySelector('svg');
    if (!svg) throw new Error('렌더링 결과에 SVG 요소가 없습니다');
    // 읽기 화면에 같은 그림이 남아 있어도 ID·마커 참조가 섞이지 않게 한다.
    scopeFlowSvg(svg);
    return svg;
  }

  return {
    renderAll,
    renderSvgElement,
    cleanup: () => { renderGen++; clearTimeout(errorConfirmTimer); cleanupCards(true); },
    flushDeferred,
    onThemeChange,
    resetAllZoom,
    resetCardZoom,
    ensurePanZoom,
    exportSnapshot,
    renderLightSvgForExport,
    renderErdCard,
    createStandaloneCard,
    mountError,
    isErDiagramSource,
    MermaidAdapter,
    makeBtn,
    copyText,
    cacheSize: () => cache.size,
  };
})();
