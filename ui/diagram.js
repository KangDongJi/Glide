// Mermaid 다이어그램 렌더링, 오류 격리, 캐시, 줌·팬, 원본 기준 내보내기 (SPEC §4.4, §5.1, §5.2).
'use strict';

const Diagram = (() => {
  const CONFIG_VERSION = 'v1-strict';
  const MAX_CACHE = 150;
  const cache = new Map(); // key -> { svgText, box: { x, y, width, height } }

  let renderGen = 0;
  let lastInitKey = '';
  let errorConfirmTimer = null;
  let uidCounter = 0;
  const activeCards = new Set(); // 현재 본문에 연결된 .mermaid-card
  let panObserver = null;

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
    if (cache.has(key)) cache.delete(key);
    cache.set(key, val);
    if (cache.size > MAX_CACHE) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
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
        lineColor: cssVar('--doc-text-muted', ''),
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
      if (!ensureMermaid(theme, false)) throw new Error('Mermaid를 불러오지 못했습니다');
      const id = `mdv-mexp-${++uidCounter}`;
      try {
        const res = await window.mermaid.render(id, card.dataset.src || '');
        const tpl = document.createElement('template');
        tpl.innerHTML = res.svg;
        const svgEl = tpl.content.querySelector('svg');
        const box = svgEl ? parseViewBox(svgEl) : card._origBox;
        return await tryRaster(res.svg, box);
      } finally {
        document.getElementById('d' + id)?.remove();
        ensureMermaid(theme, true);
      }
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
    requestAnimationFrame(() => {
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

  function mountSvg(card, svgText, box) {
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
    });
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
    actions.replaceChildren(btnIn, btnOut, btnReset, btnFull, btnSrc, btnSvg, btnPng, btnCopyPng);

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
  }

  function mountWriting(card, label = '작성 중') {
    destroyPanZoom(card);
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
    destroyPanZoom(card);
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
  }

  async function renderOne(card, theme, gen, isWriting) {
    const src = (card.dataset.src || '').trim();
    if (!src) {
      mountError(card, '빈 Mermaid 블록입니다');
      return;
    }
    const key = cacheKey(src, theme);
    const hit = cacheGet(key);
    if (hit) {
      mountSvg(card, hit.svgText, hit.box);
      return;
    }
    if (!ensureMermaid(theme, true)) {
      mountError(card, 'Mermaid 라이브러리를 불러오지 못했습니다');
      return;
    }
    const id = `mdv-m-${++uidCounter}`;
    try {
      const res = await window.mermaid.render(id, src);
      if (gen !== renderGen || !card.isConnected) return;
      const tpl = document.createElement('template');
      tpl.innerHTML = res.svg;
      const svgEl = tpl.content.querySelector('svg');
      const box = svgEl ? parseViewBox(svgEl) : { x: 0, y: 0, width: 600, height: 400 };
      cacheSet(key, { svgText: res.svg, box });
      mountSvg(card, res.svg, box);
    } catch (err) {
      if (gen !== renderGen || !card.isConnected) return;
      const msg = (err && (err.str || err.message)) ? String(err.str || err.message) : String(err);
      if (isWriting) {
        // SPEC §5.1: 작성 중에는 오류를 깜빡이지 않고 1초 조용할 때 확정
        mountWriting(card, '작성 중');
        card.dataset.pendingError = '1';
        scheduleErrorConfirm();
      } else {
        mountError(card, msg);
      }
    } finally {
      document.getElementById('d' + id)?.remove();
    }
  }

  function scheduleErrorConfirm() {
    clearTimeout(errorConfirmTimer);
    errorConfirmTimer = setTimeout(() => {
      flushDeferred();
    }, 1000);
  }

  function cleanupCards() {
    for (const c of activeCards) {
      if (!c.isConnected) {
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
        mountSvg(card, hit.svgText, hit.box);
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

  return {
    renderAll,
    flushDeferred,
    onThemeChange,
    resetAllZoom,
    ensurePanZoom,
    exportSnapshot,
    cacheSize: () => cache.size,
  };
})();
