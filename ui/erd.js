// P3b ERD 뷰어 도구 (SPEC §4.7, §10 P3b).
// - 첫 줄이 `erDiagram`인 Mermaid 블록에 ERD 도구(검색·이동·연관 강조·컬럼 상세·화면 맞춤·저장·결과 복사)를 붙인다.
// - `CREATE TABLE`이 있는 SQL 코드 블록에 "ERD로 보기" 토글을 제공해 Rust `ddl_to_erd`로 변환한다.
// - 문서 유래 값은 모두 textContent로만 삽입한다. SVG 요소 대응은 diagram.js의 MermaidAdapter에 격리한다.
'use strict';

const Erd = (() => {
  /* ---------- 1. Mermaid erDiagram 원문 → 모델 파서 (직접 erDiagram 블록용) ---------- */
  function parseMermaidEr(src) {
    const tablesMap = new Map();
    const relations = [];
    const getTable = (id, displayName) => {
      if (!tablesMap.has(id)) {
        tablesMap.set(id, {
          id,
          name: displayName || id,
          displayName: displayName || id,
          columns: [],
          pk: [],
          uniques: [],
        });
      } else if (displayName && tablesMap.get(id).displayName === id) {
        tablesMap.get(id).name = displayName;
        tablesMap.get(id).displayName = displayName;
      }
      return tablesMap.get(id);
    };

    const lines = String(src || '').split('\n');
    let cur = null;
    let relSeq = 0;

    for (const raw of lines) {
      const l = raw.trim();
      if (!l || l.startsWith('%%') || /^erDiagram\b/.test(l) || /^direction\b/i.test(l)) continue;

      if (cur) {
        if (l === '}') { cur = null; continue; }
        // <type> <name> [PK,FK,UK] ["comment"]
        const m = l.match(/^(\S+)\s+(\S+)(?:\s+((?:PK|FK|UK)(?:\s*,\s*(?:PK|FK|UK))*))?(?:\s+"([^"]*)")?/i);
        if (m) {
          const keys = m[3] ? m[3].split(/\s*,\s*/).map((k) => k.toUpperCase()) : [];
          const colName = m[2].replace(/^`|`$/g, '');
          cur.columns.push({
            name: colName,
            type: m[1],
            nullable: !keys.includes('PK'),
            keys,
            comment: m[4] || null,
          });
          if (keys.includes('PK') && !cur.pk.includes(colName)) cur.pk.push(colName);
          if (keys.includes('UK')) cur.uniques.push([colName]);
        }
        continue;
      }

      // 별칭 포함 엔티티 블록: T1["주문"] {  또는  USERS {
      let m = l.match(/^([^\s{\[]+)\s*\[\s*"([^"]+)"\s*\]\s*\{$/);
      if (m) { cur = getTable(m[1], m[2]); continue; }
      m = l.match(/^"([^"]+)"\s*\{$/);
      if (m) { cur = getTable(m[1], m[1]); continue; }
      m = l.match(/^([^\s{]+)\s*\{$/);
      if (m) { cur = getTable(m[1], m[1]); continue; }

      // 관계: PARENT ||--o{ CHILD : "label"
      m = l.match(/^("[^"]+"|[^\s]+)\s+([^\s]{2,4}(?:--|\.\.)[^\s]{2,4})\s+("[^"]+"|[^\s]+)\s*:\s*(.+)$/);
      if (m) {
        const a = m[1].replace(/^"|"$/g, '');
        const card = m[2];
        const b = m[3].replace(/^"|"$/g, '');
        const label = m[4].trim().replace(/^"|"$/g, '');
        getTable(a);
        getTable(b);
        relSeq += 1;
        relations.push({
          id: `R${relSeq}`,
          parent: a,
          child: b,
          parentCols: [],
          childCols: [],
          cardinality: card,
          name: label || null,
        });
      }
    }

    return {
      dialect: 'mermaid',
      tables: [...tablesMap.values()],
      relations,
      unsupported: [],
    };
  }

  /** Rust ErdResult와 Mermaid 파싱 모델을 공통 내부 표현으로 정규화한다 */
  function normalizeModel(raw) {
    if (!raw) return null;
    const fkByTable = new Map();
    for (const r of raw.relations || []) {
      if (!fkByTable.has(r.child)) fkByTable.set(r.child, new Set());
      const s = fkByTable.get(r.child);
      for (const c of r.childCols || []) s.add(String(c).toLowerCase());
    }
    const tables = (raw.tables || []).map((t) => {
      const pkSet = new Set((t.pk || []).map((c) => String(c).toLowerCase()));
      const singleUkSet = new Set(
        (t.uniques || []).filter((u) => Array.isArray(u) && u.length === 1).map((u) => String(u[0]).toLowerCase()),
      );
      const fkSet = fkByTable.get(t.id) || new Set();
      const columns = (t.columns || []).map((c) => {
        const low = String(c.name || '').toLowerCase();
        const keys = Array.isArray(c.keys) ? [...c.keys] : [];
        if (!keys.length) {
          if (pkSet.has(low)) keys.push('PK');
          if (fkSet.has(low)) keys.push('FK');
          if (singleUkSet.has(low) && !pkSet.has(low)) keys.push('UK');
        }
        return {
          name: String(c.name || ''),
          type: String(c.type || ''),
          nullable: c.nullable !== false,
          keys,
          comment: c.comment || null,
        };
      });
      return {
        id: String(t.id),
        schema: t.schema || null,
        name: String(t.name || t.id),
        displayName: String(t.displayName || (t.schema ? `${t.schema}.${t.name}` : (t.name || t.id))),
        columns,
        pk: t.pk || [],
        uniques: t.uniques || [],
      };
    });
    return {
      dialect: raw.dialect || 'mermaid',
      tables,
      relations: (raw.relations || []).map((r) => ({
        id: String(r.id || ''),
        parent: String(r.parent),
        child: String(r.child),
        parentCols: r.parentCols || [],
        childCols: r.childCols || [],
        cardinality: String(r.cardinality || ''),
        name: r.name || null,
      })),
      unsupported: (raw.unsupported || []).map((u) => ({
        span: String(u.span || ''),
        reason: String(u.reason || ''),
      })),
    };
  }

  /* ---------- 2. 카드에 ERD UI 조립·연관 강조·검색·상세 ---------- */
  function ensureErdLayout(card) {
    let body = card.querySelector('.erd-body');
    const stage = card.querySelector('.mermaid-stage');
    if (!body && stage) {
      body = document.createElement('div');
      body.className = 'erd-body';
      stage.replaceWith(body);
      body.appendChild(stage);

      const side = document.createElement('aside');
      side.className = 'erd-side';
      side.setAttribute('aria-label', 'ERD 테이블 탐색 및 상세');

      const head = document.createElement('div');
      head.className = 'erd-side-head';
      const filter = document.createElement('input');
      filter.type = 'search';
      filter.className = 'erd-filter';
      filter.placeholder = '테이블·컬럼 검색';
      filter.setAttribute('aria-label', '테이블·컬럼 검색');
      filter.autocomplete = 'off';
      filter.spellcheck = false;
      const summary = document.createElement('div');
      summary.className = 'erd-summary';
      head.append(filter, summary);

      const list = document.createElement('div');
      list.className = 'erd-tables';
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-label', '테이블 목록');

      const detail = document.createElement('div');
      detail.className = 'erd-detail';

      side.append(head, list, detail);
      body.appendChild(side);
    }
    return body;
  }

  function clearHighlightClasses(svgEl) {
    if (!svgEl) return;
    svgEl.classList.remove('erd-focus');
    svgEl.querySelectorAll('.erd-dim, .erd-hit').forEach((el) => {
      el.classList.remove('erd-dim', 'erd-hit');
    });
  }

  function attach(card, opts = {}) {
    const mermaidSrc = opts.mermaidSrc || card.dataset.src || '';
    const model = normalizeModel(opts.model || parseMermaidEr(mermaidSrc));
    if (!model) return;

    card.classList.add('erd-card');
    const tag = card.querySelector('.blk-lang');
    if (tag) tag.textContent = opts.isDdl ? `erd (${model.dialect})` : 'erd';

    const body = ensureErdLayout(card);
    const stage = card.querySelector('.mermaid-stage');
    const svgEl = stage?.querySelector('svg');
    const filterInput = body.querySelector('.erd-filter');
    const summaryEl = body.querySelector('.erd-summary');
    const listEl = body.querySelector('.erd-tables');
    const detailEl = body.querySelector('.erd-detail');

    const erdState = {
      model,
      mermaidSrc,
      selectedId: null,
      mapping: null,
      highlightEnabled: false,
      mappingReason: '',
    };
    card._erd = erdState;

    // SVG ↔ 모델 매핑 (diagram.js의 버전별 어댑터에 격리, SPEC §4.7 · §10 P3b ⑨)
    const evaluateMapping = () => {
      const m = Diagram.MermaidAdapter.mapErSvg(svgEl, model);
      erdState.mapping = m;
      erdState.highlightEnabled = !!m.ok;
      erdState.mappingReason = m.ok ? '' : (m.reason || 'SVG 매핑이 모호합니다');
      if (!m.ok) clearHighlightClasses(svgEl);
      return m;
    };
    evaluateMapping();

    // 툴바에 ERD 전용 버튼 추가 (기존 Mermaid 도구 재사용)
    const actions = card.querySelector('.blk-actions');
    if (actions) {
      const btnCopyMermaid = Diagram.makeBtn('erDiagram 복사', 'erDiagram 원문 복사', () => {
        Diagram.copyText(mermaidSrc, 'erDiagram 원문을 복사했습니다');
      });
      const btnClear = Diagram.makeBtn('선택 해제', '테이블 선택 해제', () => selectTable(null));
      btnClear.classList.add('erd-clear-btn');
      btnClear.hidden = true;
      const btnPanel = Diagram.makeBtn('ERD 패널', '테이블·상세 패널 접기/펼치기', () => {
        const hidden = body.classList.toggle('erd-side-hidden');
        btnPanel.setAttribute('aria-pressed', String(!hidden));
        setTimeout(() => {
          const pz = card._pz;
          if (pz) { pz.resize(); pz.fit(); pz.center(); }
        }, 0);
      });
      btnPanel.setAttribute('aria-pressed', 'true');
      actions.append(btnClear, btnCopyMermaid, btnPanel);
    }

    function neighborsOf(tableId) {
      const set = new Set([tableId]);
      for (const r of model.relations) {
        if (r.parent === tableId) set.add(r.child);
        if (r.child === tableId) set.add(r.parent);
      }
      return set;
    }

    function applyHighlight(tableId) {
      if (!svgEl) return;
      const m = erdState.mapping?.ok ? erdState.mapping : evaluateMapping();
      if (!m.ok || !tableId) {
        clearHighlightClasses(svgEl);
        return;
      }
      const keep = neighborsOf(tableId);
      svgEl.classList.add('erd-focus');
      for (const [id, g] of m.entityMap.entries()) {
        g.classList.toggle('erd-dim', !keep.has(id));
        g.classList.toggle('erd-hit', id === tableId);
      }
      const activeEdgeIdxs = new Set();
      m.edges.forEach((edge, idx) => {
        const on = edge.a === tableId || edge.b === tableId;
        edge.el.classList.toggle('erd-dim', !on);
        if (on) activeEdgeIdxs.add(idx);
      });
      for (const lbl of m.labels) {
        lbl.el.classList.toggle('erd-dim', lbl.edgeIdx >= 0 && !activeEdgeIdxs.has(lbl.edgeIdx));
      }
    }

    function panToTable(tableId) {
      const m = erdState.mapping;
      const g = m?.entityMap?.get(tableId);
      if (!g || !stage) return;
      const pz = Diagram.ensurePanZoom(card);
      if (!pz) return;
      const gr = g.getBoundingClientRect();
      const sr = stage.getBoundingClientRect();
      if (gr.width > 0 && sr.width > 0) {
        pz.panBy({
          x: (sr.left + sr.width / 2) - (gr.left + gr.width / 2),
          y: (sr.top + sr.height / 2) - (gr.top + gr.height / 2),
        });
      }
    }

    function renderSummary() {
      const parts = [`테이블 ${model.tables.length}개`, `관계 ${model.relations.length}개`];
      if (model.unsupported.length) parts.push(`미지원 ${model.unsupported.length}건`);
      if (!erdState.highlightEnabled) parts.push('강조 꺼짐');
      summaryEl.textContent = parts.join(' · ');
    }

    function renderList() {
      const q = (filterInput.value || '').trim().toLowerCase();
      listEl.replaceChildren();
      for (const t of model.tables) {
        const nameHit = !q || t.displayName.toLowerCase().includes(q) || t.name.toLowerCase().includes(q);
        const colHits = q ? t.columns.filter((c) => c.name.toLowerCase().includes(q)) : [];
        if (q && !nameHit && colHits.length === 0) continue;

        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'erd-t' + (t.id === erdState.selectedId ? ' sel' : '');
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(t.id === erdState.selectedId));
        row.dataset.tableId = t.id;

        const lbl = document.createElement('span');
        lbl.className = 'erd-t-name';
        lbl.textContent = t.displayName;
        const meta = document.createElement('small');
        meta.className = 'erd-t-meta';
        meta.textContent = (!nameHit && colHits.length)
          ? colHits.map((c) => c.name).join(', ')
          : `${t.columns.length}열`;
        row.append(lbl, meta);
        row.onclick = () => {
          const next = t.id === erdState.selectedId ? null : t.id;
          selectTable(next);
          if (next) panToTable(next);
        };
        listEl.appendChild(row);
      }
      if (listEl.childElementCount === 0) {
        const empty = document.createElement('div');
        empty.className = 'erd-empty muted';
        empty.textContent = '일치하는 테이블·컬럼이 없습니다';
        listEl.appendChild(empty);
      }
    }

    function tableLabelById(id) {
      const found = model.tables.find((t) => t.id === id);
      return found ? found.displayName : id;
    }

    function renderDetail() {
      detailEl.replaceChildren();
      if (!erdState.highlightEnabled && erdState.mappingReason) {
        const note = document.createElement('div');
        note.className = 'erd-warn-note';
        note.textContent = `연관 강조 비활성: ${erdState.mappingReason}`;
        detailEl.appendChild(note);
      }

      const t = model.tables.find((x) => x.id === erdState.selectedId);
      if (t) {
        const h = document.createElement('h4');
        h.className = 'erd-detail-title';
        h.textContent = t.displayName;
        detailEl.appendChild(h);

        if (t.columns.length) {
          const tbl = document.createElement('table');
          tbl.className = 'erd-col-table';
          const tbody = document.createElement('tbody');
          for (const c of t.columns) {
            const tr = document.createElement('tr');
            const tdName = document.createElement('td');
            tdName.className = 'erd-col-name';
            const nameSpan = document.createElement('span');
            nameSpan.textContent = c.name;
            tdName.appendChild(nameSpan);
            for (const k of c.keys) {
              const badge = document.createElement('span');
              badge.className = `erd-k erd-k-${k.toLowerCase()}`;
              badge.textContent = k;
              tdName.appendChild(badge);
            }
            if (!c.nullable && !c.keys.includes('PK')) {
              const nn = document.createElement('span');
              nn.className = 'erd-k erd-k-nn';
              nn.textContent = 'NN';
              tdName.appendChild(nn);
            }

            const tdType = document.createElement('td');
            tdType.className = 'erd-col-type';
            const typeDiv = document.createElement('div');
            typeDiv.textContent = c.type;
            tdType.appendChild(typeDiv);
            if (c.comment) {
              const cm = document.createElement('div');
              cm.className = 'erd-col-note';
              cm.textContent = c.comment;
              tdType.appendChild(cm);
            }
            tr.append(tdName, tdType);
            tbody.appendChild(tr);
          }
          tbl.appendChild(tbody);
          detailEl.appendChild(tbl);
        } else {
          const p = document.createElement('div');
          p.className = 'muted';
          p.textContent = '컬럼 정의 없음';
          detailEl.appendChild(p);
        }

        const rels = model.relations.filter((r) => r.parent === t.id || r.child === t.id);
        if (rels.length) {
          const relBox = document.createElement('div');
          relBox.className = 'erd-rels';
          const relHead = document.createElement('div');
          relHead.className = 'erd-subhead';
          relHead.textContent = '관계';
          relBox.appendChild(relHead);
          for (const r of rels) {
            const line = document.createElement('div');
            line.className = 'erd-rel-row';
            const pName = tableLabelById(r.parent);
            const cName = tableLabelById(r.child);
            const colsInfo = r.childCols.length
              ? ` (${r.childCols.join(', ')}${r.parentCols.length ? ' → ' + r.parentCols.join(', ') : ''})`
              : `${r.name ? ' : ' + r.name : ''} (열 정보 미지정)`;
            line.textContent = `${pName} ${r.cardinality} ${cName}${colsInfo}`;
            relBox.appendChild(line);
          }
          detailEl.appendChild(relBox);
        }
      } else {
        const hint = document.createElement('div');
        hint.className = 'muted';
        hint.textContent = '테이블을 선택하면 컬럼과 관계가 표시됩니다';
        detailEl.appendChild(hint);
      }

      if (model.unsupported.length) {
        const uBox = document.createElement('div');
        uBox.className = 'erd-unsupported';
        const uHead = document.createElement('div');
        uHead.className = 'erd-subhead';
        uHead.textContent = `미지원 구문 (${model.unsupported.length}건)`;
        uBox.appendChild(uHead);
        for (const u of model.unsupported) {
          const item = document.createElement('div');
          item.className = 'erd-unsup-item';
          const sp = document.createElement('div');
          sp.className = 'erd-unsup-span';
          sp.textContent = u.span;
          const rs = document.createElement('div');
          rs.className = 'erd-unsup-reason';
          rs.textContent = u.reason;
          item.append(sp, rs);
          uBox.appendChild(item);
        }
        detailEl.appendChild(uBox);
      }
    }

    function selectTable(tableId) {
      erdState.selectedId = tableId;
      const clearBtn = card.querySelector('.erd-clear-btn');
      if (clearBtn) clearBtn.hidden = !tableId;
      applyHighlight(tableId);
      renderList();
      renderDetail();
      renderSummary();
    }

    // SVG 엔티티 클릭 시 선택·연관 강조, 빈 공간 클릭 시 해제 (재렌더 시 이전 리스너 해제)
    card._erdAbort?.abort();
    const ac = new AbortController();
    card._erdAbort = ac;
    if (svgEl) {
      for (const [id, g] of (erdState.mapping?.entityMap?.entries() || [])) {
        g.classList.add('erd-entity-node');
        g.addEventListener('click', (e) => {
          e.stopPropagation();
          selectTable(erdState.selectedId === id ? null : id);
        }, { signal: ac.signal });
      }
      stage.addEventListener('click', (e) => {
        if (!e.target.closest('.erd-entity-node')) selectTable(null);
      }, { signal: ac.signal });
    }

    filterInput.oninput = renderList;
    card._erdSelect = selectTable;
    card._erdPanTo = panToTable;
    selectTable(null);
  }

  /** 오류 발생 시 모델·선택·목록·상세를 모두 초기화한다 (SPEC §4.7) */
  function resetOnError(card) {
    card._erdAbort?.abort();
    card._erdAbort = null;
    card._erd = null;
    card._erdModel = null;
    card._erdSelect = null;
    card._erdPanTo = null;
    const side = card.querySelector('.erd-side');
    if (side) {
      const filter = side.querySelector('.erd-filter');
      const list = side.querySelector('.erd-tables');
      const detail = side.querySelector('.erd-detail');
      const summary = side.querySelector('.erd-summary');
      if (filter) filter.oninput = null;
      if (list) list.replaceChildren();
      if (detail) detail.replaceChildren();
      if (summary) summary.textContent = '오류';
    }
  }

  /* ---------- 3. SQL DDL 코드 블록 "ERD로 보기" 토글 (SPEC §4.7) ---------- */
  function hasCreateTable(sql) {
    return /\bcreate\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(?:unlogged\s+)?table\b/i.test(String(sql || ''));
  }

  async function convertAndMountSql(sqlCard, rawSql, dialect) {
    let host = sqlCard.querySelector('.sql-erd-host');
    if (!host) {
      host = document.createElement('div');
      host.className = 'sql-erd-host';
      sqlCard.appendChild(host);
    }
    let mCard = host.querySelector('.mermaid-card');
    if (!mCard) {
      mCard = Diagram.createStandaloneCard('');
      host.appendChild(mCard);
    }

    const seq = (sqlCard._erdReqSeq = (sqlCard._erdReqSeq || 0) + 1);
    try {
      const res = await invoke('ddl_to_erd', { sql: rawSql, dialect: dialect || null });
      if (seq !== sqlCard._erdReqSeq || !sqlCard.isConnected) return null;
      await Diagram.renderErdCard(mCard, res.mermaid, res);
      return res;
    } catch (err) {
      if (seq !== sqlCard._erdReqSeq || !sqlCard.isConnected) return null;
      mCard.dataset.src = rawSql;
      const srcCode = mCard.querySelector('.mermaid-source code');
      if (srcCode) srcCode.textContent = rawSql;
      Diagram.mountError(mCard, err && err.message ? err.message : String(err));
      return null;
    }
  }

  function enhanceSqlCodeCard(sqlCard, pre, rawSql, actions) {
    if (!hasCreateTable(rawSql)) return;

    const dialectSel = document.createElement('select');
    dialectSel.className = 'erd-dialect';
    dialectSel.setAttribute('aria-label', 'SQL 방언 선택');
    dialectSel.hidden = true;
    for (const [val, lbl] of [['auto', '방언: 자동'], ['postgresql', 'PostgreSQL'], ['mysql', 'MySQL'], ['sqlite', 'SQLite']]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      dialectSel.appendChild(opt);
    }

    let showingErd = false;
    const btnToggle = Diagram.makeBtn('ERD로 보기', 'SQL DDL을 ERD 다이어그램으로 변환해 보기', async () => {
      showingErd = !showingErd;
      btnToggle.setAttribute('aria-pressed', String(showingErd));
      btnToggle.textContent = showingErd ? '코드로 보기' : 'ERD로 보기';
      dialectSel.hidden = !showingErd;
      pre.hidden = showingErd;
      const expandFooter = sqlCard.querySelector('.code-more');
      if (expandFooter) expandFooter.hidden = showingErd || !sqlCard.classList.contains('is-folded');
      let host = sqlCard.querySelector('.sql-erd-host');
      if (showingErd) {
        if (host) host.hidden = false;
        await convertAndMountSql(sqlCard, rawSql, dialectSel.value);
      } else if (host) {
        host.hidden = true;
      }
    });
    btnToggle.classList.add('erd-sql-toggle');
    btnToggle.setAttribute('aria-pressed', 'false');

    dialectSel.onchange = () => {
      if (showingErd) convertAndMountSql(sqlCard, rawSql, dialectSel.value);
    };

    actions.prepend(dialectSel, btnToggle);
  }

  return {
    parseMermaidEr,
    normalizeModel,
    attach,
    resetOnError,
    hasCreateTable,
    enhanceSqlCodeCard,
    convertAndMountSql,
  };
})();
