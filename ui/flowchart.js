// 플로차트 탐색과 도구 화면 (SPEC §14.4).
'use strict';

const Flowchart = (() => {
  const HEADER = /^(\s*(?:flowchart|graph))(?=[\s;]|$)(?:[ \t]+(TD|TB|BT|LR|RL)(?=[\s;]|$))?/;
  const DIAMONDS = new Set(['diamond', 'diam', 'decision', 'question']);

  function header(source) {
    const end = source.length;
    let start = 0;
    while (start < end) {
      const next = source.indexOf('\n', start);
      const finish = next === -1 ? end : next;
      const line = source.slice(start, finish).trimStart();
      if (line.startsWith('%%{')) {
        const close = source.indexOf('}%%', start);
        if (close === -1) return null;
        start = close + 3;
        continue;
      }
      if (line && !line.startsWith('%%')) {
        const match = HEADER.exec(source.slice(start, finish));
        return match && { start, finish: start + match[0].length, prefix: match[1], direction: match[2] || 'TD' };
      }
      start = finish + 1;
    }
    return null;
  }

  function alternateSource(source) {
    const match = header(source);
    if (!match) return source;
    const direction = ['LR', 'RL'].includes(match.direction) ? 'TD' : 'LR';
    return source.slice(0, match.start) + match.prefix + ' ' + direction + source.slice(match.finish);
  }

  // 동일한 ID가 레이블·주석·지시문 안에 있어도 노드 참조로 세지 않는다.
  function sourceLines(source, nodeIds, openingLine) {
    const lines = new Map();
    const match = header(source);
    if (!openingLine || !match) return lines;
    const lineOffset = source.slice(0, match.finish).split('\n').length;
    const token = /%%[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\|[^|\n]*\||(?:<)?(?:-+\.+-+|[-=]{2,}|~{3,}|-\.)[>ox]?|\.+-*>|[()[\]{}]|[;@\n]|(?:(?![-=]{2,}|-\.|~{3,})[^\s()[\]{}"'|;@<>=&,:])+|[^\S\n]+|./gu;
    const pairs = { '[': ']', '{': '}', '(': ')' };
    const closing = [];
    let sourceLine = openingLine + lineOffset;
    let first = true;
    let ignore = false;
    let linkLabel = false;
    for (const { 0: text } of source.slice(match.finish).matchAll(token)) {
      const nextLines = text.split('\n').length - 1;
      if (text === '\n' || text === ';') {
        if (!closing.length) { first = true; ignore = false; linkLabel = false; }
      } else if (!ignore && !text.startsWith('%%') && text.trim()) {
        if (Object.hasOwn(pairs, text)) closing.push(pairs[text]);
        else if (text === closing.at(-1)) closing.pop();
        else if (!closing.length) {
          if (first && /^(?:click|style|class|classDef|linkStyle|subgraph|direction|end)$/.test(text)) ignore = true;
          else if (/^(?:--|==|-\.)$/.test(text)) linkLabel = true;
          else if (/^[<.=-]+[>ox]$|^[-=]{3,}$/.test(text)) linkLabel = false;
          else if (!linkLabel && nodeIds.has(text) && !lines.has(text)) lines.set(text, sourceLine);
          first = false;
        }
      }
      sourceLine += nextLines;
    }
    return lines;
  }

  function inspectGraph(model) {
    const nodes = new Map(model.nodes.map((node) => [node.id, node]));
    const groups = new Map(model.groups.map((group) => [
      group.id, { nodes: group.nodes, entry: Symbol(), exit: Symbol() },
    ]));
    const forward = new Map();
    const backward = new Map();
    const connections = [];
    const append = (index, key, link) => {
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(link);
    };
    const add = (from, to, id = null) => {
      const link = { from, to, id };
      append(forward, from, link);
      append(backward, to, link);
      if (id !== null) connections.push(link);
    };

    // 그룹 경계를 통과하는 방향이 섞이지 않도록 진입·진출 정점을 따로 둔다.
    for (const group of groups.values()) {
      for (const member of group.nodes) {
        const nested = groups.get(member);
        if (!nested && !nodes.has(member)) continue;
        add(group.entry, nested?.entry ?? member);
        add(nested?.exit ?? member, group.exit);
      }
    }

    const starts = [];
    const ends = [];
    for (const edge of model.edges) {
      if (edge.hidden) continue;
      add(groups.get(edge.from)?.exit ?? edge.from, groups.get(edge.to)?.entry ?? edge.to, edge.id);
      starts.push(edge.from);
      ends.push(edge.to);
      if (edge.bidirectional) {
        add(groups.get(edge.to)?.exit ?? edge.to, groups.get(edge.from)?.entry ?? edge.from, edge.id);
        starts.push(edge.to);
        ends.push(edge.from);
      }
    }

    // 실제 간선이 연결된 그룹의 멤버만 진입·진출 차수에 반영한다.
    function affected(ids) {
      const pending = [...ids];
      const visited = new Set();
      const real = new Set();
      while (pending.length) {
        const id = pending.pop();
        if (visited.has(id)) continue;
        visited.add(id);
        if (nodes.has(id)) real.add(id);
        else for (const member of groups.get(id)?.nodes ?? []) pending.push(member);
      }
      return real;
    }

    const incoming = affected(ends);
    const outgoing = affected(starts);
    const realIds = [...nodes.keys()];
    const start = realIds.filter((id) => !incoming.has(id) && outgoing.has(id));
    const end = realIds.filter((id) => incoming.has(id) && !outgoing.has(id));
    const isolated = realIds.filter((id) => !incoming.has(id) && !outgoing.has(id));

    // Tarjan SCC는 그룹 가상 정점을 포함해 계산하되 화면에는 실제 노드만 전달한다.
    const active = [];
    const onStack = new Set();
    const order = new Map();
    const low = new Map();
    const cycles = [];
    function visit(id) {
      const index = order.size;
      order.set(id, index);
      low.set(id, index);
      active.push(id);
      onStack.add(id);
      const adjacent = forward.get(id) ?? [];
      for (const { to } of adjacent) {
        if (!order.has(to)) {
          visit(to);
          low.set(id, Math.min(low.get(id), low.get(to)));
        } else if (onStack.has(to)) {
          low.set(id, Math.min(low.get(id), order.get(to)));
        }
      }
      if (low.get(id) !== index) return;
      const component = [];
      do {
        const member = active.pop();
        onStack.delete(member);
        component.push(member);
      } while (component.at(-1) !== id);
      if (component.length > 1 || adjacent.some(({ to }) => to === id)) {
        const real = component.filter((member) => nodes.has(member));
        if (real.length) cycles.push(real);
      }
    }
    for (const id of realIds) if (!order.has(id)) visit(id);

    const unlabeled = model.edges.flatMap((edge) => {
      if (edge.hidden || edge.label.trim()) return [];
      const warnings = [];
      if (DIAMONDS.has(nodes.get(edge.from)?.shape)) warnings.push([edge.from, edge.to]);
      if (edge.bidirectional && DIAMONDS.has(nodes.get(edge.to)?.shape)) warnings.push([edge.to, edge.from]);
      return warnings;
    });

    function reachable(id, links, key) {
      const visited = new Set([id]);
      const pending = [id];
      while (pending.length) {
        for (const link of links.get(pending.pop()) ?? []) {
          const next = link[key];
          if (visited.has(next)) continue;
          visited.add(next);
          pending.push(next);
        }
      }
      return visited;
    }

    function around(id) {
      const upper = reachable(id, backward, 'from');
      const lower = reachable(id, forward, 'to');
      return {
        upperNodes: realIds.filter((node) => node !== id && upper.has(node)),
        lowerNodes: realIds.filter((node) => node !== id && lower.has(node)),
        upperEdges: connections.filter(({ to }) => upper.has(to)).map(({ id }) => id),
        lowerEdges: connections.filter(({ from }) => lower.has(from)).map(({ id }) => id),
      };
    }

    function between(from, to) {
      const down = reachable(from, forward, 'to');
      if (!down.has(to)) return { reverse: reachable(to, forward, 'to').has(from) };
      const up = reachable(to, backward, 'from');
      return {
        nodes: realIds.filter((id) => down.has(id) && up.has(id)),
        edges: connections.filter((link) => down.has(link.from) && up.has(link.to)).map(({ id }) => id),
      };
    }

    return { start, end, isolated, cycles, unlabeled, around, between };
  }

  function centerNode(svg, node, panZoom) {
    const matrix = svg.getScreenCTM();
    if (!panZoom || !matrix) return;
    const rect = svg.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    const x = (rect.left + rect.right - nodeRect.left - nodeRect.right) / 2;
    const y = (rect.top + rect.bottom - nodeRect.top - nodeRect.bottom) / 2;
    const { a, b, c, d } = matrix.inverse();
    panZoom.panBy({ x: x * a + y * c, y: x * b + y * d });
  }

  function element(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  function attach(card, { model, mapping, alternate, makeBtn, expanded, panZoom, toggleDirection, openSource }) {
    const stage = card.querySelector('.mermaid-stage');
    const svg = mapping.svg;
    const panel = element('section', 'flowchart-tools');
    panel.hidden = !expanded;
    panel.setAttribute('aria-label', '플로차트 도구');
    const panelToggle = makeBtn('플로차트 도구', '플로차트 도구 열기', () => {
      panel.hidden = !panel.hidden;
      panelToggle.setAttribute('aria-expanded', String(!panel.hidden));
      if (!panel.hidden) {
        if (stage.hidden) card.querySelector('.flowchart-source-view')?.click();
        filter.focus();
      }
    });
    panelToggle.classList.add('flowchart-toggle');
    panelToggle.setAttribute('aria-expanded', String(expanded));
    card.querySelector('.blk-actions').prepend(panelToggle);
    stage.before(panel);

    const graph = inspectGraph(model);
    const modelNodes = new Map(model.nodes.map((node) => [node.id, node]));
    const name = (id) => modelNodes.get(id)?.label || id;
    const filter = element('input', 'flowchart-filter');
    filter.type = 'search';
    filter.placeholder = '이름 또는 ID 검색';
    filter.setAttribute('aria-label', '플로차트 노드 검색');
    const results = element('select', 'flowchart-results');
    results.size = 4;
    results.setAttribute('aria-label', '플로차트 노드');
    const status = element('p', 'flowchart-status');
    status.setAttribute('role', 'status');
    const toolbar = element('div', 'flowchart-actions');
    const summary = element('details', 'flowchart-summary');
    const directionBtn = makeBtn(alternate ? '원래 방향' : '방향 바꾸기', '플로차트 방향 바꾸기', async () => {
      directionBtn.disabled = true;
      try { await toggleDirection(); }
      finally {
        directionBtn.disabled = false;
        if (!directionBtn.isConnected) card.querySelector('.flowchart-direction')?.focus();
      }
    });
    directionBtn.classList.add('flowchart-direction');
    const rawTooltip = '노드 ID가 처음 등장한 줄로 이동합니다. 정의 위치와 다를 수 있습니다.';
    const sourceBtn = makeBtn('원문으로 이동', rawTooltip, () => openSource(sourceLine()));
    const externalBtn = makeBtn('외부 편집기로 열기', rawTooltip, () => openSource(sourceLine(), { external: true }));
    sourceBtn.disabled = true;
    externalBtn.disabled = true;

    let selected = null;
    let start = null;
    let target = null;
    let findPath = false;
    const pathBtn = makeBtn('두 노드 경로', '시작과 도착 노드 순서로 선택', () => {
      findPath = !findPath;
      start = target = null;
      pathBtn.setAttribute('aria-pressed', String(findPath));
      if (findPath) {
        clearMarks();
        status.textContent = '시작 노드를 선택하세요.';
      } else if (selected) {
        showAround(selected);
      }
    });
    pathBtn.setAttribute('aria-pressed', 'false');
    toolbar.append(pathBtn, directionBtn);
    if (openSource) toolbar.append(sourceBtn, externalBtn);
    panel.append(filter, results, toolbar, status, summary);

    const counts = element('summary', '', '구조 점검 · 노드 ' + model.nodes.length + '개 · 간선 ' + model.edges.length + '개');
    const rows = element('dl', 'flowchart-check');
    const list = (items) => items.length ? items.map(name).join(', ') : '없음';
    const checks = [
      ['시작 노드', list(graph.start)],
      ['끝 노드', list(graph.end)],
      ['고립 노드', list(graph.isolated)],
      ['순환', graph.cycles.length ? graph.cycles.map((cycle) => '[' + list(cycle) + ']').join(', ') : '없음'],
      ['레이블 없는 분기', graph.unlabeled.length ? graph.unlabeled.map(([a, b]) => name(a) + ' → ' + name(b)).join(', ') : '없음'],
    ];
    for (const [key, value] of checks) rows.append(element('dt', '', key), element('dd', '', value));
    summary.append(counts, rows);

    function sourceLine() {
      return modelNodes.get(selected)?.line;
    }

    const marks = new Map();
    function mark(el, className) {
      if (!el) return;
      el.classList.add(className);
      if (!marks.has(el)) marks.set(el, new Set());
      marks.get(el).add(className);
    }
    function clearMarks() {
      for (const [el, classes] of marks) el.classList.remove(...classes);
      marks.clear();
    }
    function markNodes(ids, kind) {
      for (const id of ids) mark(mapping.nodes.get(id), kind);
    }
    function markEdges(ids, kind) {
      for (const id of ids) {
        for (const el of mapping.edges.get(id) ?? []) mark(el, kind);
      }
    }

    function showAround(id) {
      const flow = graph.around(id);
      clearMarks();
      markNodes(flow.upperNodes, 'flowchart-upstream');
      markNodes(flow.lowerNodes, 'flowchart-downstream');
      markEdges(flow.upperEdges, 'flowchart-upstream');
      markEdges(flow.lowerEdges, 'flowchart-downstream');
      markNodes([id], 'flowchart-selected');
      status.textContent = name(id) + ' · 상류 ' + flow.upperNodes.length + '개 · 하류 ' + flow.lowerNodes.length + '개';
    }

    function select(id) {
      const node = mapping.nodes.get(id);
      if (!node) return;
      selected = id;
      results.value = id;
      sourceBtn.disabled = !sourceLine();
      externalBtn.disabled = !sourceLine();
      if (!stage.hidden) centerNode(svg, node, panZoom());
      if (!findPath) {
        showAround(id);
        return;
      }
      if (start === null || target !== null || id === start) {
        start = id;
        target = null;
        clearMarks();
        markNodes([id], 'flowchart-selected');
        status.textContent = name(id) + '에서 갈 도착 노드를 선택하세요.';
        return;
      }
      target = id;
      const path = graph.between(start, target);
      clearMarks();
      const pair = name(start) + ' → ' + name(target);
      if (path.nodes) {
        markNodes(path.nodes, 'flowchart-path');
        markEdges(path.edges, 'flowchart-path');
        status.textContent = pair + ' · 경로에 포함된 노드 ' + path.nodes.length + '개';
      } else {
        status.textContent = pair + ' · 경로 없음 · 반대 방향 경로 ' + (path.reverse ? '있음' : '없음');
      }
      markNodes([start, target], 'flowchart-selected');
    }

    function updateResults() {
      const query = filter.value.trim().toLocaleLowerCase();
      const items = [];
      for (const { id, label } of model.nodes) {
        if (query && !id.toLocaleLowerCase().includes(query) && !label.toLocaleLowerCase().includes(query)) continue;
        const option = element('option', '', label && label !== id ? label + ' · ' + id : id);
        option.value = id;
        items.push(option);
      }
      results.replaceChildren(...items);
      results.value = selected ?? '';
      if (!items.length) status.textContent = '검색 결과가 없습니다.';
    }
    filter.addEventListener('input', updateResults);
    filter.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || !results.options.length) return;
      event.preventDefault();
      select(results.value || results.options[0].value);
    });
    results.addEventListener('change', () => select(results.value));
    updateResults();

    // 드래그로 도형을 잡아 이동하는 동작은 노드 선택을 일으키지 않는다.
    const nodeByElement = new Map([...mapping.nodes].map(([id, el]) => [el, id]));
    let pointerStart = null;
    svg.addEventListener('pointerdown', (event) => { pointerStart = [event.clientX, event.clientY]; });
    svg.addEventListener('click', (event) => {
      if (panel.hidden || (pointerStart && Math.hypot(event.clientX - pointerStart[0], event.clientY - pointerStart[1]) > 5)) return;
      let el = event.target;
      while (el && el !== svg) {
        if (nodeByElement.has(el)) { select(nodeByElement.get(el)); return; }
        el = el.parentElement;
      }
    });
    return { panel, panelToggle };
  }

  return { header, alternateSource, sourceLines, attach };
})();
