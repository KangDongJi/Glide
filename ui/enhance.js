// P3a 렌더링 확장: 코드 블록(§4.5), KaTeX(§4.3), 표 복사(§4.6),
// 섹션 도구(§5.4), 변경 내역 하이라이트(§5.5), 미니맵·목차(§3.3), 꼬리 추적(§5.2).
'use strict';

const Enhance = (() => {
  const FOLD_THRESHOLD = 30;
  const SIMPLE_MINIMAP_BYTES = 1024 * 1024; // 1MB 초과 시 간이 미니맵 (SPEC §3.3)
  const MINIMAP_SCALE = 0.22;
  const MINIMAP_PAD = 6;

  let diffEnabled = true;
  let changedBlocks = [];
  let diffIdx = -1;
  let tailFollow = false;
  let ignoringScroll = false;
  // 우측 탐색 설정은 기기별로 저장한다 (SPEC §3.3).
  let minimapEnabled = true;
  try { minimapEnabled = localStorage.getItem('mdv.minimap') !== 'off'; } catch {}
  let fixedTocEnabled = false;
  try { fixedTocEnabled = localStorage.getItem('mdv.fixedToc') === 'on'; } catch {}
  let autoFoldCode = true;
  try { autoFoldCode = localStorage.getItem('mdv.autoFoldCode') !== 'off'; } catch {}
  let rightWidth = 128;
  let mapScale = MINIMAP_SCALE;
  let mapInset = 0;
  let mapFragments = [];
  const MIN_RIGHT_WIDTH = 80, MAX_RIGHT_WIDTH = 160;
  const FIXED_TOC_WIDTH = 216;
  const OUTLINE_RAIL_WIDTH = 34;
  let minimapTimer = null;
  let sourceMinimapRaf = 0;
  let spyRaf = 0;
  let arrivedEl = null;
  let arrivedTimer = null;
  let spyLockUntil = 0;
  let lockedHeading = null;
  let activeHeading = null;
  let tocDirty = true;
  let outlineOffsets = [];
  let cachedMapPalette = null;
  let cachedSourceStyle = null;

  function invalidateMapStyles() {
    cachedMapPalette = null;
    cachedSourceStyle = null;
  }

  async function copyText(text, okMsg) {
    try {
      await navigator.clipboard.writeText(text);
      if (typeof setStatus === 'function') setStatus(okMsg);
    } catch {
      const focused = document.activeElement;
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        setStatus(document.execCommand('copy') ? okMsg : '클립보드에 복사하지 못했습니다');
      } catch {
        setStatus('클립보드에 복사하지 못했습니다');
      } finally {
        ta.remove();
        focused?.focus({preventScroll:true});
      }
    }
  }

  function makeBtn(label, title, onClick, cls = 'blk-btn') {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    if (title) b.title = title;
    b.setAttribute('aria-label', title || label);
    b.onclick = onClick;
    return b;
  }

  function makeSvg(symbolId, cls) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    if (cls) svg.setAttribute('class', cls);
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${symbolId}`);
    svg.appendChild(use);
    return svg;
  }

  function parseRange(el) {
    const sp = el?.dataset?.sourcepos;
    if (!sp) return null;
    const [a, b] = sp.split('-');
    const start = parseInt(a, 10) || 0;
    const end = parseInt(b, 10) || start;
    return start > 0 ? { start, end } : null;
  }

  function extractTitleMeta(meta) {
    if (!meta) return '';
    const m = meta.match(/(?:^|\s)title=(?:"([^"]+)"|'([^']+)'|(\S+))/);
    return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
  }

  function renderCodeLines(code, rawLines, highlightedHtmlLines, isDiff) {
    const lineCount = rawLines.length;
    if (highlightedHtmlLines) {
      // hljs.highlight 출력은 원문을 HTML 이스케이프하고 <span class="hljs-*">만 감싼 결과이므로
      // 줄마다 innerHTML을 파싱하지 않고 단일 문자열로 한 번만 파싱한다.
      const rows = new Array(lineCount);
      for (let i = 0; i < lineCount; i++) {
        let cls = 'code-line';
        if (isDiff) {
          const ln = rawLines[i];
          if (ln.startsWith('+') && !ln.startsWith('+++')) cls += ' diff-add';
          else if (ln.startsWith('-') && !ln.startsWith('---')) cls += ' diff-del';
          else if (ln.startsWith('@@')) cls += ' diff-hunk';
        }
        const bodyHtml = highlightedHtmlLines[i] !== undefined ? (highlightedHtmlLines[i] || ' ') : ' ';
        rows[i] = `<span class="${cls}"><span class="code-ln" aria-hidden="true">${i + 1}</span><span class="code-txt">${bodyHtml}</span></span>`;
      }
      code.innerHTML = rows.join('');
    } else {
      const linesFrag = document.createDocumentFragment();
      for (let i = 0; i < lineCount; i++) {
        const row = document.createElement('span');
        row.className = 'code-line';
        if (isDiff) {
          const ln = rawLines[i];
          if (ln.startsWith('+') && !ln.startsWith('+++')) row.classList.add('diff-add');
          else if (ln.startsWith('-') && !ln.startsWith('---')) row.classList.add('diff-del');
          else if (ln.startsWith('@@')) row.classList.add('diff-hunk');
        }
        const num = document.createElement('span');
        num.className = 'code-ln';
        num.setAttribute('aria-hidden', 'true');
        num.textContent = String(i + 1);

        const body = document.createElement('span');
        body.className = 'code-txt';
        body.textContent = rawLines[i] || ' ';
        row.append(num, body);
        linesFrag.appendChild(row);
      }
      code.replaceChildren(linesFrag);
    }
    code.classList.add('hljs', 'code-numbered');
  }

  /* ---------- 1. 코드 블록 도구 (SPEC §4.5) ---------- */
  function enhanceCodeBlocks(root, doc) {
    const pendingHighlight = [];
    let sourceLines;
    for (const pre of [...root.querySelectorAll('pre')]) {
      const code = pre.querySelector(':scope > code');
      if (!code || code.classList.contains('language-mermaid')) continue;
      if (pre.closest('.code-card')) continue;

      const langMatch = (code.className || '').match(/\blanguage-([a-zA-Z0-9_+#.-]+)/);
      const lang = langMatch ? langMatch[1].toLowerCase() : '';
      const filename = extractTitleMeta(code.dataset.meta || '');
      const raw = code.textContent || '';
      const trimmedEnd = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
      const rawLines = trimmedEnd.length ? trimmedEnd.split('\n') : [''];
      const lineCount = rawLines.length;
      const isDiff = lang === 'diff';

      // 구문 강조: 등록된 언어만 hljs.highlight 호출 (추측 금지, 원문은 textContent 기반)
      let highlightedHtmlLines = null;
      if (lang && typeof window.hljs !== 'undefined' && window.hljs.getLanguage(lang)) {
        try {
          const res = window.hljs.highlight(trimmedEnd, { language: lang, ignoreIllegals: true });
          highlightedHtmlLines = splitHighlightedLines(res.value);
        } catch {}
      } else if (lang && typeof window.hljs === 'undefined' && typeof Vendor !== 'undefined') {
        pendingHighlight.push({ code, lang, trimmedEnd, rawLines, isDiff });
      }

      renderCodeLines(code, rawLines, highlightedHtmlLines, isDiff);

      const card = document.createElement('div');
      card.className = 'code-card';
      if (pre.dataset.sourcepos) card.dataset.sourcepos = pre.dataset.sourcepos;

      const bar = document.createElement('div');
      bar.className = 'blk-bar';
      const metaGroup = document.createElement('div');
      metaGroup.className = 'blk-meta';
      const [line, col] = (pre.dataset.sourcepos || '').split(/[:-]/).map(Number);
      if (doc && line && col) sourceLines ??= (doc.previewText ?? doc.text ?? '').split('\n');
      const hasFence = !!StructuredEdit.codeFenceLanguage(sourceLines?.[line - 1], col);
      const langLabel = document.createElement(hasFence ? 'button' : 'span');
      langLabel.className = hasFence ? 'blk-btn blk-lang blk-lang-edit' : 'blk-lang';
      langLabel.textContent = lang || 'text';
      if (hasFence) {
        langLabel.type = 'button';
        langLabel.setAttribute('aria-label', `코드 언어 변경 (${langLabel.textContent})`);
        langLabel.setAttribute('aria-haspopup', 'menu');
        langLabel.setAttribute('aria-controls', 'codeLanguageList');
        langLabel.setAttribute('aria-expanded', 'false');
        langLabel.append(makeSvg('i-chevron-down'));
      }
      metaGroup.appendChild(langLabel);
      if (filename) {
        const fnEl = document.createElement('span');
        fnEl.className = 'blk-file';
        fnEl.textContent = filename;
        metaGroup.appendChild(fnEl);
      }

      const actions = document.createElement('div');
      actions.className = 'blk-actions';

      let foldBtn = null;
      let expandFooter = null;
      if (lineCount > FOLD_THRESHOLD) {
        const setFolded = (folded) => {
          card.classList.toggle('is-folded', folded);
          foldBtn.textContent = folded ? `펼치기 (${lineCount}줄)` : '접기';
          if (expandFooter) expandFooter.hidden = !folded;
        };
        const toggleFold = () => setFolded(!card.classList.contains('is-folded'));
        foldBtn = makeBtn(autoFoldCode ? `펼치기 (${lineCount}줄)` : '접기', '긴 코드 블록 접기/펼치기', toggleFold);
        actions.appendChild(foldBtn);
        expandFooter = makeBtn(`나머지 ${lineCount - FOLD_THRESHOLD}줄 더 보기`, '전체 코드 펼치기', toggleFold, 'code-more');
        card._setFolded = setFolded;
        setFolded(autoFoldCode);
      }

      const copyBtn = makeBtn('복사', '코드 원문 복사', () => copyText(raw, '코드를 복사했습니다'));
      actions.appendChild(copyBtn);
      bar.append(metaGroup, actions);

      pre.replaceWith(card);
      card.append(bar, pre);
      if (expandFooter) card.appendChild(expandFooter);

      // SPEC §4.7: ```sql 블록에 CREATE TABLE이 있으면 "ERD로 보기" 토글 제공
      if (
        typeof Erd !== 'undefined' &&
        ['sql', 'postgresql', 'postgres', 'mysql', 'sqlite', 'ddl'].includes(lang)
      ) {
        Erd.enhanceSqlCodeCard(card, pre, raw, actions);
      }
    }
    if (!pendingHighlight.length) return Promise.resolve();
    return Vendor.highlight().then(() => {
      if (typeof window.hljs === 'undefined') return;
      for (const item of pendingHighlight) {
        if (!item.code.isConnected || !window.hljs.getLanguage(item.lang)) continue;
        try {
          const res = window.hljs.highlight(item.trimmedEnd, { language: item.lang, ignoreIllegals: true });
          renderCodeLines(item.code, item.rawLines, splitHighlightedLines(res.value), item.isDiff);
        } catch {}
      }
    }).catch(() => {});
  }

  /** hljs HTML 문자열을 줄 단위로 나눌 때 여러 줄에 걸친 <span> 태그를 안전하게 닫고 다시 연다 */
  function splitHighlightedLines(html) {
    const rawLines = html.split('\n');
    const out = [];
    let openTags = [];
    for (const line of rawLines) {
      const prefix = openTags.join('');
      const nextOpen = [...openTags];
      const tagRe = /<(\/?)span(\s+class="[^"]*")?>/g;
      let m;
      while ((m = tagRe.exec(line)) !== null) {
        if (m[1] === '/') nextOpen.pop();
        else nextOpen.push(`<span${m[2] || ''}>`);
      }
      const suffix = '</span>'.repeat(nextOpen.length);
      out.push(prefix + line + suffix);
      openTags = nextOpen;
    }
    return out;
  }

  /* ---------- 2. KaTeX 수식 (SPEC §4.3, §5.2) ---------- */
  function enhanceMath(root, opts = {}) {
    const mathNodes = [...root.querySelectorAll('[data-math-style]')];
    if (!mathNodes.length) return Promise.resolve();
    const run = () => {
      if (typeof window.katex === 'undefined') return;
      const isWriting = !!opts.isWriting;
      const lastBlock = opts.lastBlock || null;
      for (const el of mathNodes) {
        if (!el.isConnected) continue;
        const inLast = !!(lastBlock && (el === lastBlock || lastBlock.contains(el)));
        const raw = el.dataset.mathRaw ?? el.textContent ?? '';
        el.dataset.mathRaw = raw;
        if (isWriting && inLast) {
          el.dataset.mathDeferred = '1';
          el.classList.add('math-deferred');
          el.textContent = raw;
          continue;
        }
        delete el.dataset.mathDeferred;
        el.classList.remove('math-deferred');
        renderMathEl(el, raw);
      }
    };
    if (typeof window.katex !== 'undefined') {
      run();
      return Promise.resolve();
    }
    if (typeof Vendor === 'undefined') return Promise.resolve();
    return Vendor.katex().then(() => { run(); scheduleRightRefresh(); }).catch(() => {});
  }

  function renderMathEl(el, raw) {
    const displayMode = el.dataset.mathStyle === 'display';
    try {
      window.katex.render(raw.trim(), el, {
        displayMode,
        throwOnError: false,
        trust: false,
        strict: 'ignore',
      });
      el.classList.add('math-rendered');
      el.classList.remove('math-show-source');
      el.dataset.mathSourceVisible = '0';
      el.title = '더블클릭해 수식 원문 보기';
      // 원문 보기는 사용자가 명시적으로 요청(더블클릭)할 때만 전환한다 (SPEC §10 P3a+)
      if (!el._mathSrcBound) {
        el._mathSrcBound = true;
        el.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          const curRaw = el.dataset.mathRaw || '';
          if (el.dataset.mathSourceVisible === '1') {
            renderMathEl(el, curRaw);
          } else {
            el.dataset.mathSourceVisible = '1';
            el.classList.remove('math-rendered');
            el.classList.add('math-show-source');
            el.textContent = curRaw;
            el.title = '더블클릭해 수식 렌더링 보기';
          }
        });
      }
    } catch {
      el.textContent = raw;
    }
  }

  function flushDeferredMath() {
    const body = document.getElementById('docBody');
    if (!body) return;
    const deferred = [...body.querySelectorAll('[data-math-deferred]')];
    if (!deferred.length) return;
    const applyAll = () => {
      if (typeof window.katex === 'undefined') return;
      for (const el of deferred) {
        if (!el.isConnected) continue;
        delete el.dataset.mathDeferred;
        el.classList.remove('math-deferred');
        renderMathEl(el, el.dataset.mathRaw || el.textContent || '');
      }
    };
    if (typeof window.katex !== 'undefined') applyAll();
    else if (typeof Vendor !== 'undefined') Vendor.katex().then(applyAll).catch(() => {});
  }

  /* ---------- 3. 표 복사와 표시 너비 (SPEC §4.6) ---------- */
  function tableToTsv(table) {
    const rows = [];
    for (const tr of table.querySelectorAll('tr')) {
      const cells = [...tr.children].map((c) => (c.textContent || '').replace(/[\t\r\n]+/g, ' ').trim());
      rows.push(cells.join('\t'));
    }
    return rows.join('\n');
  }

  function tableToMarkdown(table) {
    const trs = [...table.querySelectorAll('tr')];
    if (!trs.length) return '';
    const esc = (s) => (s || '').replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|').trim();
    const headCells = [...trs[0].children];
    const alignFor = (cell) => {
      const a = (cell.getAttribute('align') || '').toLowerCase();
      if (a === 'center') return ':---:';
      if (a === 'right') return '---:';
      if (a === 'left') return ':---';
      return '---';
    };
    const lines = [
      '| ' + headCells.map((c) => esc(c.textContent)).join(' | ') + ' |',
      '| ' + headCells.map(alignFor).join(' | ') + ' |',
    ];
    for (let i = 1; i < trs.length; i++) {
      const cells = [...trs[i].children].map((c) => esc(c.textContent));
      while (cells.length < headCells.length) cells.push('');
      lines.push('| ' + cells.join(' | ') + ' |');
    }
    return lines.join('\n');
  }

  function enhanceTables(root, doc) {
    const tables = root.querySelectorAll('table');
    if (!tables.length) return;
    const lines = (doc?.previewText ?? doc?.text ?? '').split('\n');
    const occurrences = new Map();
    for (const table of tables) {
      if (table.closest('.table-wrap')) continue;
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      if (table.dataset.sourcepos) wrap.dataset.sourcepos = table.dataset.sourcepos;

      const bar = document.createElement('div');
      bar.className = 'table-bar';
      const btnTsv = makeBtn('TSV 복사', '스프레드시트용 TSV로 복사', () => copyText(tableToTsv(table), '표를 TSV로 복사했습니다'));
      const btnMd = makeBtn('Markdown 복사', 'Markdown 표로 복사', () => copyText(tableToMarkdown(table), '표를 Markdown으로 복사했습니다'));
      bar.append(btnTsv, btnMd);

      const scroll = document.createElement('div');
      scroll.className = 'table-scroll';
      table.replaceWith(wrap);
      scroll.appendChild(table);
      wrap.append(bar, scroll);
      const line = Number.parseInt(table.dataset.sourcepos, 10);
      const key = TableWidth.key(lines[line - 1], occurrences);
      TableWidth.mount(wrap, doc?.viewKey, scheduleRightRefresh)(key);
    }
  }

  /* ---------- 4. 섹션 복사·앵커·접기 (SPEC §5.4) ---------- */
  function headingLevel(el) {
    if (!el || !el.tagName) return 0;
    const m = el.tagName.match(/^H([1-6])$/);
    return m ? parseInt(m[1], 10) : 0;
  }

  function sectionSiblings(heading) {
    const level = headingLevel(heading);
    const out = [];
    for (let cur = heading.nextElementSibling; cur; cur = cur.nextElementSibling) {
      const lv = headingLevel(cur);
      if (lv > 0 && lv <= level) break;
      out.push(cur);
    }
    return out;
  }

  function sectionMarkdown(heading, docText) {
    const start = parseRange(heading)?.start;
    if (!start || !docText) return '';
    const level = headingLevel(heading);
    let endLine = null;
    for (let cur = heading.nextElementSibling; cur; cur = cur.nextElementSibling) {
      const lv = headingLevel(cur);
      if (lv > 0 && lv <= level) {
        const nextStart = parseRange(cur)?.start;
        if (nextStart && nextStart > start) endLine = nextStart - 1;
        break;
      }
    }
    const lines = docText.split('\n');
    const slice = endLine ? lines.slice(start - 1, endLine) : lines.slice(start - 1);
    return slice.join('\n').trimEnd();
  }

  function toggleSectionFold(h) {
    if (!h) return false;
    const folded = h.classList.toggle('sec-folded');
    const btn = h.querySelector('.sec-fold');
    if (btn) btn.setAttribute('aria-expanded', String(!folded));
    for (const sib of sectionSiblings(h)) {
      sib.classList.toggle('sec-hidden', folded);
      // 중첩된 접기 상태 정리
      if (!folded && sib.classList.contains('sec-folded')) {
        for (const nested of sectionSiblings(sib)) nested.classList.add('sec-hidden');
      }
    }
    return folded;
  }

  function unfoldHeading(el) {
    if (!el || !el.classList.contains('sec-hidden')) return;
    let cur = el.previousElementSibling;
    const targetLv = headingLevel(el) || 7;
    let minLv = targetLv;
    const toUnfold = [];
    while (cur) {
      const lv = headingLevel(cur);
      if (lv > 0 && lv < minLv) {
        if (cur.classList.contains('sec-folded')) toUnfold.push(cur);
        minLv = lv;
        if (lv === 1) break;
      }
      cur = cur.previousElementSibling;
    }
    for (const h of toUnfold.reverse()) toggleSectionFold(h);
  }

  function copySection(h, doc) {
    if (!h) return;
    // 해당 미리보기 DOM을 생성한 revision의 텍스트를 사용해 줄 번호 어긋남을 방지한다 (SPEC §5.4).
    const src = state.doc?.previewText ?? state.doc?.text ?? doc?.text ?? '';
    const md = sectionMarkdown(h, src);
    copyText(md, '섹션 원문을 복사했습니다');
  }

  /** 워크스페이스 루트 기준 `/<경로>#<id>` 형식으로 앵커 링크를 만든다 (SPEC §5.4, §6.4). */
  function formatSectionAnchor(h, doc) {
    const rel = state.doc?.rel || doc?.rel || '';
    const encodedPath = rel
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURI(seg).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/#/g, '%23'))
      .join('/');
    const base = encodedPath ? `/${encodedPath}` : '';
    return h?.id ? `${base}#${h.id}` : base;
  }

  function copySectionAnchor(h, doc) {
    if (!h) return;
    const ref = formatSectionAnchor(h, doc);
    copyText(ref, `앵커 링크 복사: ${ref}`);
  }

  function enhanceSections(root, doc) {
    const headings = [...root.children].filter((el) => {
      const lv = headingLevel(el);
      return lv >= 1 && lv <= 3 && el.dataset.sourcepos;
    });
    for (const h of headings) {
      const tools = document.createElement('span');
      tools.className = 'sec-tools';
      tools.setAttribute('contenteditable', 'false');

      const btnFold = document.createElement('button');
      btnFold.type = 'button';
      btnFold.className = 'sec-btn sec-fold';
      btnFold.title = '섹션 접기/펼치기';
      btnFold.setAttribute('aria-label', '섹션 접기/펼치기');
      btnFold.setAttribute('aria-expanded', 'true');
      btnFold.appendChild(makeSvg('i-chevron', 'sec-ico'));
      btnFold.onclick = (e) => {
        e.stopPropagation();
        toggleSectionFold(h);
      };

      const btnCopySec = document.createElement('button');
      btnCopySec.type = 'button';
      btnCopySec.className = 'sec-btn';
      btnCopySec.title = '이 섹션의 Markdown 원문 복사';
      btnCopySec.setAttribute('aria-label', btnCopySec.title);
      btnCopySec.appendChild(makeSvg('i-copy', 'sec-ico'));
      btnCopySec.onclick = (e) => {
        e.stopPropagation();
        copySection(h, doc);
      };

      tools.append(btnFold, btnCopySec);
      h.appendChild(tools);
    }
  }

  /* ---------- 5. 변경 내역 하이라이트·이전/다음 변경점 (SPEC §5.5) ---------- */
  // 정렬된 변경 구간에서 현재 블록과 겹칠 수 있는 첫 구간만 확인한다.
  // 각주처럼 DOM 순서가 원문 줄 순서와 다른 블록은 이진 탐색으로 재배치한다.
  function rangeMatcher(ranges) {
    let cursor = 0, previousStart = 0;
    return ({start, end}) => {
      if (start < previousStart) {
        let lo = 0, hi = ranges.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (ranges[mid].end < start) lo = mid + 1;
          else hi = mid;
        }
        cursor = lo;
      }
      previousStart = start;
      while (cursor < ranges.length && ranges[cursor].end < start) cursor++;
      return cursor < ranges.length && ranges[cursor].start <= end;
    };
  }

  function applyChangedRanges(root, ranges) {
    changedBlocks = [];
    diffIdx = -1;
    const added = [], modified = [];
    for (const change of ranges || []) {
      const target = change.kind === 'mod' ? modified : added;
      target.push({start:change.start, end:change.start + Math.max(1, change.len) - 1});
    }
    if (added.length || modified.length) {
      const isAdded = rangeMatcher(added), isModified = rangeMatcher(modified);
      for (const el of root.children) {
        const range = parseRange(el);
        if (!range) continue;
        if (isModified(range)) el.classList.add('chg-mod');
        else if (isAdded(range)) el.classList.add('chg-add');
        else continue;
        changedBlocks.push(el);
      }
    }
    syncDiffUi();
  }

  function syncDiffUi() {
    const body = document.getElementById('docBody');
    if (body) body.classList.toggle('diff-off', !diffEnabled);
    const group = document.getElementById('diffTools');
    if (!group) return;
    const count = changedBlocks.length;
    group.hidden = count === 0;
    const badge = document.getElementById('btnDiffToggle');
    if (badge) {
      badge.textContent = diffIdx >= 0 ? `외부 변경 ${diffIdx + 1}/${count}` : `외부 변경 ${count}곳`;
      badge.setAttribute('aria-pressed', String(diffEnabled));
    }
  }

  function jumpChange(dir) {
    if (!changedBlocks.length) return;
    if (!diffEnabled) { diffEnabled = true; }
    for (const b of changedBlocks) b.classList.remove('chg-focus');
    if (diffIdx < 0) diffIdx = dir > 0 ? 0 : changedBlocks.length - 1;
    else diffIdx = (diffIdx + dir + changedBlocks.length) % changedBlocks.length;
    const el = changedBlocks[diffIdx];
    if (el && el.isConnected) {
      el.classList.add('chg-focus');
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    syncDiffUi();
  }

  function clearDiff() {
    changedBlocks = [];
    diffIdx = -1;
    syncDiffUi();
  }

  /* ---------- 6. 미니맵 / 목차 우측 패널 (SPEC §3.3, §5.3) ---------- */
  function isRightVisible() {
    return $('#layout').classList.contains('has-minimap');
  }

  function isSourceMinimapMode() {
    return $('#layout').matches('.editing:not(.split-edit)');
  }

  function minimapScrollElement() {
    return isSourceMinimapMode() ? Editor.scrollElement() : $('#content');
  }

  function scrollFromMinimap(content, top) {
    if ($('#layout').classList.contains('split-edit')) Editing.claimPreviewScroll();
    content.scrollTop = top;
  }

  function readingBudget() {
    const layout = $('#layout');
    if (layout.classList.contains('split-edit')) return 780;
    const gutter = parseFloat(getComputedStyle(layout).getPropertyValue('--doc-gutter'));
    return 480 + gutter * 2 + 12;
  }

  function minimapAvailableWidth() {
    const layout = $('#layout');
    const side = layout.classList.contains('compact-side') ? 0 : $('#sidebar').offsetWidth;
    return layout.clientWidth - side - $('#outlineDock').offsetWidth - readingBudget();
  }

  function fitPanels() {
    const layout = $('#layout');
    const budget = readingBudget();
    const available = layout.clientWidth - budget;
    const minSide = typeof sideMinWidth === 'function' ? sideMinWidth() : 160;
    layout.style.setProperty('--side-min', `${minSide}px`);
    const wantsMap = !!state.doc && minimapEnabled;
    const hidden = layout.classList.contains('no-side');
    const hasToc = !!state.doc && !isSourceMinimapMode() && $('#outlineList').childElementCount > 1;
    const keepSide = !hidden && available >= minSide ? minSide : 0;
    const fixed = fixedTocEnabled && hasToc && available >= FIXED_TOC_WIDTH + keepSide + (wantsMap ? MIN_RIGHT_WIDTH : 0);
    const dockWidth = fixed ? FIXED_TOC_WIDTH : 0;
    const room = available - dockWidth;
    const reserve = wantsMap && room >= minSide + MIN_RIGHT_WIDTH ? MIN_RIGHT_WIDTH : 0;
    const sidePref = Math.max(minSide, parseFloat(getComputedStyle(layout).getPropertyValue('--side-w')) || 264);
    const side = !hidden && room - reserve >= minSide ? Math.min(sidePref, room - reserve) : 0;
    const visible = wantsMap && room - side >= MIN_RIGHT_WIDTH;
    const outline = !visible && !fixed && hasToc ? OUTLINE_RAIL_WIDTH : 0;
    const limit = room - (visible ? reserve : outline);
    layout.style.setProperty('--side-limit', Math.max(0, limit) + 'px');
    layout.style.setProperty('--reading-budget', budget + 'px');
    layout.style.setProperty('--toc-visible', `${dockWidth}px`);
    const compact = limit < minSide;
    layout.classList.toggle('compact-side', compact);
    if (!compact) layout.classList.remove('side-overlay');
    const overlay = layout.classList.contains('side-overlay');
    $('#sideBackdrop').hidden = !overlay;
    const expanded = compact ? overlay : !hidden;
    $('#btnSidebar').setAttribute('aria-expanded', String(expanded));
    $('#btnSidebar use').setAttribute('href', expanded ? '#i-sidebar' : '#i-sidebar-closed');
    return { visible, fixed };
  }

  function syncRightPanel() {
    const layout = document.getElementById('layout');
    const wasVisible = layout.classList.contains('has-minimap');
    const { visible, fixed } = fitPanels();
    layout.classList.toggle('no-right', !minimapEnabled);
    layout.classList.toggle('has-minimap', visible);
    layout.classList.toggle('has-fixed-toc', fixed);
    const rail = $('#outlineRail');
    const container = visible ? $('#rightPanel') : $('#content');
    if (rail.parentNode !== container) container.append(rail);
    if (wasVisible !== visible) tocDirty = true;
    updateOutlineLayout();
    // 문서와 패널 크기가 함께 바뀌면 레이아웃 갱신 후 한 번만 다시 측정한다.
    if (visible) scheduleRightRefresh();
    else clearMinimap();
  }

  function toggleRightPanel() {
    setMinimapEnabled(!minimapEnabled);
  }

  function setRightWidth(width, persist = false) {
    if (!Number.isFinite(width)) return;
    rightWidth = Math.max(MIN_RIGHT_WIDTH, Math.min(MAX_RIGHT_WIDTH, Math.round(width)));
    document.getElementById('layout').style.setProperty('--right-w', `${rightWidth}px`);
    if (persist) P4.saveSession({ rightWidth });
  }

  function initRightResize() {
    const handle = document.getElementById('rightResize');
    const panel = document.getElementById('rightPanel');
    const layout = document.getElementById('layout');
    const sidebar = document.getElementById('sidebar');
    const maxWidth = () => Math.min(MAX_RIGHT_WIDTH, minimapAvailableWidth());
    let drag = null;
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || layout.hasAttribute('data-resizing-panel')) return;
      e.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, start: panel.offsetWidth, preferred: rightWidth };
      layout.dataset.resizingPanel = 'right';
    });
    const widthAt = (x) => Math.min(maxWidth(), drag.start + drag.x - x);
    handle.addEventListener('pointermove', (e) => {
      if (drag?.id !== e.pointerId || (!drag.moved && drag.x === e.clientX)) return;
      drag.moved = true;
      setRightWidth(widthAt(e.clientX));
    });
    function finish(e) {
      if (drag?.id !== e.pointerId) return;
      if (e.type === 'pointerup') {
        if (drag.moved || drag.x !== e.clientX) setRightWidth(widthAt(e.clientX), true);
      } else if (drag.moved) setRightWidth(drag.preferred);
      drag = null;
      delete layout.dataset.resizingPanel;
    }
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    handle.addEventListener('lostpointercapture', finish);
    handle.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const next = panel.offsetWidth + (e.key === 'ArrowLeft' ? 16 : -16);
      const width = Math.max(MIN_RIGHT_WIDTH, Math.min(maxWidth(), next));
      if (width !== panel.offsetWidth) setRightWidth(width, true);
    });
    const resizeObserver = new ResizeObserver(() => {
      syncRightPanel();
      if (!isRightVisible()) return;
      handle.setAttribute('aria-valuenow', String(panel.offsetWidth));
      handle.setAttribute('aria-valuemax', String(maxWidth()));
    });
    for (const element of [layout, sidebar, panel]) resizeObserver.observe(element);
    new ResizeObserver(() => {
      if (isRightVisible() && !isSourceMinimapMode()) scheduleRightRefresh();
    }).observe($('#doc'));
  }

  function isMinimapEnabled() { return minimapEnabled; }
  function setMinimapEnabled(on, persist = true) {
    minimapEnabled = !!on;
    if (persist) {
      try { localStorage.setItem('mdv.minimap', minimapEnabled ? 'on' : 'off'); } catch {}
    }
    syncRightPanel();
  }

  function isFixedTocEnabled() { return fixedTocEnabled; }
  function setFixedTocEnabled(on, persist = true) {
    const anchor = !isSourceMinimapMode() && Viewer.captureAnchor();
    fixedTocEnabled = !!on;
    if (persist) {
      try { localStorage.setItem('mdv.fixedToc', fixedTocEnabled ? 'on' : 'off'); } catch {}
    }
    syncRightPanel();
    if (anchor?.atTop) $('#content').scrollTop = 0;
    else if (anchor) {
      const block = Viewer.blockAtOrAfter(anchor.line);
      if (block) Viewer.scrollToBlock(block, anchor.ratio);
    }
  }

  function setActiveTocHeading(targetHeading) {
    const next = targetHeading || null;
    if (!tocDirty && next === activeHeading) return;
    tocDirty = false;
    activeHeading = next;
    const toc = $('#outlineList');
    if (!toc) return;
    const links = toc.querySelectorAll('.toc-link');
    let activeLink = null;
    for (const l of [...links, ...$('#inlineTocList').querySelectorAll('.toc-link')]) {
      const on = !!next && l._heading === next;
      l.classList.toggle('active', on);
      if (on) {
        l.setAttribute('aria-current', 'location');
        if (toc.contains(l)) activeLink = l;
      } else {
        l.removeAttribute('aria-current');
      }
    }
    const marks = [...$('#btnOutline').children];
    const activeIndex = [...links].indexOf(activeLink);
    let majorIndex = activeIndex;
    if (isRightVisible()) {
      while (majorIndex >= 0 && Number(marks[majorIndex]?.dataset.depth) > 1) majorIndex--;
    }
    const first = Math.max(0, Math.min(activeIndex - 6, marks.length - 14));
    marks.forEach((mark, i) => {
      mark.classList.toggle('active', i === majorIndex);
      if (!isRightVisible()) mark.hidden = i < first || i >= first + 14;
    });
    if (activeLink && toc.offsetHeight) {
      try { activeLink.scrollIntoView({ block: 'nearest' }); } catch {}
    }
  }

  /** 사용자 이동(목차·앵커·상대 링크 #fragment)에만 도착 제목을 강조하고 목차 현재 제목을 갱신한다.
   *  외부 변경 §5.3 스크롤 앵커 복원에서는 호출하지 않는다. */
  function navigateToHeading(el, opts = {}) {
    if (!el || !el.isConnected) return null;
    unfoldHeading(el);
    el.scrollIntoView({ behavior: opts.instant ? 'auto' : 'smooth', block: 'start' });
    if (opts.highlight !== false) {
      if (arrivedEl && arrivedEl !== el) arrivedEl.classList.remove('heading-arrived');
      clearTimeout(arrivedTimer);
      el.classList.remove('heading-arrived');
      // 같은 제목으로 재이동해도 강조가 다시 보이도록 강제 리플로우 없이 다음 프레임 적용 가능하지만 즉시 클래스 부여
      el.classList.add('heading-arrived');
      arrivedEl = el;
      arrivedTimer = setTimeout(() => {
        el.classList.remove('heading-arrived');
        if (arrivedEl === el) arrivedEl = null;
      }, 1200);
    }
    if (headingLevel(el) > 0) {
      lockedHeading = el;
      spyLockUntil = Date.now() + 650;
      setActiveTocHeading(el);
    }
    return el;
  }

  function findFragmentTarget(fragment) {
    if (!fragment) return null;
    let id = fragment;
    try { id = decodeURIComponent(id); } catch { /* 잘못된 퍼센트 인코딩은 원문 그대로 */ }
    const doc = document.getElementById('doc');
    if (!doc) return null;
    const direct = document.getElementById(id);
    if (direct && doc.contains(direct)) return direct;
    if (!id.startsWith('h-')) {
      const prefixed = document.getElementById('h-' + id);
      if (prefixed && doc.contains(prefixed)) return prefixed;
    }
    return null;
  }

  function navigateToFragment(fragment, opts = {}) {
    const el = findFragmentTarget(fragment);
    if (!el) return null;
    return navigateToHeading(el, opts);
  }

  function updateOutlineLayout() {
    const list = $('#outlineList');
    const content = $('#content');
    const rail = $('#outlineRail');
    const dock = $('#outlineDock');
    const hasToc = !!state.doc && !isSourceMinimapMode() && list.childElementCount > 1;
    const fixed = hasToc && $('#layout').classList.contains('has-fixed-toc');
    const showRail = hasToc && !fixed && (isRightVisible() || content.offsetWidth >= 346);
    dock.hidden = !fixed;
    const host = fixed ? dock : $('#tocPane');
    if (list.parentElement !== host) {
      closeOutline();
      host.append(list);
      if (fixed) list.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    }
    rail.hidden = !showRail;
    $('#docToc').hidden = !hasToc || fixed || showRail;
    if (!showRail) {
      closeOutline();
      return;
    }
    placeOutline();
  }

  function renderToc() {
    const toc = $('#outlineList');
    const inline = $('#inlineTocList');
    const focusedList = [toc, inline].find(list => list.contains(document.activeElement));
    const focusedId = focusedList && document.activeElement.dataset.targetId;
    const headings = state.doc && !isSourceMinimapMode()
      ? [...$('#docBody').querySelectorAll('h1, h2, h3, h4, h5, h6')] : [];
    // 패널 크기만 바뀐 경우 열려 있는 목차의 버튼과 키보드 포커스를 유지한다.
    if (toc.childElementCount === headings.length &&
        headings.every((h, index) => toc.children[index].firstElementChild._heading === h)) {
      updateOutlineLayout();
      if (headings.length) updateTocSpy();
      return;
    }
    const popupItems = document.createDocumentFragment();
    const inlineItems = document.createDocumentFragment();
    const marks = document.createDocumentFragment();
    for (const h of headings) {
      const li = document.createElement('li');
      const level = headingLevel(h) - 1;
      if (level < 2) li.className = 'toc-major';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toc-link';
      btn.style.setProperty('--level', level);
      // 섹션 도구 버튼 문구를 제외하고 순수 제목 텍스트만 추출
      const clone = h.cloneNode(true);
      clone.querySelectorAll('.sec-tools, .anchor').forEach(n => n.remove());
      const label = document.createElement('span');
      label.textContent = (clone.textContent || '').trim();
      btn.title = label.textContent;
      btn.append(label);
      btn.dataset.targetId = h.id || '';
      btn._heading = h;
      btn.onclick = (event) => {
        if (!$('#outlineDock').contains(event.currentTarget)) {
          closeOutline();
          $('#content').focus({ preventScroll: true });
        }
        navigateToHeading(h);
      };
      li.appendChild(btn);
      popupItems.append(li);
      const inlineItem = li.cloneNode(true);
      inlineItem.firstElementChild._heading = h;
      inlineItem.firstElementChild.onclick = btn.onclick;
      inlineItems.append(inlineItem);
      const mark = document.createElement('span');
      mark.className = 'outline-mark';
      mark.style.setProperty('--level', Math.min(3, level));
      mark.dataset.depth = level;
      mark.setAttribute('aria-hidden', 'true');
      marks.append(mark);
    }
    const hadOutline = toc.childElementCount > 1;
    toc.replaceChildren(popupItems);
    inline.replaceChildren(inlineItems);
    $('#btnOutline').replaceChildren(marks);
    if (hadOutline !== (toc.childElementCount > 1)) syncRightPanel();
    else updateOutlineLayout();
    tocDirty = true;
    if (headings.length) updateTocSpy();
    else activeHeading = null;
    if (focusedId && focusedList.getClientRects().length) {
      [...focusedList.querySelectorAll('button')].find(item => item.dataset.targetId === focusedId)?.focus({ preventScroll: true });
    }
  }

  let outlineTimer;
  let outlinePointerY = null;
  function closeOutline() {
    clearTimeout(outlineTimer);
    $('#tocPane').hidden = true;
    $('#btnOutline').setAttribute('aria-expanded', 'false');
    outlinePointerY = null;
  }

  function placeOutline() {
    const popup = $('#tocPane');
    if (popup.hidden) return;
    const anchor = $('#btnOutline').getBoundingClientRect();
    const bounds = $('#content').getBoundingClientRect();
    popup.style.removeProperty('left');
    popup.style.removeProperty('width');
    popup.style.removeProperty('max-width');
    popup.style.removeProperty('max-height');
    const gap = parseFloat(getComputedStyle(popup).getPropertyValue('--outline-gap')) || 4;
    const pad = 8;
    const minLeft = Math.max(pad, bounds.left + pad);
    const minTop = Math.max(pad, bounds.top + pad);
    const maxBottom = Math.min(innerHeight - pad, bounds.bottom - pad);
    const availWidth = Math.max(180, Math.floor(anchor.left - gap - minLeft));
    popup.style.maxWidth = `${Math.min(380, availWidth)}px`;
    const availHeight = Math.max(120, Math.floor(maxBottom - minTop));
    if (popup.offsetHeight > availHeight) popup.style.maxHeight = `${availHeight}px`;
    const left = anchor.left - popup.offsetWidth - gap;
    const top = outlinePointerY === null ? anchor.top : outlinePointerY - 12;
    popup.style.left = `${Math.max(minLeft, Math.min(left, innerWidth - popup.offsetWidth - pad))}px`;
    popup.style.top = `${Math.max(minTop, Math.min(top, Math.max(minTop, maxBottom - popup.offsetHeight)))}px`;
  }

  function openOutline(focus = false, pointerY = null) {
    if ($('#outlineRail').hidden || modalOpen()) return;
    clearTimeout(outlineTimer);
    const popup = $('#tocPane');
    if (popup.hidden) {
      outlinePointerY = isRightVisible() ? pointerY : null;
      popup.hidden = false;
      placeOutline();
      $('#btnOutline').setAttribute('aria-expanded', 'true');
    }
    const list = $('#outlineList');
    const current = list.querySelector('.active') || list.querySelector('button');
    current?.scrollIntoView({ block: 'nearest' });
    if (focus) current?.focus({ preventScroll: true });
  }

  function updateTocSpy() {
    const content = document.getElementById('content');
    const body = document.getElementById('docBody');
    if (!content || !body) return;
    const headings = [...body.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter((h) => !h.classList.contains('sec-hidden'));
    if (!headings.length) {
      setActiveTocHeading(null);
      return;
    }
    if (Date.now() < spyLockUntil && lockedHeading && lockedHeading.isConnected && !lockedHeading.classList.contains('sec-hidden')) {
      setActiveTocHeading(lockedHeading);
      return;
    }
    const top = Viewer.contentTop() + 64;
    // 제목은 문서 순서대로 단조 증가하므로 이진 탐색으로 현재 제목을 O(log H)에 찾는다.
    let lo = 0, hi = headings.length - 1, activeIdx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (headings[mid].getBoundingClientRect().top <= top) {
        activeIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    setActiveTocHeading(headings[activeIdx]);
  }

  function currentSectionHeading() {
    const body = document.getElementById('docBody');
    if (!body) return null;
    if (activeHeading && activeHeading.isConnected && headingLevel(activeHeading) <= 3) return activeHeading;
    return body.querySelector('h1[data-sourcepos], h2[data-sourcepos], h3[data-sourcepos]');
  }

  function clearMinimap() {
    mapFragments = [];
    const mm = document.getElementById('minimapContent');
    if (mm) {
      const canvas = mm.querySelector('canvas');
      if (canvas) { canvas.width = 0; canvas.height = 0; }
      mm.replaceChildren();
    }
    const track = document.getElementById('minimapTrack');
    if (track) track.style.transform = '';
  }

  function rescaleMinimap() {
    const mm = document.getElementById('minimapContent');
    const body = document.getElementById('docBody');
    if (!mm || !body || !state.doc || !isRightVisible()) return;
    if (isSourceMinimapMode()) {
      if (!mm.classList.contains('minimap-source')) { renderMinimap(); return; }
      updateMinimapViewport();
      return;
    }
    if (mm.classList.contains('minimap-source')) { renderMinimap(); return; }
    const scroller = $('#content');
    const origin = scroller.getBoundingClientRect().top - scroller.scrollTop;
    outlineOffsets = [...body.querySelectorAll('h1, h2, h3, h4, h5, h6')].map(h => h.getBoundingClientRect().top - origin);
    if (mm.classList.contains('minimap-page')) {
      const page = $('#doc').getBoundingClientRect();
      const width = $('#minimapTrack').clientWidth;
      const available = Math.max(1, $('#minimapSurface').clientHeight - 2 * MINIMAP_PAD);
      mapScale = Math.min(width / Math.max(1, page.width), available * .8 / Math.max(1, scroller.clientHeight));
      mapInset = (width - page.width * mapScale) / 2;
      mapFragments = measurePage($('#doc'), page, origin);
      $('#minimapViewport').style.left = `${mapInset}px`;
      $('#minimapViewport').style.width = `${page.width * mapScale + 4}px`;
    }
    updateMinimapViewport();
  }

  // 본문 레이아웃이 바뀔 때만 줄과 블록을 측정하고 스크롤 중에는 좌표를 재사용한다.
  function measurePage(article, page, origin) {
    const fragments = [];
    const containerRects = new Map();
    const getContainerRect = (el) => {
      let rect = containerRects.get(el);
      if (!rect) {
        rect = el.getBoundingClientRect();
        containerRects.set(el, rect);
      }
      return rect;
    };
    function add(rect, tone, clip = page) {
      const left = Math.max(page.left, clip.left, rect.left);
      const right = Math.min(page.right, clip.right, rect.right);
      if (right > left && rect.height) fragments.push({
        x: left - page.left, y: rect.top - origin, w: right - left, h: rect.height, tone,
      });
    }
    for (const block of article.querySelectorAll(':is(pre,.table-wrap,blockquote,.markdown-alert,.mermaid-card):not(.doc-body[inert] *)')) {
      add(block.getBoundingClientRect(), 'block');
    }
    const range = document.createRange();
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node => {
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      return node.matches('.doc-body[inert]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.nodeValue.trim()) continue;
      const parent = node.parentElement;
      if (!parent || parent.closest('[hidden],button,svg,.code-ln,.sec-tools,.blk-bar,.table-bar,.git-marker,.code-card.is-folded .code-line:nth-child(n+31),details:not([open]) > :not(summary)')) continue;
      const container = parent.closest('pre,.table-scroll');
      const tone = parent.closest('h1,h2,h3,h4,h5,h6') ? 'title' : !container ? 'line' : container.matches('pre') ? 'code' : 'data';
      const clip = container ? getContainerRect(container) : page;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) add(rect, tone, clip);
    }
    return fragments;
  }

  function drawPage(frame, trackWidth) {
    const canvas = $('#minimapContent canvas');
    if (!canvas) return;
    const width = trackWidth ?? $('#minimapTrack').clientWidth;
    const height = frame.visibleMapH;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const pixels = Math.max(1, Math.round(width * dpr));
    const rows = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pixels) canvas.width = pixels;
    if (canvas.height !== rows) canvas.height = rows;
    canvas.style.height = height + 'px';
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!cachedMapPalette) {
      const style = getComputedStyle(canvas);
      cachedMapPalette = Object.fromEntries(['block','title','line','code','data'].map(tone => [tone, style.getPropertyValue('--map-' + tone).trim()]));
    }
    const palette = cachedMapPalette;
    for (const fragment of mapFragments) {
      const y = fragment.y * mapScale - frame.mapOffset;
      const h = fragment.h * mapScale;
      if (y + h < 0 || y > height) continue;
      const x = mapInset + fragment.x * mapScale;
      const w = fragment.w * mapScale;
      if (fragment.tone === 'block') {
        ctx.strokeStyle = palette.block;
        ctx.strokeRect(x, y, w, h);
      } else {
        ctx.fillStyle = palette[fragment.tone];
        ctx.fillRect(x, y + h * .38, w, Math.max(1, h * .24));
      }
    }
  }

  function computeMinimapMetrics() {
    const content = minimapScrollElement();
    const surface = document.getElementById('minimapSurface') || document.getElementById('minimapPane');
    const mm = document.getElementById('minimapContent');
    if (!content || !surface || !mm) return null;
    const docH = Math.max(1, content.scrollHeight);
    const viewH = Math.max(1, content.clientHeight);
    const maxScroll = Math.max(0, docH - viewH);
    const scrollRatio = maxScroll > 0 ? Math.min(1, Math.max(0, content.scrollTop / maxScroll)) : 0;
    const paneH = Math.max(1, surface.clientHeight);
    const trackWidth = Math.max(1, $('#minimapTrack').clientWidth);
    const contentWidth = Math.max(1, content.clientWidth);
    const sourceScale = isSourceMinimapMode()
      ? Math.min(MINIMAP_SCALE, trackWidth / contentWidth)
      : null;
    const isPage = mm.classList.contains('minimap-page');
    const mapH = Math.max(1, sourceScale ? docH * sourceScale : isPage ? docH * mapScale : mm.scrollHeight);
    const visibleMapH = Math.min(mapH, Math.max(1, paneH - 2 * MINIMAP_PAD));
    const vpH = Math.min(visibleMapH, (viewH / docH) * mapH);
    const overflow = mapH - visibleMapH;
    const mapOffset = scrollRatio * overflow;
    const trackH = Math.max(0, visibleMapH - vpH);
    const vpTop = MINIMAP_PAD + scrollRatio * trackH;
    return { docH, viewH, maxScroll, scrollRatio, paneH, mapH, visibleMapH, vpH, overflow, mapOffset, trackH, vpTop, sourceScale, trackWidth, contentWidth };
  }

  function drawSourceMinimap(frame) {
    const canvas = $('#minimapContent canvas');
    if (!canvas) return;
    const width = frame.trackWidth || canvas.parentElement.clientWidth;
    const height = Math.max(1, frame.paneH - MINIMAP_PAD * 2);
    if (width <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const pixelWidth = Math.ceil(width * dpr);
    const pixelHeight = Math.ceil(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!cachedSourceStyle) {
      const style = getComputedStyle(minimapScrollElement());
      cachedSourceStyle = {
        fontSize: Number.parseFloat(style.fontSize) || 15,
        fontFamily: style.fontFamily,
        muted: style.getPropertyValue('--map-line').trim(),
        heading: style.getPropertyValue('--map-title').trim(),
      };
    }
    const size = Math.max(1, cachedSourceStyle.fontSize * frame.sourceScale);
    const { muted, heading, fontFamily } = cachedSourceStyle;
    ctx.font = `${size}px ${fontFamily}`;
    ctx.textBaseline = 'top';

    const start = frame.mapOffset / frame.sourceScale;
    const end = (frame.mapOffset + height) / frame.sourceScale;
    const maxChars = Math.ceil(width / (size * .5)) + 8;
    Editor.visitSourceLines(start, end, (text, y, blockHeight, lineHeight) => {
      if (!text) return;
      const rows = Math.max(1, Math.round(blockHeight / lineHeight));
      const chars = Math.max(1, Math.ceil(text.length / rows));
      ctx.fillStyle = /^ {0,3}#{1,6}\s/.test(text) ? heading : muted;
      const first = Math.max(0, Math.floor((start - y) / lineHeight));
      const last = Math.min(rows, Math.ceil((end - y) / lineHeight));
      for (let row = first; row < last; row++) {
        const textStart = row * chars;
        const snippet = text.slice(textStart, textStart + Math.min(chars, maxChars)).replace(/\t/g, '    ');
        const left = ctx.measureText(snippet.match(/^\s*/)[0]).width;
        const length = ctx.measureText(snippet.trim()).width;
        const rowY = (y + row * lineHeight) * frame.sourceScale - frame.mapOffset;
        ctx.fillRect(left, rowY + lineHeight * frame.sourceScale * .38, length, Math.max(1, lineHeight * frame.sourceScale * .24));
      }
    });
  }

  function refreshSourceMinimap() {
    if (sourceMinimapRaf || !isSourceMinimapMode() || !isRightVisible()) return;
    sourceMinimapRaf = requestAnimationFrame(() => {
      sourceMinimapRaf = 0;
      if (isSourceMinimapMode()) updateMinimapViewport();
    });
  }

  /** SPEC §3.3: 패널이 접혀 있거나 미니맵 탭이 아니면 아예 만들지 않는다. 1MB 초과는 간이 윤곽 */
  function renderMinimap() {
    const mm = document.getElementById('minimapContent');
    const body = document.getElementById('docBody');
    if (!mm || !body) return;
    if (!state.doc || !isRightVisible()) {
      clearMinimap();
      return;
    }
    if (isSourceMinimapMode()) {
      if (!mm.classList.contains('minimap-source') || !mm.firstChild) {
        mm.className = 'minimap-content minimap-source';
        mm.replaceChildren(document.createElement('canvas'));
      }
      updateMinimapViewport();
      return;
    }
    mm.replaceChildren();
    mapFragments = [];
    const docBytes = state.doc?.text ? state.doc.text.length : 0;
    if (docBytes > SIMPLE_MINIMAP_BYTES) {
      // 간이 미니맵: 블록 윤곽만 그림
      const frag = document.createDocumentFragment();
      for (const el of body.children) {
        const bar = document.createElement('div');
        const lv = headingLevel(el);
        bar.className = lv ? `mm-bar mm-h${Math.min(lv, 3)}` : el.classList.contains('code-card') || el.classList.contains('mermaid-card') ? 'mm-bar mm-code' : 'mm-bar';
        frag.appendChild(bar);
      }
      mm.className = 'minimap-content minimap-simple';
      mm.appendChild(frag);
      rescaleMinimap();
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.inert = true;
    mm.className = 'minimap-content minimap-page';
    mm.replaceChildren(canvas);
    rescaleMinimap();
  }

  /** 긴 문서에서는 VS Code 미니맵처럼 미니맵 내용도 스크롤 비율에 맞춰 함께 이동해 뷰포트 상자가 항상 보이게 한다 (SPEC §3.3). */
  function updateMinimapViewport() {
    const vp = document.getElementById('minimapViewport');
    const track = document.getElementById('minimapTrack');
    const mm = document.getElementById('minimapContent');
    if (!vp || !track || !mm || !state.doc || !isRightVisible()) return null;
    // 읽기(레이아웃 측정)를 먼저 끝낸 뒤 쓰기(스타일·캔버스)를 일괄 적용해 강제 리플로우를 방지한다.
    const m = computeMinimapMetrics();
    if (!m) return null;
    const pageMode = mm.classList.contains('minimap-page');
    if (!pageMode) {
      vp.style.left = '0px';
      vp.style.width = m.sourceScale ? `${m.contentWidth * m.sourceScale + 4}px` : `${m.trackWidth + 4}px`;
    }
    vp.style.top = `${m.vpTop}px`;
    vp.style.height = `${m.vpH}px`;
    track.style.transform = m.sourceScale || pageMode ? '' : `translateY(${-m.mapOffset}px)`;
    if (pageMode) drawPage(m, m.trackWidth);
    if (m.sourceScale) {
      drawSourceMinimap(m);
      return m;
    }
    const rail = $('#outlineRail');
    rail.style.setProperty('--rail-height', `${m.paneH}px`);
    const scale = pageMode ? mapScale : m.mapH / m.docH;
    const marks = $('#btnOutline').children;
    for (let i = 0; i < marks.length; i++) {
      const mark = marks[i];
      const y = MINIMAP_PAD + outlineOffsets[i] * scale - m.mapOffset;
      const hidden = Number(mark.dataset.depth) > 1 || !Number.isFinite(y) || y < MINIMAP_PAD || y > MINIMAP_PAD + m.visibleMapH;
      mark.hidden = hidden;
      if (!hidden) mark.style.top = `${y}px`;
    }
    return m;
  }

  function scheduleRightRefresh() {
    clearTimeout(minimapTimer);
    // SPEC §5.3: 스크롤 앵커 복원 후 갱신 (레이아웃 점프 방지)
    minimapTimer = setTimeout(() => {
      renderToc();
      if (isRightVisible()) renderMinimap();
      else clearMinimap();
    }, 60);
  }

  /* ---------- 7. 꼬리 추적 모드 (SPEC §5.2) ---------- */
  function setTailFollow(on) {
    tailFollow = !!on;
    const btn = document.getElementById('btnTail');
    if (btn) btn.setAttribute('aria-pressed', String(tailFollow));
    if (tailFollow) scrollToBottom();
  }

  function scrollToBottom() {
    const content = document.getElementById('content');
    if (!content) return;
    ignoringScroll = true;
    content.scrollTop = content.scrollHeight;
    requestAnimationFrame(() => { ignoringScroll = false; });
  }

  /* ---------- 통합 적용 진입점 ---------- */
  function apply(root, opts = {}) {
    lockedHeading = null;
    if (opts.reuseBody) {
      activeHeading = null;
      clearDiff();
      // 본문을 한 번 그린 뒤 미니맵 줄 좌표를 다시 계산한다.
      clearTimeout(minimapTimer);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (root.id === 'docBody' && state.doc === opts.doc) scheduleRightRefresh();
      }));
      return Promise.resolve({ total:0, ok:0, error:0, deferred:0, cacheHits:0 });
    }
    const labels = { note: '참고', tip: '팁', important: '중요', warning: '주의', caution: '주의' };
    for (const title of root.querySelectorAll('.markdown-alert-title')) {
      const kind = title.textContent.trim().toLowerCase();
      if (Object.hasOwn(labels, kind)) title.textContent = labels[kind];
    }
    const isWriting = !!opts.isWriting;
    const blocks = [...root.children].filter((el) => el.dataset && el.dataset.sourcepos);
    const lastBlock = blocks[blocks.length - 1] || null;

    const hljsPromise = enhanceCodeBlocks(root, opts.doc);
    const mathPromise = enhanceMath(root, { isWriting, lastBlock });
    enhanceTables(root, opts.doc);
    enhanceSections(root, opts.doc);

    if (opts.changedRanges) applyChangedRanges(root, opts.changedRanges);
    else if (opts.resetDiff) clearDiff();

    const mermaidPromise = typeof Diagram !== 'undefined'
      ? Diagram.renderAll(root, {
          isWriting,
          lastBlock,
          onComplete: () => {
            if (typeof opts.onDiagramsReady === 'function') opts.onDiagramsReady();
            scheduleRightRefresh();
            if (tailFollow) scrollToBottom();
          },
        })
      : Promise.resolve({ total: 0, ok: 0, error: 0, deferred: 0, cacheHits: 0 });

    if (tailFollow && opts.isExternal) scrollToBottom();
    scheduleRightRefresh();
    return Promise.all([hljsPromise, mathPromise, mermaidPromise]).then(([, , stats]) => stats);
  }

  function clear() {
    clearTimeout(minimapTimer);
    clearTimeout(arrivedTimer);
    if (sourceMinimapRaf) { cancelAnimationFrame(sourceMinimapRaf); sourceMinimapRaf = 0; }
    if (spyRaf) { cancelAnimationFrame(spyRaf); spyRaf = 0; }
    lockedHeading = activeHeading = arrivedEl = null;
    tocDirty = true;
    outlineOffsets = [];
    clearDiff();
    clearMinimap();
    closeOutline();
    $('#outlineList').replaceChildren();
    $('#inlineTocList').replaceChildren();
    $('#btnOutline')?.replaceChildren();
    const rail = $('#outlineRail');
    if (rail) rail.hidden = true;
    syncRightPanel();
  }

  function onWritingChange(active) {
    if (!active) {
      flushDeferredMath();
      if (typeof Diagram !== 'undefined') Diagram.flushDeferred();
      scheduleRightRefresh();
    }
  }

  function init() {
    const outline = $('#tocPane');
    const outlineTrigger = $('#btnOutline');
    $('#toggleOutlineDock').onclick = () => {
      setFixedTocEnabled(false);
      outlineTrigger.focus({ preventScroll: true });
    };
    const deferOutlineClose = (event) => {
      if (event.pointerType !== 'mouse') return;
      clearTimeout(outlineTimer);
      outlineTimer = setTimeout(() => { if (!outline.contains(document.activeElement)) closeOutline(); }, 175);
    };
    outlineTrigger.addEventListener('pointerenter', (event) => {
      if (event.pointerType === 'mouse') openOutline(false, event.clientY);
    });
    outlineTrigger.addEventListener('pointerleave', deferOutlineClose);
    outlineTrigger.onclick = (event) => openOutline(true, event.detail ? event.clientY : null);
    outline.addEventListener('pointerenter', () => clearTimeout(outlineTimer));
    outline.addEventListener('pointerleave', deferOutlineClose);
    outline.addEventListener('focusout', (event) => {
      if (!outline.contains(event.relatedTarget) && !outline.matches(':hover')) closeOutline();
    });
    document.addEventListener('pointerdown', (event) => {
      if (!outline.contains(event.target) && !outlineTrigger.contains(event.target)) closeOutline();
    });
    document.addEventListener('keydown', (event) => {
      if (!outline.hidden && event.key === 'Escape' && (outline.contains(event.target) || event.target === outlineTrigger)) {
        event.preventDefault(); closeOutline(); outlineTrigger.focus(); return;
      }
      const list = $('#outlineList');
      if (!list.contains(event.target) || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const items = [...list.querySelectorAll('.toc-link')];
      const index = items.indexOf(event.target);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
        (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      event.preventDefault(); items[next]?.focus();
    });
    initRightResize();

    const btnDiffToggle = document.getElementById('btnDiffToggle');
    const btnDiffPrev = document.getElementById('btnDiffPrev');
    const btnDiffNext = document.getElementById('btnDiffNext');
    if (btnDiffToggle) btnDiffToggle.onclick = () => { diffEnabled = !diffEnabled; syncDiffUi(); };
    if (btnDiffPrev) btnDiffPrev.onclick = () => jumpChange(-1);
    if (btnDiffNext) btnDiffNext.onclick = () => jumpChange(1);

    const btnTail = document.getElementById('btnTail');
    if (btnTail) btnTail.onclick = () => setTailFollow(!tailFollow);

    // 미니맵 스크롤바 조작: 클릭(가운데 정렬), 끌기(뷰포트 상자 및 외부 연속 이동, pointer capture, 선택 방지), 휠·트랙패드 (SPEC §3.3)
    const mmSurface = document.getElementById('minimapSurface') || document.getElementById('minimapPane');
    if (mmSurface) {
      let dragging = false;
      let dragPointerId = null;
      let dragTarget = null;
      let grabOffset = 0;

      const applyDrag = (clientY) => {
        const content = minimapScrollElement();
        if (content !== dragTarget || !isRightVisible()) { endDrag(); return; }
        const m = computeMinimapMetrics();
        if (!content || !m || m.maxScroll <= 0) return;
        const rect = mmSurface.getBoundingClientRect();
        const curY = clientY - rect.top;
        const desiredVpTop = Math.min(m.trackH, Math.max(0, curY - grabOffset - MINIMAP_PAD));
        const ratio = m.trackH > 0 ? desiredVpTop / m.trackH : 0;
        scrollFromMinimap(content, ratio * m.maxScroll);
        updateMinimapViewport();
      };

      const endDrag = () => {
        if (!dragging) return;
        dragging = false;
        if (dragPointerId !== null) {
          try { if (mmSurface.hasPointerCapture?.(dragPointerId)) mmSurface.releasePointerCapture(dragPointerId); } catch {}
        }
        dragPointerId = null;
        dragTarget = null;
        mmSurface.classList.remove('dragging');
        document.body.classList.remove('mm-dragging');
      };

      mmSurface.addEventListener('pointerdown', (e) => {
        if (dragging || (e.button !== undefined && e.button !== 0)) return;
        const content = minimapScrollElement();
        const m = computeMinimapMetrics();
        if (!content || !m) return;
        e.preventDefault();
        const rect = mmSurface.getBoundingClientRect();
        const y = e.clientY - rect.top;
        const insideVp = y >= m.vpTop && y <= m.vpTop + m.vpH;

        if (insideVp) {
          // 뷰포트 상자를 잡았을 때는 점프 없이 잡은 상대 위치 그대로 끌기 시작
          grabOffset = y - m.vpTop;
        } else if (m.maxScroll > 0) {
          // 상자 밖 클릭: 누른 지점이 본문 뷰포트 가운데에 오도록 이동 후, 그 위치부터 연속 끌기
          const mapY = Math.min(m.mapH, Math.max(0, y - MINIMAP_PAD + m.mapOffset));
          const docY = (mapY / m.mapH) * m.docH;
          scrollFromMinimap(content, Math.min(m.maxScroll, Math.max(0, docY - m.viewH / 2)));
          const m2 = updateMinimapViewport() || computeMinimapMetrics();
          grabOffset = m2 ? Math.min(m2.vpH, Math.max(0, y - m2.vpTop)) : 0;
        } else {
          grabOffset = 0;
        }

        dragging = true;
        dragPointerId = e.pointerId ?? null;
        dragTarget = content;
        mmSurface.classList.add('dragging');
        document.body.classList.add('mm-dragging');
        if (dragPointerId !== null) {
          try { mmSurface.setPointerCapture(dragPointerId); } catch {}
        }
      });

      mmSurface.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        e.preventDefault();
        applyDrag(e.clientY);
      });
      mmSurface.addEventListener('pointerup', endDrag);
      mmSurface.addEventListener('pointercancel', endDrag);
      mmSurface.addEventListener('lostpointercapture', endDrag);

      // 휠·트랙패드: 미니맵 위에서 굴리면 본문이 같은 감각(관성 스크롤 포함)으로 스크롤
      mmSurface.addEventListener('wheel', (e) => {
        const content = minimapScrollElement();
        if (!content) return;
        e.preventDefault();
        let dy = e.deltaY;
        if (e.deltaMode === 1) dy *= 16;
        else if (e.deltaMode === 2) dy *= content.clientHeight;
        const maxScroll = Math.max(0, content.scrollHeight - content.clientHeight);
        scrollFromMinimap(content, Math.min(maxScroll, Math.max(0, content.scrollTop + dy)));
        updateMinimapViewport();
      }, { passive: false });
    }

    // 스크롤: 목차 스파이 + 미니맵 뷰포트 + 꼬리 추적 자동 해제
    const content = document.getElementById('content');
    let lastScrollTop = 0;
    if (content) {
      content.addEventListener('scroll', () => {
        const cur = content.scrollTop;
        if (!ignoringScroll && tailFollow && cur < lastScrollTop - 8) {
          setTailFollow(false);
        }
        lastScrollTop = cur;
        if (!spyRaf) {
          spyRaf = requestAnimationFrame(() => {
            spyRaf = 0;
            updateTocSpy();
            updateMinimapViewport();
          });
        }
      }, { passive: true });
    }

    // 전역 단축키(F7, Cmd/Ctrl+Shift+\, Cmd/Ctrl+Shift+B)는 app.js의 캡처 단계 핸들러에서 일원화해 처리한다 (SPEC §7).
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      invalidateMapStyles();
      updateMinimapViewport();
    });
    syncRightPanel();
  }

  function isAutoFoldCode() { return autoFoldCode; }
  function setAutoFoldCode(on, persist = true) {
    autoFoldCode = !!on;
    if (persist) {
      try { localStorage.setItem('mdv.autoFoldCode', autoFoldCode ? 'on' : 'off'); } catch {}
      if (typeof P4 !== 'undefined') P4.saveSession({ autoFoldCode });
    }
    const body = document.getElementById('docBody');
    if (body) {
      for (const card of body.querySelectorAll('.code-card')) {
        if (typeof card._setFolded === 'function') card._setFolded(autoFoldCode);
      }
      scheduleRightRefresh();
    }
  }

  return {
    isMinimapEnabled,
    setMinimapEnabled,
    isFixedTocEnabled,
    setFixedTocEnabled,
    isAutoFoldCode,
    setAutoFoldCode,
    init,
    apply,
    clear,
    onWritingChange,
    clearDiff,
    jumpChange,
    setTailFollow,
    isTailFollow: () => tailFollow,
    toggleRightPanel,
    openOutline,
    setRightWidth,
    refreshNavigation: scheduleRightRefresh,
    refreshSourceMinimap,
    invalidateMapStyles,
    updateMinimapViewport,
    syncRightPanel,
    isRightVisible,
    navigateToHeading,
    navigateToFragment,
    updateTocSpy,
    currentSectionHeading,
    toggleCurrentSectionFold: () => toggleSectionFold(currentSectionHeading()),
    copyCurrentSection: () => copySection(currentSectionHeading(), state.doc),
    copyText,
    copyCurrentSectionAnchor: () => copySectionAnchor(currentSectionHeading(), state.doc),
    formatSectionAnchor,
    tableToTsv,
    tableToMarkdown,
    sectionMarkdown,
    parseRange, rangeMatcher,
    getMinimapMetrics: computeMinimapMetrics,
    changedCount: () => changedBlocks.length,
  };
})();
