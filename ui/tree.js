// 왼쪽 문서 트리 (SPEC §3.2): 접기/펼치기, 필터, 현재 문서 강조, 너비 조절.
'use strict';

const DocTree = (() => {
  let data = null;               // { rootName, nodes, truncated }
  let activeRel = '';
  let onOpen = () => {};
  const collapsed = new Set();   // 접은 폴더 rel (기본: 모두 펼침)

  function init(opts) {
    onOpen = opts.onOpen;
    document.getElementById('treeFilter').addEventListener('input', render);
    initResize();
  }

  function setData(tree) { data = tree; render(); }
  function setActive(rel) {
    activeRel = rel || '';
    // 현재 문서의 상위 폴더는 자동으로 펼친다
    const parts = activeRel.split('/');
    for (let i = 1; i < parts.length; i++) collapsed.delete(parts.slice(0, i).join('/'));
    render();
  }

  function matches(node, q) {
    if (!q) return true;
    if (!node.dir) return node.name.toLowerCase().includes(q) || (node.title || '').toLowerCase().includes(q);
    return node.children.some((c) => matches(c, q));
  }

  function render() {
    const box = document.getElementById('tree');
    const head = document.getElementById('treeRoot');
    box.replaceChildren();
    if (!data) { head.textContent = '문서'; return; }
    head.textContent = data.rootName || '문서';
    const q = document.getElementById('treeFilter').value.trim().toLowerCase();
    const ul = list(data.nodes, q, 0);
    if (ul.childElementCount === 0) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = q ? '일치하는 문서가 없습니다' : 'Markdown 문서가 없습니다';
      box.appendChild(p);
    } else box.appendChild(ul);
    if (data.truncated) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = '항목이 많아 일부만 표시합니다';
      box.appendChild(p);
    }
  }

  function list(nodes, q, depth) {
    const ul = document.createElement('ul');
    ul.className = 'tree-list';
    for (const n of nodes) {
      if (!matches(n, q)) continue;
      const li = document.createElement('li');
      const row = document.createElement('div');
      row.className = 'tree-row' + (n.dir ? ' dir' : '') + (n.rel === activeRel ? ' active' : '');
      row.style.paddingLeft = `${8 + depth * 14}px`;
      const open = n.dir && (q || !collapsed.has(n.rel));
      const twisty = document.createElement('span');
      twisty.className = 'twisty';
      twisty.textContent = n.dir ? (open ? '▾' : '▸') : '';
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = n.dir ? n.name : (n.title || n.name);
      row.title = n.dir ? n.rel : `${n.title ? `${n.title}\n` : ''}${n.rel}${n.status ? `\n상태: ${n.status}` : ''}`;
      row.append(twisty, icon(n.dir ? 'i-folder' : 'i-file'), label);
      if (!n.dir && n.status) {
        // 상태는 작은 점으로 (제목이 잘리지 않도록). 값은 툴팁에
        const dot = document.createElement('span');
        dot.className = `status-dot status-${n.status.toLowerCase().replace(/[^a-z0-9-]/g, '')}`;
        dot.setAttribute('aria-label', `상태: ${n.status}`);
        row.appendChild(dot);
      }
      row.addEventListener('click', () => {
        if (n.dir) {
          if (collapsed.has(n.rel)) collapsed.delete(n.rel); else collapsed.add(n.rel);
          render();
        } else onOpen(n.rel);
      });
      li.appendChild(row);
      if (n.dir && open) li.appendChild(list(n.children, q, depth + 1));
      ul.appendChild(li);
    }
    return ul;
  }

  function icon(id) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${id}`);
    svg.appendChild(use);
    return svg;
  }

  function initResize() {
    const handle = document.getElementById('sideResize');
    const layout = document.getElementById('layout');
    handle.addEventListener('pointerdown', (e) => {
      handle.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const w = Math.min(480, Math.max(160, ev.clientX));
        layout.style.setProperty('--side-w', `${w}px`);
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        try { localStorage.setItem('mdv.sideWidth', layout.style.getPropertyValue('--side-w')); } catch {}
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up, { once: true });
    });
    try {
      const w = localStorage.getItem('mdv.sideWidth');
      if (w) layout.style.setProperty('--side-w', w);
    } catch {}
  }

  return { init, setData, setActive };
})();
