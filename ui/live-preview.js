// 라이브 프리뷰 편집(§3.3): 원문 편집기 하나에서 커서가 없는 줄은 Markdown 기호를 숨기고 읽기 화면처럼 꾸민다.
// 원문은 바꾸지 않고 화면 장식(Decoration)만 더한다. 문서 내용은 모두 textContent로 넣는다.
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
  }
  function setEnabled(on) {
    localStorage.setItem(KEY, on ? '1' : '0');
    document.getElementById('layout')?.classList.toggle('live', on);
  }

  function extension(api) {
    const {Decoration, EditorView, StateField, ViewPlugin, WidgetType, syntaxTree} = api;

    class Bullet extends WidgetType {
      eq() { return true; }
      toDOM() {
        const span = document.createElement('span');
        span.className = 'cm-lp-bullet';
        span.textContent = '•';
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
    // 체크 상자를 누르면 원문의 [ ]와 [x]만 바꾼다.
    class Check extends WidgetType {
      constructor(pos, checked) { super(); this.pos = pos; this.checked = checked; }
      eq(other) { return other.pos === this.pos && other.checked === this.checked; }
      toDOM(view) {
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.className = 'cm-lp-check';
        box.checked = this.checked;
        box.setAttribute('aria-label', '할 일 완료');
        box.addEventListener('mousedown', e => {
          e.preventDefault();
          view.dispatch({changes:{from:this.pos + 1, to:this.pos + 2, insert:this.checked ? ' ' : 'x'}, userEvent:'input.toggle'});
        });
        return box;
      }
      ignoreEvent() { return false; }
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
        try {
          if (typeof katex === 'undefined') throw Error('KaTeX 없음');
          katex.render(this.source, el, {displayMode:this.display, throwOnError:false, trust:false});
        } catch { el.textContent = this.source; }
        el.addEventListener('mousedown', e => {
          e.preventDefault();
          view.dispatch({selection:{anchor:this.pos}});
          view.focus();
        });
        return el;
      }
      ignoreEvent() { return false; }
    }
    // 표는 셀 글자를 textContent로 넣은 표로 보이고, 셀을 누르면 그 셀 원문 위치로 커서를 옮긴다.
    class Table extends WidgetType {
      constructor(rows, source) { super(); this.rows = rows; this.source = source; }
      eq(other) { return other.source === this.source; }
      toDOM(view) {
        const wrap = document.createElement('div');
        wrap.className = 'cm-lp-table';
        const table = document.createElement('table');
        this.rows.forEach((row, index) => {
          const tr = document.createElement('tr');
          for (const cell of row) {
            const td = document.createElement(index === 0 ? 'th' : 'td');
            inlineInto(td, cell.text);
            td.dataset.pos = String(cell.pos);
            tr.appendChild(td);
          }
          table.appendChild(tr);
        });
        wrap.appendChild(table);
        wrap.addEventListener('mousedown', e => {
          const cell = e.target.closest('[data-pos]');
          if (!cell) return;
          e.preventDefault();
          view.dispatch({selection:{anchor:Number(cell.dataset.pos)}});
          view.focus();
        });
        return wrap;
      }
      ignoreEvent() { return false; }
    }

    // 표 셀처럼 위젯 안에 들어가는 짧은 글은 `코드`와 **굵게**만 꾸민다. 글자는 모두 textContent로 넣는다.
    function inlineInto(parent, text) {
      for (const part of text.split(/(`[^`]+`|\*\*[^*]+\*\*)/)) {
        if (!part) continue;
        const code = /^`([^`]+)`$/.exec(part), strong = /^\*\*([^*]+)\*\*$/.exec(part);
        const el = code ? document.createElement('code') : strong ? document.createElement('strong') : null;
        if (el) { el.textContent = (code || strong)[1]; parent.appendChild(el); }
        else parent.appendChild(document.createTextNode(part));
      }
    }

    // 읽기 화면(enhance.js)과 같은 이름표를 쓴다.
    const calloutLabels = {note:'참고', tip:'팁', important:'중요', warning:'주의', caution:'주의'};
    // 구문 강조: 읽기 화면과 같이 등록된 언어만 hljs로 나누고, 결과는 장식 범위로만 쓴다(HTML을 넣지 않는다).
    const highlightCache = new Map();
    function highlight(code, lang, offset, out, start = 0, end = Infinity) {
      if (typeof hljs === 'undefined' || !hljs.getLanguage(lang) || code.length > 200_000) return;
      const key = lang + '\n' + code;
      let tokens = highlightCache.get(key);
      if (!tokens) {
        tokens = [];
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
        if (highlightCache.size > 200) highlightCache.clear();
        highlightCache.set(key, tokens);
      }
      for (const [a, b, cls] of tokens) {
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
          view.dispatch({selection:{anchor:this.pos}});
          view.focus();
        });
        return wrap;
      }
      get estimatedHeight() { return 240; }
      ignoreEvent() { return false; }
    }

    // 이미지: 읽기 화면과 같은 rewriteImages로 주소를 정한다(로컬은 앱 프록시, 원격은 허용 전 차단).
    class Picture extends WidgetType {
      constructor(src, alt, pos) { super(); this.src = src; this.alt = alt; this.pos = pos; this.docId = state.doc?.docId; }
      eq(other) { return other.src === this.src && other.alt === this.alt && other.docId === this.docId; }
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
          view.dispatch({selection:{anchor:this.pos}});
          view.focus();
        });
        return wrap;
      }
      ignoreEvent() { return false; }
    }

    const hide = Decoration.replace({});
    const line = cls => Decoration.line({class:cls});
    const mark = cls => Decoration.mark({class:cls});

    /** 문서 맨 앞 frontmatter의 끝 위치 (없으면 0) */
    function frontmatterEnd(doc) {
      if (doc.lines < 2 || doc.line(1).text !== '---') return 0;
      for (let n = 2; n <= doc.lines; n++) {
        const text = doc.line(n).text;
        if (text === '---' || text === '...') return doc.line(n).to;
      }
      return 0;
    }

    function tableRows(state, node) {
      const rows = [];
      for (let row = node.firstChild; row; row = row.nextSibling) {
        if (row.name !== 'TableHeader' && row.name !== 'TableRow') continue;
        const cells = [];
        for (let cell = row.firstChild; cell; cell = cell.nextSibling) {
          if (cell.name === 'TableCell') {
            cells.push({text:state.doc.sliceString(cell.from, cell.to).replace(/\\\|/g, '|'), pos:cell.from});
          }
        }
        if (cells.length) rows.push(cells);
      }
      return rows;
    }

    // 블록 위젯(표·블록 수식·Mermaid)을 품을 수 있는 노드. 블록 모드는 이 노드만 내려가 본다.
    const containers = new Set(['Document', 'Blockquote', 'BulletList', 'OrderedList', 'ListItem', 'Table', 'FencedCode', 'WritingMathBlock']);

    /**
     * 장식 계산. blocks가 참이면 문서 전체에서 블록 위젯만, 거짓이면 [from, to] 안의 줄·글자 장식만 만든다.
     * 블록 위젯은 StateField가, 나머지는 화면에 보이는 범위만 ViewPlugin이 맡아 큰 문서에서도 입력이 밀리지 않는다.
     */
    function build(state, {blocks, from:start = 0, to:end = state.doc.length}) {
      const {doc, selection} = state;
      const ranges = [];
      const add = blocks ? () => {} : r => ranges.push(r);
      const addBlock = blocks ? r => ranges.push(r) : () => {};
      const touches = (from, to) => selection.ranges.some(r => r.from <= to && r.to >= from);
      const activeLine = pos => {
        const l = doc.lineAt(pos);
        return touches(l.from, l.to);
      };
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

      const fmEnd = frontmatterEnd(doc);
      if (fmEnd && start < fmEnd) lineClass(0, fmEnd, 'cm-lp-fm');

      syntaxTree(state).iterate({from:start, to:end, enter(node) {
        const {name, from, to} = node;
        if (fmEnd && from < fmEnd) return name === 'Document';
        if (blocks && !containers.has(name)) return false;
        const heading = /^ATXHeading(\d)$/.exec(name) || /^SetextHeading(\d)$/.exec(name);
        if (heading) {
          add(line(`cm-lp-h cm-lp-h${heading[1]}`).range(doc.lineAt(from).from));
          return true;
        }
        switch (name) {
          case 'HeaderMark':
            if (!activeLine(from)) hideMark(from, to, true);
            return false;
          case 'Blockquote': {
            const first = doc.lineAt(from);
            const callout = /^(\s*>\s*)\[!(\w+)\][+-]?/.exec(first.text);
            lineClass(from, to, callout ? `cm-lp-quote cm-lp-callout-${callout[2].toLowerCase()}` : 'cm-lp-quote');
            if (callout && !touches(first.from, first.to)) {
              const start = first.from + callout[1].length;
              add(Decoration.replace({widget:new Label(calloutLabels[callout[2].toLowerCase()] ?? callout[2], 'cm-lp-callout')})
                .range(start, first.from + callout[0].length));
            }
            return true;
          }
          case 'QuoteMark':
            if (!activeLine(from)) hideMark(from, to, true);
            return false;
          case 'ListMark':
            if (!activeLine(from) && node.node.parent?.getChild('Task')) {
              hideMark(from, to, true);
            } else if (!activeLine(from) && node.node.parent?.parent?.name === 'BulletList') {
              add(Decoration.replace({widget:new Bullet()}).range(from, to));
            } else add(mark('cm-lp-listmark').range(from, to));
            return false;
          case 'TaskMarker':
            if (!activeLine(from)) {
              const checked = /x/i.test(doc.sliceString(from, to));
              add(Decoration.replace({widget:new Check(from, checked)}).range(from, to));
              if (checked) add(mark('cm-lp-done').range(to, doc.lineAt(to).to));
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
            if (!activeLine(from)) hideMark(from, to);
            return false;
          case 'InlineCode':
            add(mark('cm-lp-code').range(from, to));
            if (!activeLine(from)) {
              for (let child = node.node.firstChild; child; child = child.nextSibling) {
                if (child.name === 'CodeMark') hideMark(child.from, child.to);
              }
            }
            return false;
          case 'Image': {
            // 커서가 없는 줄은 그림으로 바꾸고, 커서가 있으면 원문 아래에 그림을 계속 보여 줘 줄이 튀지 않게 한다.
            const url = node.node.getChild('URL');
            const altEnd = node.node.getChildren('LinkMark').find(m => doc.sliceString(m.from, m.to) === ']');
            if (url && altEnd && typeof rewriteImages === 'function') {
              const src = doc.sliceString(url.from, url.to).replace(/^<|>$/g, '');
              const alt = doc.sliceString(from + 2, altEnd.from);
              const widget = new Picture(src, alt, from);
              if (activeLine(from)) add(Decoration.widget({widget, side:1}).range(to));
              else {
                add(Decoration.replace({widget}).range(from, to));
                return false;
              }
            }
            add(mark('cm-lp-image').range(from, to));
            return true;
          }
          case 'Link': {
            if (doc.sliceString(from, from + 2) === '[!' && doc.lineAt(from).text.trimStart().startsWith('>')) return false;
            add(mark(name === 'Image' ? 'cm-lp-image' : 'cm-lp-link').range(from, to));
            if (activeLine(from)) return true;
            // 대괄호 안 글자만 남기고 기호와 주소는 숨긴다.
            let closed = false;
            for (let child = node.node.firstChild; child; child = child.nextSibling) {
              if (child.name === 'LinkMark') {
                const text = doc.sliceString(child.from, child.to);
                if (text === ']') closed = true;
                hideMark(child.from, child.to);
              } else if (closed && (child.name === 'URL' || child.name === 'LinkTitle')) hideMark(child.from, child.to);
            }
            return true;
          }
          case 'URL':
          case 'LinkMark':
            return false;
          case 'FencedCode': {
            const first = doc.lineAt(from), last = doc.lineAt(to);
            const active = touches(from, to);
            const lang = first.text.replace(/^\s*(`{3,}|~{3,})\s*/, '').split(/[\s{]/)[0].toLowerCase();
            const closed = last.number > first.number && /^\s*(`{3,}|~{3,})\s*$/.test(last.text);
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
              const fence = (n === first.number || (n === last.number && /^\s*(`{3,}|~{3,})\s*$/.test(l.text)));
              const edge = n === first.number ? ' cm-lp-codefirst' : n === last.number ? ' cm-lp-codelast' : '';
              add(line(`cm-lp-codeblock${edge}${fence && !active ? ' cm-lp-fence' : ''}`).range(l.from));
              if (fence && !active && l.to > l.from) {
                const info = n === first.number ? l.text.replace(/^\s*(`{3,}|~{3,})\s*/, '').trim() : '';
                add(Decoration.replace({widget:new Label(info, 'cm-lp-lang')}).range(l.from, l.to));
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
            if (!activeLine(from)) {
              const source = doc.sliceString(from, to).replace(/^\$+|\$+$/g, '');
              add(Decoration.replace({widget:new MathWidget(source, false, from)}).range(from, to));
            }
            return false;
          case 'Table':
            if (!touches(from, to)) {
              addBlock(Decoration.replace({widget:new Table(tableRows(state, node.node), doc.sliceString(from, to)), block:true}).range(from, to));
            } else lineClass(from, to, 'cm-lp-tablesrc');
            return false;
          default:
            return true;
        }
      }});
      return Decoration.set(ranges, true);
    }

    // 블록 위젯은 줄 높이를 바꾸므로 StateField로 문서 전체에 둔다(블록 수준 노드만 훑는다).
    const blockField = StateField.define({
      create: state => build(state, {blocks:true}),
      update(value, tr) {
        if (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return build(tr.state, {blocks:true});
        return value;
      },
      provide: f => EditorView.decorations.from(f),
    });
    // 줄·글자 장식은 화면에 그리는 범위(viewport)만 계산한다.
    const inlinePlugin = ViewPlugin.fromClass(class {
      constructor(view) { this.decorations = this.compute(view); }
      compute(view) { return build(view.state, {blocks:false, from:view.viewport.from, to:view.viewport.to}); }
      update(u) {
        if (u.docChanged || u.selectionSet || u.viewportChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) {
          this.decorations = this.compute(u.view);
        }
      }
    }, {decorations:v => v.decorations});
    return [blockField, inlinePlugin, EditorView.contentAttributes.of({class:'cm-live'})];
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
    });
  });
  return {enabled, setEnabled, setSession, extension};
})();
