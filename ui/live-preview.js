// 라이브 프리뷰 편집(§3.3): 선택이 닿은 요소의 Markdown 기호를 표시한다.
// 입력은 원문 편집기 버퍼에 반영한다. 위젯의 문서 글자는 textContent로 넣는다.
'use strict';
const LivePreview = (() => {
  const KEY = 'mdv.livePreview';
  const param = new URLSearchParams(location.search).get('live');
  if (param === '0' || param === '1') localStorage.setItem(KEY, param);

  let session = null;
  /** 기본으로 켠다(§3.3). 설정에서 끄면 localStorage에 '0'을 두고 고정폭 원문 편집과 블록 편집을 쓴다. */
  function enabled() { return session ?? localStorage.getItem(KEY) !== '0'; }
  /** 자체 시험처럼 이번 실행에서만 끄거나 켤 때 쓴다. 저장된 설정은 바꾸지 않는다. */
  function setSession(on) {
    session = on;
    document.getElementById('layout')?.classList.toggle('live', on);
    if (typeof Editing !== 'undefined') Editing.updateModeButtons();
  }
  function setEnabled(on) {
    localStorage.setItem(KEY, on ? '1' : '0');
    document.getElementById('layout')?.classList.toggle('live', enabled());
  }

  const tableEditors = new WeakMap();

  function editTableCell(view, line, row, col) {
    const doc = view.state.doc;
    view.requestMeasure({
      read(current) {
        if (current.state.doc !== doc) return null;
        for (const dom of current.contentDOM.querySelectorAll('.cm-lp-table')) {
          const editor = tableEditors.get(dom);
          if (editor && doc.lineAt(editor.model.from).number === line && editor.cells[row]?.[col]) return editor;
        }
        return null;
      },
      write(editor) { editor?.openInput(row, col); },
    });
  }

  const extensionCache = new WeakMap();
  function extension(api) {
    if (extensionCache.has(api)) return extensionCache.get(api);
    const {Decoration, EditorView, StateField, ViewPlugin, WidgetType, isolateHistory, syntaxTree} = api;

    class ListLabel extends WidgetType {
      constructor(text) { super(); this.text = text; }
      eq(other) { return other.text === this.text; }
      toDOM() {
        const span = document.createElement('span');
        span.className = 'cm-lp-listmark';
        span.textContent = this.text;
        return span;
      }
    }
    class Rule extends WidgetType {
      eq() { return true; }
      toDOM() {
        const span = document.createElement('span');
        span.className = 'cm-lp-hr';
        return span;
      }
    }
    // 체크 상자를 누르면 원문의 [ ]와 [x]만 바꾼다. pos를 eq에서 제외해 위쪽 타이핑 시 위젯을 재사용한다.
    class Check extends WidgetType {
      constructor(pos, checked) { super(); this.pos = pos; this.checked = checked; }
      eq(other) { return other.checked === this.checked; }
      toDOM(view) {
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.className = 'cm-lp-check';
        box.checked = this.checked;
        box.setAttribute('aria-label', '할 일 완료');
        box.addEventListener('mousedown', e => e.preventDefault());
        box.addEventListener('click', e => {
          e.preventDefault();
          const pos = view.posAtDOM(box);
          const at = pos >= 0 ? pos : this.pos;
          if (/^\[[ xX]\]$/.test(view.state.doc.sliceString(at, at + 3))) {
            view.dispatch({changes:{from:at + 1, to:at + 2, insert:this.checked ? ' ' : 'x'}, userEvent:'input.toggle'});
          }
        });
        return box;
      }
    }
    class Label extends WidgetType {
      constructor(text, className) { super(); this.text = text; this.className = className; }
      eq(other) { return other.text === this.text && other.className === this.className; }
      toDOM() {
        const span = document.createElement('span');
        span.className = this.className;
        span.textContent = this.text;
        return span;
      }
    }
    // 수식은 KaTeX가 직접 DOM을 만든다(trust 끔). 실패하면 원문을 그대로 보인다.
    class MathWidget extends WidgetType {
      constructor(source, display, pos) { super(); this.source = source; this.display = display; this.pos = pos; }
      eq(other) { return other.source === this.source && other.display === this.display; }
      toDOM(view) {
        const el = document.createElement(this.display ? 'div' : 'span');
        el.className = this.display ? 'cm-lp-math-block' : 'cm-lp-math';
        const render = () => {
          try {
            if (typeof katex === 'undefined') throw Error('KaTeX 없음');
            katex.render(this.source, el, {displayMode:this.display, throwOnError:false, trust:false});
          } catch { el.textContent = this.source; }
        };
        if (typeof katex !== 'undefined') {
          render();
        } else {
          el.textContent = this.source;
          if (typeof Vendor !== 'undefined') {
            Vendor.katex().then(() => {
              if (el.isConnected) {
                render();
                view.requestMeasure();
              }
            }).catch(() => {});
          }
        }
        el.addEventListener('mousedown', e => {
          e.preventDefault();
          const pos = view.posAtDOM(el);
          view.dispatch({selection:{anchor:pos >= 0 ? pos : this.pos}});
          view.focus();
        });
        return el;
      }
    }
    class Table extends WidgetType {
      constructor(model) { super(); this.model = model; }
      eq(other) { return other.model.from === this.model.from && other.model.source === this.model.source; }
      toDOM(view) {
        const editor = new TableEditor(view, this.model);
        tableEditors.set(editor.dom, editor);
        return editor.dom;
      }
      updateDOM(dom) {
        const editor = tableEditors.get(dom);
        if (editor.model.from !== this.model.from && editor.model.source !== this.model.source) return false;
        editor.render(this.model);
        return true;
      }
    }

    class TableEditor {
      constructor(view, model) {
        this.view = view;
        this.row = this.col = 0;
        this.dom = document.createElement('div');
        this.dom.className = 'cm-lp-table';
        const frame = document.createElement('div');
        frame.className = 'cm-lp-table-frame';
        const scroller = document.createElement('div');
        scroller.className = 'table-scroll';
        this.table = document.createElement('table');
        scroller.append(this.table);
        const tools = document.createElement('div');
        tools.className = 'cm-lp-table-tools';
        tools.setAttribute('role', 'group');
        tools.setAttribute('aria-label', '표 편집 도구');
        const button = (label, action) => {
          const el = document.createElement('button');
          el.type = 'button';
          el.className = 'blk-btn';
          el.textContent = label;
          el.addEventListener('mousedown', e => e.preventDefault());
          el.onclick = () => this.changeStructure(action);
          tools.append(el);
          return el;
        };
        button('행 추가', 'addRow');
        this.deleteRow = button('행 삭제', 'deleteRow');
        button('열 추가', 'addColumn');
        this.deleteColumn = button('열 삭제', 'deleteColumn');
        frame.append(tools, scroller);
        this.dom.append(frame);
        this.dom.addEventListener('keydown', e => this.keydown(e));
        this.render(model);
      }

      render(model) {
        const old = this.model;
        const rebuild = !old || old.rows.length !== model.rows.length || old.cols !== model.cols;
        this.model = model;
        if (rebuild) {
          this.closeInput();
          this.table.replaceChildren();
          const head = this.table.createTHead(), body = this.table.createTBody();
          this.cells = model.rows.map((_, r) => {
            const tr = (r === 0 ? head : body).insertRow();
            return Array.from({length:model.cols}, (_, c) => {
              const cell = document.createElement(r === 0 ? 'th' : 'td');
              if (r === 0) cell.scope = 'col';
              const label = document.createElement('span');
              label.className = 'cm-lp-cell-label';
              cell.append(label);
              cell.addEventListener('click', () => this.openInput(r, c));
              cell.addEventListener('focus', () => this.select(r, c));
              tr.append(cell);
              return {cell, label};
            });
          });
        }
        this.cells.forEach((row, r) => row.forEach(({cell, label}, c) => {
          const source = model.rows[r].cells[c]?.source ?? '';
          if (rebuild || source !== (old.rows[r].cells[c]?.source ?? '')) {
            label.replaceChildren();
            inlineInto(label, cellText(source).text);
            if (!this.writing && this.input && r === this.row && c === this.col) {
              this.input.value = cellText(source).text;
            }
          }
          const align = model.divider.cells[c].source;
          if (rebuild || align !== old.divider.cells[c].source) {
            cell.dataset.align = align.endsWith(':') ? (align.startsWith(':') ? 'center' : 'right') : 'left';
          }
        }));
        this.select(Math.min(this.row, model.rows.length - 1), Math.min(this.col, model.cols - 1));
      }

      select(row, col) {
        this.cells[this.row]?.[this.col]?.cell.removeAttribute('tabindex');
        this.row = row;
        this.col = col;
        this.cells[row][col].cell.tabIndex = 0;
        this.deleteRow.disabled = row === 0;
        this.deleteColumn.disabled = this.model.cols === 1;
      }

      openInput(row, col) {
        if (this.input && row === this.row && col === this.col) return;
        this.closeInput();
        this.select(row, col);
        const {cell, label} = this.cells[row][col];
        const input = document.createElement('input');
        this.input = input;
        input.className = 'cm-lp-cell-input';
        input.type = 'text';
        input.spellcheck = false;
        input.setAttribute('aria-label', row === 0 ? `머리글, ${col + 1}열` : `${row}행 ${col + 1}열`);
        input.value = cellText(this.model.rows[row].cells[col]?.source ?? '').text;
        input.addEventListener('input', e => { if (!e.isComposing && !this.composing) this.writeCell(); });
        input.addEventListener('compositionstart', () => this.composing = true);
        input.addEventListener('compositionend', () => {
          this.composing = false;
          if (this.input === input) this.writeCell();
        });
        input.addEventListener('blur', () => { if (this.input === input) this.closeInput(); });
        label.classList.add('cm-lp-cell-hidden');
        cell.append(input);
        input.focus({preventScroll:true});
        input.select();
      }

      closeInput() {
        if (!this.input) return;
        const input = this.input;
        this.input = null;
        this.composing = false;
        input.parentElement?.querySelector('.cm-lp-cell-label').classList.remove('cm-lp-cell-hidden');
        input.remove();
      }

      apply(changes, structure = false) {
        const {from, to, source} = this.model;
        if (!this.dom.isConnected || this.view.state.doc.sliceString(from, to) !== source || !changes.length) return false;
        this.view.dispatch({changes, userEvent:structure ? 'input.structure.table' : 'input.type',
          annotations:structure ? isolateHistory.of('full') : undefined});
        return true;
      }

      writeCell() {
        const change = tableCellChange(this.model.rows[this.row], this.col, this.input.value.trim(), this.view.state.doc);
        if (!change) return;
        // 파싱과 위젯 갱신은 트랜잭션 안에서 진행한다. 입력란의 커서와 조합 중 글자는 그대로 둔다.
        this.writing = true;
        try { this.apply([change]); }
        finally { this.writing = false; }
      }

      changeStructure(action) {
        if (this.composing) return;
        const {model, row, col} = this;
        const current = model.rows[row];
        const changes = [];
        let nextRow = row, nextCol = col;
        if (action === 'addRow') {
          const after = row === 0 ? model.divider : current;
          const prefix = model.divider.prefix;
          changes.push({from:after.line.to, insert:'\n' + prefix + '| ' + ' | '.repeat(model.cols - 1) + ' |'});
          nextRow++;
        } else if (action === 'deleteRow' && row > 0) {
          const {from, to, number} = current.line;
          changes.push(number < this.view.state.doc.lines ? {from, to:to + 1} : {from:from - 1, to});
          nextRow = Math.min(row, model.rows.length - 2);
        } else if (action === 'addColumn') {
          for (const line of [...model.rows, model.divider]) {
            changes.push(insertTableCell(line, col + 1, line === model.divider ? '---' : ''));
          }
          nextCol++;
        } else if (action === 'deleteColumn' && model.cols > 1) {
          for (const line of [...model.rows, model.divider]) changes.push(...deleteTableCell(line, col, model.cols === 2));
          nextCol = Math.min(col, model.cols - 2);
        }
        if (!changes.length) return;
        this.closeInput();
        if (this.apply(changes, true) && this.dom.isConnected) {
          const cell = this.cells[nextRow]?.[nextCol]?.cell;
          if (cell) {
            cell.focus({preventScroll:true});
            cell.scrollIntoView({block:'nearest', inline:'nearest'});
          }
        }
      }

      leave(backward = false) {
        const {doc} = this.view.state;
        const first = doc.lineAt(this.model.from), last = doc.lineAt(this.model.to);
        const before = first.number > 1 ? first.from - 1 : this.model.from;
        const after = last.number < doc.lines ? last.to + 1 : this.model.to;
        this.closeInput();
        this.view.dispatch({selection:{anchor:backward || last.number === doc.lines && first.number > 1 ? before : after}, scrollIntoView:true});
        this.view.focus();
      }

      keydown(e) {
        if (e.isComposing || e.keyCode === 229 || this.composing || !e.target.closest('th,td')) return;
        if (this.input && (e.metaKey || e.ctrlKey) && !e.altKey && /^[zy]$/i.test(e.key)) {
          e.preventDefault();
          e.stopPropagation();
          // 원문 편집기의 기본 실행 취소·다시 실행 바인딩을 공유한다.
          this.view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', {
            key:e.key, code:e.code, ctrlKey:e.ctrlKey, metaKey:e.metaKey, shiftKey:e.shiftKey, bubbles:true, cancelable:true,
          }));
          return;
        }
        if (!['Tab', 'Enter', 'Escape'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        const {row, col, model} = this;
        if (e.key === 'Escape') { this.leave(); return; }
        if (e.key === 'Enter' && !this.input) { this.openInput(row, col); return; }
        const i = row * model.cols + col + (e.key === 'Enter' ? model.cols : e.shiftKey ? -1 : 1);
        if (i < 0 || i >= model.rows.length * model.cols) this.leave(i < 0);
        else {
          this.openInput(Math.floor(i / model.cols), i % model.cols);
          this.input?.scrollIntoView({block:'nearest', inline:'nearest'});
        }
      }
    }

    // 표 셀처럼 위젯 안에 들어가는 짧은 글은 `코드`와 **굵게**만 꾸민다. 글자는 모두 textContent로 넣는다.
    function inlineInto(parent, text) {
      for (const part of text.split(/(`[^`]+`|\*\*[^*]+\*\*)/)) {
        if (!part) continue;
        const code = /^`([^`]+)`$/.exec(part), strong = /^\*\*([^*]+)\*\*$/.exec(part);
        const el = document.createElement(code ? 'code' : strong ? 'strong' : 'span');
        el.textContent = (code || strong)?.[1] ?? part;
        parent.appendChild(el);
      }
    }

    // 읽기 화면(enhance.js)과 같은 이름표를 쓴다.
    const calloutLabels = {note:'참고', tip:'팁', important:'중요', warning:'주의', caution:'주의'};
    // 구문 강조: 읽기 화면과 같이 등록된 언어만 hljs로 나누고, 결과는 장식 범위로만 쓴다(HTML을 넣지 않는다).
    const MAX_HL_CACHE_ENTRIES = 200;
    const MAX_HL_CACHE_BYTES = 2 * 1024 * 1024;
    const highlightCache = new Map();
    let highlightCacheBytes = 0;
    let hljsLoading = false;
    function highlight(code, lang, offset, out, start = 0, end = Infinity) {
      if (code.length > 200_000) return;
      if (typeof hljs === 'undefined') {
        if (!hljsLoading && typeof Vendor !== 'undefined') {
          hljsLoading = true;
          Vendor.highlight().then(() => {
            if (typeof Editor !== 'undefined' && enabled()) Editor.refreshLive();
          }).catch(() => { hljsLoading = false; });
        }
        return;
      }
      if (!hljs.getLanguage(lang)) return;
      const key = lang + '\n' + code;
      let entry = highlightCache.get(key);
      if (entry) {
        // LRU 갱신
        highlightCache.delete(key);
        highlightCache.set(key, entry);
      } else {
        let tokens = [];
        try {
          const html = hljs.highlight(code, {language:lang, ignoreIllegals:true}).value;
          // 화면에 붙이지 않는 별도 문서에서 읽어 글자 위치와 class만 뽑는다.
          const parsed = new DOMParser().parseFromString(`<pre>${html}</pre>`, 'text/html').body.firstChild;
          let at = 0;
          const walk = (node, cls) => {
            for (const child of node.childNodes) {
              if (child.nodeType === Node.TEXT_NODE) {
                if (cls && child.data.length) tokens.push([at, at + child.data.length, cls]);
                at += child.data.length;
              } else if (child.nodeType === Node.ELEMENT_NODE) {
                const own = [...child.classList].filter(c => /^hljs-[\w-]+$|^[\w-]+_$/.test(c)).join(' ');
                walk(child, own || cls);
              }
            }
          };
          walk(parsed, '');
          if (at !== code.length) tokens = [];
        } catch { tokens = []; }
        const bytes = key.length * 2 + tokens.length * 32;
        entry = { tokens, bytes };
        highlightCache.set(key, entry);
        highlightCacheBytes += bytes;
        while (highlightCache.size > MAX_HL_CACHE_ENTRIES || (highlightCache.size > 1 && highlightCacheBytes > MAX_HL_CACHE_BYTES)) {
          const oldestKey = highlightCache.keys().next().value;
          const oldest = highlightCache.get(oldestKey);
          highlightCache.delete(oldestKey);
          highlightCacheBytes -= oldest.bytes;
        }
      }
      for (const [a, b, cls] of entry.tokens) {
        if (offset + b >= start && offset + a <= end) out.push(mark(cls).range(offset + a, offset + b));
      }
    }

    // Mermaid 위젯: 읽기 화면과 같은 렌더러로 그리고, 실패하면 오류 문구를 보인다.
    class Mermaid extends WidgetType {
      constructor(source, pos) { super(); this.source = source; this.pos = pos; }
      eq(other) { return other.source === this.source; }
      toDOM(view) {
        const wrap = document.createElement('div');
        wrap.className = 'cm-lp-mermaid';
        const status = document.createElement('div');
        status.className = 'cm-lp-mermaid-status';
        status.textContent = this.source ? '다이어그램을 그리는 중…' : '빈 Mermaid 블록입니다';
        wrap.appendChild(status);
        if (this.source) {
          Diagram.renderSvgElement(this.source).then(svg => {
            wrap.replaceChildren(svg);
            view.requestMeasure();
          }).catch(err => {
            status.textContent = `다이어그램 오류: ${String(err?.str || err?.message || err).split('\n')[0]}`;
            wrap.classList.add('cm-lp-mermaid-error');
          });
        }
        wrap.addEventListener('mousedown', e => {
          e.preventDefault();
          const pos = view.posAtDOM(wrap);
          view.dispatch({selection:{anchor:pos >= 0 ? pos : this.pos}});
          view.focus();
        });
        return wrap;
      }
      get estimatedHeight() { return 240; }
    }

    // 이미지: 읽기 화면과 같은 rewriteImages로 주소를 정한다(로컬은 앱 프록시, 원격은 허용 전 차단).
    class Picture extends WidgetType {
      constructor(src, alt, pos) {
        super();
        this.src = src;
        this.alt = alt;
        this.pos = pos;
        this.docId = state.doc?.docId;
        this.remoteBase = state.remoteBase;
      }
      eq(other) {
        return other.src === this.src && other.alt === this.alt && other.docId === this.docId &&
          other.remoteBase === this.remoteBase;
      }
      toDOM(view) {
        const wrap = document.createElement('span');
        wrap.className = 'cm-lp-picture';
        const img = document.createElement('img');
        img.setAttribute('src', this.src);
        img.alt = this.alt;
        wrap.appendChild(img);
        if (state.doc) rewriteImages(wrap, state.doc);
        else img.removeAttribute('src');
        if (wrap.querySelector('img') && !wrap.querySelector('img').getAttribute('src')) {
          const note = document.createElement('span');
          note.className = 'img-missing';
          note.textContent = img.alt || `이미지를 표시할 수 없음: ${this.src}`;
          wrap.replaceChildren(note);
        }
        // 그림 높이가 정해지면 편집기가 줄 위치를 다시 잰다.
        wrap.querySelector('img')?.addEventListener('load', () => view.requestMeasure(), {once:true});
        wrap.addEventListener('mousedown', e => {
          e.preventDefault();
          const pos = view.posAtDOM(wrap);
          view.dispatch({selection:{anchor:pos >= 0 ? pos : this.pos}});
          view.focus();
        });
        return wrap;
      }
    }

    const hide = Decoration.replace({});
    const line = cls => Decoration.line({class:cls});
    const mark = cls => Decoration.mark({class:cls});

    const fmCache = new WeakMap();
    /** 문서 맨 앞 frontmatter의 끝 위치 (없으면 0). 불변 CM6 Text 객체 기준으로 캐시한다. */
    function frontmatterEnd(doc) {
      if (fmCache.has(doc)) return fmCache.get(doc);
      let end = 0;
      if (doc.lines >= 2 && doc.line(1).text === '---') {
        for (let n = 2; n <= doc.lines; n++) {
          const text = doc.line(n).text;
          if (text === '---' || text === '...') { end = doc.line(n).to; break; }
        }
      }
      fmCache.set(doc, end);
      return end;
    }

    function tableModel(doc, node) {
      const rows = [];
      let divider;
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (!['TableHeader', 'TableRow', 'TableDelimiter'].includes(child.name)) continue;
        const line = doc.lineAt(child.from);
        const row = {...StructuredEdit.tableLine(doc.sliceString(child.from, line.to), child.from),
          line, prefix:doc.sliceString(line.from, child.from)};
        if (child.name === 'TableDelimiter') divider = row;
        else rows.push(row);
      }
      const cols = rows[0]?.cells.length;
      return cols && divider?.cells.length === cols
        ? {from:node.from, to:node.to, source:doc.sliceString(node.from, node.to), rows, divider, cols} : null;
    }

    // 셀에서 보이는 글자와 원문 위치를 함께 유지해 기존 이스케이프를 보존한다.
    function cellText(source) {
      let text = '';
      const offsets = [0];
      if (source !== '&#32;') {
        for (const match of source.matchAll(/\\([\\|])|[\s\S]/g)) {
          text += match[1] ?? match[0];
          offsets.push(match.index + match[0].length);
        }
      }
      return {text, offsets};
    }

    const escapePipes = text => text.replace(/(\\*)\|/g, (_, slashes) => slashes + slashes + '\\|');
    const trailingSlashes = text => /\\*$/.exec(text)[0];

    function tableCellChange(row, col, value, doc) {
      const cell = row.cells[col];
      if (!cell) return value ? insertTableCell(row, col, escapePipes(value)) : null;
      const {source} = cell;
      const {text, offsets} = cellText(source);
      if (text === value) return null;
      // 생략한 바깥 파이프 옆의 빈 셀은 공백 엔티티로 열 경계를 유지한다.
      if (!value && ((!row.leading && col === 0) || (!row.trailing && col === row.cells.length - 1))) {
        return {from:cell.from, to:cell.to, insert:'&#32;'};
      }
      if (source === '&#32;') return {from:cell.from, to:cell.to, insert:escapePipes(value)};
      let start = 0, oldEnd = text.length, end = value.length;
      while (start < oldEnd && start < end && text[start] === value[start]) start++;
      while (oldEnd > start && end > start && text[oldEnd - 1] === value[end - 1]) { oldEnd--; end--; }
      const from = cell.from + offsets[start], to = cell.from + offsets[oldEnd];
      let insert = escapePipes(value.slice(start, end));
      const following = doc.sliceString(to, to + 1);
      const tail = trailingSlashes(insert);
      if ((following === '|' || following === '\\') && tail.length) insert += tail;
      const before = trailingSlashes(source.slice(0, offsets[start]));
      if (before.length % 2 && /^[\\|]/.test(insert || following)) insert = '\\' + insert;
      return {from, to, insert};
    }

    function insertTableCell(row, col, value) {
      const next = row.cells[col];
      if (next) return {from:next.start, insert:` ${value} |`};
      const skipped = '  |'.repeat(col - row.cells.length);
      if (row.trailing) return {from:row.end, insert:`|${skipped} ${value} `};
      return {from:row.end, insert:` |${skipped} ${value} |`};
    }

    function deleteTableCell(row, col, keepPipe) {
      const {cells, leading, trailing} = row;
      const cell = cells[col];
      if (!cell) return [];
      if (cells.length === 1) {
        // 셀이 생략된 본문 행도 한 줄로 남겨 둔다.
        return [{from:cell.from, to:cell.to, insert:leading && trailing ? '' : '&#32;'}];
      }
      const next = cells[col + 1];
      if (!next) {
        const from = keepPipe && !trailing ? cell.start : cells[col - 1].end;
        return [{from, to:cell.end}];
      }
      const changes = [{from:cell.start, to:next.start}];
      if (keepPipe && !trailing && cells.length === 2) changes.push({from:row.end, insert:' |'});
      return changes;
    }

    // 블록 위젯(표·블록 수식·Mermaid)을 품을 수 있는 노드. 블록 모드는 이 노드만 내려가 본다.
    const containers = new Set(['Document', 'Blockquote', 'BulletList', 'OrderedList', 'ListItem', 'Table', 'FencedCode', 'WritingMathBlock']);

    /**
     * 장식 계산. blocks가 참이면 문서 전체에서 블록 위젯만, 거짓이면 [from, to] 안의 줄·글자 장식만 만든다.
     * 블록 위젯은 StateField가, 나머지는 화면에 보이는 범위만 ViewPlugin이 맡아 큰 문서에서도 입력이 밀리지 않는다.
     */
    function build(state, {blocks, tables, tableModels, focused = true, from:start = 0, to:end = state.doc.length}) {
      const {doc, selection} = state;
      const ranges = [];
      const listLines = new Map();
      const add = blocks ? () => {} : r => ranges.push(r);
      const addBlock = blocks ? r => ranges.push(r) : () => {};
      // 편집기에 포커스가 없으면(문서를 막 연 직후 등) 커서 위치의 기호도 숨겨 읽기 화면처럼 보인다.
      const touches = (from, to, includeEnd = true) => focused && selection.ranges.some(r => r.empty
        ? r.from >= from && (r.from < to || (includeEnd && r.from === to))
        : r.from < to && r.to > from);
      const activeElement = (from, to) => touches(from, to, false);
      const activeLine = pos => {
        const l = doc.lineAt(pos);
        return touches(l.from, l.to) || (l.length === 0 && selection.ranges.some(r => r.from <= l.from && r.to >= l.to));
      };
      const activePrefix = (from, to) => touches(doc.lineAt(from).from, to);
      // 줄 장식은 계산 범위 안의 줄에만 단다.
      const lineClass = (from, to, cls) => {
        if (blocks) return;
        for (let n = doc.lineAt(Math.max(from, start)).number, last = doc.lineAt(Math.min(to, end)).number; n <= last; n++) {
          ranges.push(line(cls).range(doc.line(n).from));
        }
      };
      // 기호 뒤의 공백 한 칸까지 같이 숨긴다.
      const hideMark = (from, to, withSpace = false) => {
        if (withSpace && doc.sliceString(to, to + 1) === ' ') to++;
        if (to > from) add(hide.range(from, to));
      };
      // 뷰 플러그인의 대체 장식은 줄바꿈을 포함할 수 없다.
      const hideOnEachLine = (from, to) => {
        for (let n = doc.lineAt(from).number, last = doc.lineAt(to).number; n <= last; n++) {
          const l = doc.line(n);
          hideMark(Math.max(l.from, from), Math.min(l.to, to));
        }
      };
      const linkMarks = node => {
        const marks = node.getChildren('LinkMark');
        return [marks[0], marks.find(m => doc.sliceString(m.from, m.to) === ']')];
      };
      const hideLink = (node, open, close) => {
        if (open && close) {
          hideMark(open.from, open.to);
          hideOnEachLine(close.from, node.to);
        }
      };

      const fmEnd = frontmatterEnd(doc);
      if (fmEnd && start < fmEnd) lineClass(0, fmEnd, 'cm-lp-fm');
      if (!blocks) {
        for (let n = doc.lineAt(start).number, last = doc.lineAt(end).number; n <= last; n++) {
          const l = doc.line(n);
          if (l.from > fmEnd && !l.text.trim() && !activeLine(l.from)) add(line('cm-lp-blank').range(l.from));
        }
      }

      syntaxTree(state).iterate({from:start, to:end, enter(node) {
        const {name, from, to} = node;
        if (fmEnd && from < fmEnd) return name === 'Document';
        if (blocks && !containers.has(name)) return false;
        const heading = /^ATXHeading(\d)$/.exec(name) || /^SetextHeading(\d)$/.exec(name);
        if (heading) {
          const first = doc.lineAt(from);
          const labelEnd = name.startsWith('Setext') ? node.node.getChild('HeaderMark')?.from ?? to : to;
          const last = doc.lineAt(Math.max(from, labelEnd - 1));
          lineClass(from, last.to, `cm-lp-h cm-lp-h${heading[1]}`);
          add(line(`cm-lp-h-first${first.number === 1 ? ' cm-lp-first' : ''}`).range(first.from));
          add(line('cm-lp-h-last').range(last.from));
          return true;
        }
        switch (name) {
          case 'HeaderMark':
            if (!activeLine(from)) {
              hideMark(from, to, true);
              if (node.node.parent?.name.startsWith('Setext')) add(line('cm-lp-setext').range(doc.lineAt(from).from));
            }
            return false;
          case 'Blockquote': {
            const first = doc.lineAt(from);
            const last = doc.lineAt(to);
            const callout = /^(\s*>\s*)\[!(\w+)\][+-]?/.exec(first.text);
            const kind = callout?.[2].toLowerCase();
            const known = kind && Object.hasOwn(calloutLabels, kind);
            lineClass(from, to, known ? `cm-lp-quote cm-lp-alert cm-lp-alert-${kind}` : 'cm-lp-quote');
            add(line('cm-lp-quote-first').range(first.from));
            add(line('cm-lp-quote-last').range(last.from));
            if (known && !activePrefix(first.from, first.from + callout[0].length)) {
              const start = first.from + callout[1].length;
              add(Decoration.replace({widget:new Label(calloutLabels[kind], 'cm-lp-callout')})
                .range(start, first.from + callout[0].length));
            }
            return true;
          }
          case 'QuoteMark':
            if (!activePrefix(from, to)) hideMark(from, to, true);
            return false;
          case 'BulletList':
          case 'OrderedList':
            if (node.node.parent?.name !== 'ListItem') {
              add(line('cm-lp-list-first').range(doc.lineAt(from).from));
              add(line('cm-lp-list-last').range(doc.lineAt(to).from));
            }
            return true;
          case 'ListItem': {
            if (blocks) return true;
            let depth = 1;
            for (let p = node.node.parent; p; p = p.parent) if (p.name === 'ListItem') depth++;
            const first = doc.lineAt(from).number;
            const task = !!node.node.getChild('Task');
            for (let n = Math.max(first, doc.lineAt(start).number), last = doc.lineAt(Math.min(to, end)).number; n <= last; n++) {
              listLines.set(n, {depth, first:n === first, task});
            }
            return true;
          }
          case 'ListMark': {
            const taskMarker = node.node.parent?.getChild('Task')?.getChild('TaskMarker');
            if (!activePrefix(from, taskMarker?.to ?? to)) {
              const l = doc.lineAt(from);
              const indent = /^[ \t]*/.exec(l.text)[0].length;
              if (indent && l.from + indent <= from) hideMark(l.from, l.from + indent);
              const after = to + /^[ \t]*/.exec(doc.sliceString(to, l.to))[0].length;
              if (taskMarker) hideMark(from, after);
              else {
                const text = node.node.parent?.parent?.name === 'BulletList' ? '•' : doc.sliceString(from, to);
                add(Decoration.replace({widget:new ListLabel(text)}).range(from, after));
              }
            }
            return false;
          }
          case 'Paragraph':
            if (!blocks) {
              for (let n = Math.max(doc.lineAt(from).number + 1, doc.lineAt(start).number), last = doc.lineAt(Math.min(to, end)).number; n <= last; n++) {
                if (!listLines.has(n)) continue;
                const l = doc.line(n);
                const indent = /^[ \t]*/.exec(l.text)[0].length;
                if (indent && !activePrefix(l.from, l.from + indent)) hideMark(l.from, l.from + indent);
              }
            }
            return true;
          case 'TaskMarker':
            const checked = /x/i.test(doc.sliceString(from, to));
            if (!activePrefix(from, to)) {
              add(Decoration.replace({widget:new Check(from, checked)}).range(from, to));
              if (checked && to < doc.lineAt(to).to) add(mark('cm-lp-done').range(to, doc.lineAt(to).to));
            }
            return false;
          case 'HorizontalRule':
            if (!activeLine(from)) add(Decoration.replace({widget:new Rule()}).range(from, to));
            return false;
          case 'StrongEmphasis': add(mark('cm-lp-strong').range(from, to)); return true;
          case 'Emphasis': add(mark('cm-lp-em').range(from, to)); return true;
          case 'Strikethrough': add(mark('cm-lp-strike').range(from, to)); return true;
          case 'EmphasisMark':
          case 'StrikethroughMark':
            if (node.node.parent && !activeElement(node.node.parent.from, node.node.parent.to)) hideMark(from, to);
            return false;
          case 'InlineCode':
            add(mark('cm-lp-code').range(from, to));
            if (!activeElement(from, to)) {
              for (let child = node.node.firstChild; child; child = child.nextSibling) {
                if (child.name === 'CodeMark') hideMark(child.from, child.to);
              }
            }
            return false;
          case 'Image': {
            // 그림을 편집하는 동안에도 원문 옆에 그림을 유지한다.
            const url = node.node.getChild('URL');
            const [open, altEnd] = linkMarks(node.node);
            const active = activeElement(from, to);
            if (url && altEnd && typeof rewriteImages === 'function') {
              const src = doc.sliceString(url.from, url.to).replace(/^<|>$/g, '');
              const alt = doc.sliceString(from + 2, altEnd.from);
              const widget = new Picture(src, alt, from);
              if (active) add(Decoration.widget({widget, side:1}).range(to));
              else {
                const first = doc.lineAt(from);
                add(Decoration.replace({widget}).range(from, Math.min(to, first.to)));
                if (first.to < to) hideOnEachLine(first.to + 1, to);
                return false;
              }
            }
            add(mark('cm-lp-image').range(from, to));
            if (!active) hideLink(node, open, altEnd);
            return true;
          }
          case 'Link': {
            if (doc.sliceString(from, from + 2) === '[!' && doc.lineAt(from).text.trimStart().startsWith('>')) return false;
            add(mark('cm-lp-link').range(from, to));
            if (activeElement(from, to)) return true;
            // 대괄호 안 글자만 남기고 기호와 주소는 숨긴다.
            hideLink(node, ...linkMarks(node.node));
            return true;
          }
          case 'URL':
          case 'LinkMark':
            return false;
          case 'FencedCode': {
            const first = doc.lineAt(from), last = doc.lineAt(to);
            const active = touches(from, to);
            const [opening, closing] = node.node.getChildren('CodeMark');
            const info = opening ? doc.sliceString(opening.to, first.to).trim() : '';
            const lang = info.split(/[\s{]/)[0].toLowerCase();
            const closed = !!closing;
            const bodyFrom = first.number < doc.lines ? doc.line(first.number + 1).from : first.to;
            const bodyTo = closed ? doc.line(last.number - 1).to : last.to;
            // Mermaid는 커서가 없으면 그림으로 보이고, 그림을 누르면 원문으로 펼친다.
            if (lang === 'mermaid' && closed && !active && typeof Diagram !== 'undefined') {
              const source = bodyTo > bodyFrom ? doc.sliceString(bodyFrom, bodyTo) : '';
              addBlock(Decoration.replace({widget:new Mermaid(source.trim(), bodyFrom), block:true}).range(from, to));
              return false;
            }
            if (!blocks && lang && bodyTo > bodyFrom) highlight(doc.sliceString(bodyFrom, bodyTo), lang, bodyFrom, ranges, start, end);
            if (blocks) return false;
            for (let n = doc.lineAt(Math.max(from, start)).number, stop = doc.lineAt(Math.min(to, end)).number; n <= stop; n++) {
              const l = doc.line(n);
              const fence = n === first.number || (n === last.number && closed);
              const edge = (n === first.number ? ' cm-lp-codefirst' : '') + (n === last.number ? ' cm-lp-codelast' : '');
              add(line(`cm-lp-codeblock${edge}${fence && !active ? ' cm-lp-fence' : ''}`).range(l.from));
              if (fence && !active && l.to > l.from) {
                const marker = n === first.number ? opening : closing;
                if (marker) add(Decoration.replace({widget:new Label(n === first.number ? info : '', 'cm-lp-lang')})
                  .range(marker.from, l.to));
              }
            }
            return false;
          }
          case 'WritingMathBlock':
            if (!touches(from, to)) {
              const source = doc.sliceString(from, to).replace(/^\$\$[ \t]*\n?/, '').replace(/\n?\$\$[ \t]*$/, '');
              addBlock(Decoration.replace({widget:new MathWidget(source, true, from), block:true}).range(from, to));
            } else lineClass(from, to, 'cm-lp-codeblock');
            return false;
          case 'WritingMath':
            if (!activeElement(from, to)) {
              const source = doc.sliceString(from, to).replace(/^\$+|\$+$/g, '');
              add(Decoration.replace({widget:new MathWidget(source, false, from)}).range(from, to));
            }
            return false;
          case 'Table':
            if (blocks) {
              if (!tableModels.has(from)) tableModels.set(from, tableModel(doc, node.node));
              const model = tableModels.get(from);
              if (model) {
                const range = Decoration.replace({widget:new Table(model), block:true}).range(from, to);
                addBlock(range);
                tables.push(range);
              }
            }
            return false;
          default:
            return true;
        }
      }});
      for (const [n, {depth, first, task}] of listLines) {
        add(line(`cm-lp-list cm-lp-list${Math.min(8, depth)}${first ? ' cm-lp-list-start' : ''}${task ? ' cm-lp-task' : ''}`)
          .range(doc.line(n).from));
      }
      return Decoration.set(ranges, true);
    }

    // 블록 위젯은 StateField에 둔다. 표 안에서의 이동은 셀 입력란이 맡는다.
    function buildBlocks(state, tableModels = new Map()) {
      const tables = [];
      const decorations = build(state, {blocks:true, tables, tableModels});
      return {decorations, tables:Decoration.set(tables, true), tableModels};
    }

    const blockField = StateField.define({
      create: buildBlocks,
      update(value, tr) {
        if (tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return buildBlocks(tr.state);
        if (tr.selection) return buildBlocks(tr.state, value.tableModels);
        return value;
      },
      provide: f => [
        EditorView.decorations.from(f, value => value.decorations),
        EditorView.atomicRanges.of(view => view.state.field(f).tables),
      ],
    });
    // 줄·글자 장식은 화면에 그리는 범위(viewport)만 계산한다.
    const inlinePlugin = ViewPlugin.fromClass(class {
      constructor(view) { this.decorations = this.compute(view); }
      compute(view) { return build(view.state, {blocks:false, focused:view.hasFocus, from:view.viewport.from, to:view.viewport.to}); }
      update(u) {
        if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) {
          this.decorations = this.compute(u.view);
        }
      }
    }, {decorations:v => v.decorations});
    const ext = [blockField, inlinePlugin, EditorView.contentAttributes.of({class:'cm-live'})];
    extensionCache.set(api, ext);
    return ext;
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('layout')?.classList.toggle('live', enabled());
    // 설정 > 화면의 스위치. 편집 중이면 바로 편집기 장식을 바꾼다.
    const toggle = document.getElementById('settingLive');
    if (!toggle) return;
    toggle.checked = enabled();
    toggle.addEventListener('change', () => {
      setEnabled(toggle.checked);
      if (typeof Editor !== 'undefined') Editor.refreshLive();
      if (typeof Editing !== 'undefined') Editing.updateModeButtons();
    });
  });
  return {enabled, setEnabled, setSession, extension, editTableCell};
})();
