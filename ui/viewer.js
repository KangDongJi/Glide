// 본문 DOM 교체와 스크롤 앵커 (SPEC §5.3), frontmatter 표 (SPEC §4.2).
'use strict';

const Viewer = (() => {
  const content = () => document.getElementById('content');
  const body = () => document.getElementById('docBody');
  const canParkBody = 'inert' in HTMLElement.prototype;
  const parkedBodies = new Map();
  let rendered = null;

  function dropBody(doc) {
    parkedBodies.get(doc)?.node.remove();
    parkedBodies.delete(doc);
    if (rendered?.doc === doc) rendered = null;
  }

  function activateBody(doc, reuse) {
    const current = body();
    const cached = parkedBodies.get(doc);
    const hit = reuse && cached && cached.html === doc.html && !doc.writing;
    if (rendered?.doc === doc) return { node:current, hit:false };
    if (cached && !hit) dropBody(doc);
    // 다시 열 때 재구성이 필요한 도구·미디어와 사용자가 접어 둔 본문은 기존 렌더링을 사용한다.
    const park = rendered && rendered.html === rendered.doc.html && !rendered.doc.writing &&
      !current.querySelector('img, .img-missing, .mermaid-card, .erd-card, .code-more, .table-wrap, ' +
        '.math-deferred, .math-show-source, .sec-folded, .chg-add, .chg-mod');
    if (!park && !hit) return { node:current, hit:false };

    // 폭을 유지한 채 화면에서 빼면 다음에 켤 때 본문 줄바꿈과 레이아웃을 재사용할 수 있다.
    const width = park ? getComputedStyle(current).width : '';
    const toc = document.getElementById('docToc');
    current.before(toc);
    current.removeAttribute('id');
    if (park) {
      const ids = [...current.querySelectorAll('[id]')].map(node => [node, node.id]);
      for (const [node] of ids) node.removeAttribute('id');
      current.style.width = width;
      current.inert = true;
      parkedBodies.set(rendered.doc, { ...rendered, node:current, ids });
    } else {
      current.remove();
    }
    const next = hit ? cached.node : document.createElement('div');
    next.id = 'docBody';
    next.classList.add('doc-body');
    next.inert = false;
    next.style.removeProperty('width');
    if (hit) {
      for (const [node, id] of cached.ids) node.id = id;
      parkedBodies.delete(doc);
    } else toc.after(next);
    return { node:next, hit:!!hit };
  }

  function rememberBody(doc, node) {
    // 작은 본문은 교체 비용이 낮으므로 큰 본문의 레이아웃만 보관한다.
    const retain = canParkBody && (doc.html?.length ?? 0) >= 512 * 1024;
    node.classList.toggle('doc-body-retained', retain);
    rendered = retain ? { doc, html:doc.html } : null;
  }

  /** 본문 최상위 블록 목록 (data-sourcepos가 있는 직계 자식) */
  function blocks() {
    return [...body().children].filter((el) => el.dataset && el.dataset.sourcepos);
  }
  function startLine(el) {
    return parseInt(el.dataset.sourcepos, 10) || 0;
  }

  function contentTop() {
    const top = content().getBoundingClientRect().top;
    const header = $('#docHeader');
    return top + (header.parentElement.id === 'doc' ? header.offsetHeight : 0);
  }

  /** 화면 최상단 블록의 시작 줄과 블록 안 위치 비율 (이진 탐색으로 O(log N) 측정) */
  function captureAnchor() {
    const c = content();
    const list = blocks();
    if (!list.length) return null;
    const top = contentTop();
    let lo = 0, hi = list.length - 1, found = -1, foundRect = null;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const r = list[mid].getBoundingClientRect();
      if (r.bottom > top + 1) {
        found = mid;
        foundRect = r;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    if (found < 0 || !foundRect) return null;
    const el = list[found];
    const ratio = foundRect.height > 0 ? Math.min(1, Math.max(0, (top - foundRect.top) / foundRect.height)) : 0;
    return { line: startLine(el), ratio, atTop: c.scrollTop <= 0 };
  }

  /** anchor.rs::map_line과 같은 규칙: 이전 줄 → 새 줄 (삭제됐으면 다음 생존 줄) */
  function mapLine(lm, oldLine) {
    for (const [os, ns, len] of lm.equal) {
      if (oldLine >= os && oldLine < os + len) return { line: ns + (oldLine - os), exact: true };
      if (os > oldLine) return { line: ns, exact: false };
    }
    const last = lm.equal[lm.equal.length - 1];
    const end = last ? last[1] + last[2] : 1;
    return { line: Math.min(end, Math.max(1, lm.newLineCount)), exact: false };
  }

  /** 새 줄 번호를 포함하거나 그 뒤에 오는 첫 블록 */
  function blockAtOrAfter(line) {
    const list = blocks();
    let candidate = null;
    for (const el of list) {
      const [a, b] = el.dataset.sourcepos.split('-');
      const s = parseInt(a, 10), e = parseInt(b, 10) || s;
      if (line >= s && line <= e) return el;
      if (s > line) { candidate = el; break; }
    }
    return candidate || list[list.length - 1] || null;
  }

  function scrollToBlock(el, ratio) {
    const c = content();
    const top = contentTop();
    const r = el.getBoundingClientRect();
    c.scrollTop += (r.top - top) + ratio * r.height;
  }

  // 복원 세대: 새 렌더링이 오면 이전 렌더링의 지연 보정(rAF·타이머·이미지 load)은 모두 무효
  let generation = 0;
  let restoreTimer = null;

  /** 줄 대응표로 앵커를 옮겨 복원. 이미지 로드 등으로 높이가 바뀌면 한 번 더 보정 */
  function restoreAnchor(anchor, lineMap) {
    const gen = ++generation;
    clearTimeout(restoreTimer);
    if (!anchor) return;
    const { line, exact } = lineMap ? mapLine(lineMap, anchor.line) : { line: anchor.line, exact: true };
    const el = blockAtOrAfter(line);
    if (!el) return;
    // 블록이 삭제됐으면 다음 블록의 맨 위로
    const ratio = exact && startLine(el) === line ? anchor.ratio : 0;
    // 이전 렌더링의 요소(이미 DOM에서 빠짐)로 보정하면 스크롤이 엉뚱하게 움직인다
    // 문서 맨 위에서 다시 그리면 문서 정보까지 보이도록 맨 위를 유지한다.
    const apply = () => {
      if (gen !== generation || !el.isConnected) return;
      if (anchor.atTop) content().scrollTop = 0;
      else scrollToBlock(el, ratio);
    };
    apply();
    requestAnimationFrame(apply);
    for (const img of body().querySelectorAll('img')) {
      if (!img.complete) img.addEventListener('load', apply, { once: true });
    }
    restoreTimer = setTimeout(apply, 300);
    return el;
  }

  /** frontmatter 표: 모든 값은 textContent로만 넣는다 */
  function frontmatterNode(fm, edits = null) {
    if (!fm) return null;
    const wrap = document.createElement('details');
    wrap.className = 'frontmatter';
    wrap.open = true;
    const summary = document.createElement('summary');
    summary.textContent = '문서 정보';
    wrap.appendChild(summary);
    if (!fm.entries) {
      wrap.open = true;
      const badge = document.createElement('div');
      badge.className = 'fm-error';
      badge.textContent = `frontmatter를 해석하지 못했습니다: ${fm.error || ''}`;
      const pre = document.createElement('pre');
      pre.textContent = fm.raw;
      wrap.append(badge, pre);
      return wrap;
    }
    if (fm.entries.length === 0) return null;
    const items = edits ? StructuredEdit.properties(edits.text, fm.entries) : new Map();
    const dl = document.createElement('dl');
    dl.className = 'props';
    for (const [key, value] of fm.entries) {
      const dt = document.createElement('dt');
      dt.textContent = key;
      const dd = document.createElement('dd');
      const tokens = items.get(key);
      if (tokens?.length) {
        tokens.forEach((item, index) => {
          const slot = document.createElement('span');
          slot.className = 'property-value';
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'property-edit';
          if (Array.isArray(value)) button.classList.add('chip');
          if (key.toLowerCase() === 'status' && typeof item.value === 'string') {
            button.classList.add('chip', 'status', `status-${item.value.toLowerCase().replace(/[^a-z0-9-]/g, '')}`);
          }
          button.dataset.propertySlot = JSON.stringify([key, index]);
          button.appendChild(valueNode(item.value));
          const label = Array.isArray(value) ? `${key} ${index + 1}번째 값 편집` : `${key} 편집`;
          button.setAttribute('aria-label', label);
          button.onclick = () => StructuredEdit.openField(slot, {
            value:item.value === null ? '' : String(item.value), label,
            commit:next => edits.apply(key, index, item.source, next),
          });
          slot.appendChild(button);
          dd.appendChild(slot);
        });
      } else if (key.toLowerCase() === 'status' && typeof value === 'string') {
        const chip = document.createElement('span');
        chip.className = `chip status status-${value.toLowerCase().replace(/[^a-z0-9-]/g, '')}`;
        chip.textContent = value;
        dd.appendChild(chip);
      } else dd.appendChild(valueNode(value));
      dl.append(dt, dd);
    }
    wrap.appendChild(dl);
    return wrap;
  }

  function valueNode(v) {
    if (Array.isArray(v) && v.every((x) => typeof x !== 'object' || x === null)) {
      const span = document.createElement('span');
      for (const x of v) {
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.textContent = x === null ? '—' : String(x);
        span.appendChild(chip);
      }
      return span;
    }
    if (v !== null && typeof v === 'object') {
      const pre = document.createElement('code');
      pre.textContent = JSON.stringify(v);
      return pre;
    }
    return document.createTextNode(v === null ? '—' : String(v));
  }

  /** 새 문서를 열 때: 진행 중인 보정을 모두 무효화 */
  function resetAnchor() { generation++; clearTimeout(restoreTimer); }

  return { activateBody, rememberBody, dropBody, captureAnchor, restoreAnchor, resetAnchor, mapLine, blocks, startLine, frontmatterNode, scrollToBlock, blockAtOrAfter, contentTop };
})();
