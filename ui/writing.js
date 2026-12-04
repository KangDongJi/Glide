// Markdown 원문을 유지하는 본문 블록 표시와 서식 명령 (SPEC §3.3).
'use strict';
const Writing = (() => {
  const inline = {bold:'**', italic:'*', code:'`'};
  const linePrefix = {heading:'## ', list:'- ', quote:'> '};

  function inlineEdit(doc, range, marker) {
    const selected = doc.sliceString(range.from, range.to);
    const leading = selected.match(/^\s*/)[0].length;
    const from = range.from + leading;
    const to = Math.max(from, range.to - selected.match(/\s*$/)[0].length);
    const text = doc.sliceString(from, to);
    if (text.includes('\n')) return null;
    // 코드 안에 백틱이 있으면 더 긴 구분자를 사용한다.
    if (marker === '`') {
      const delimited = /^(`+)([^`][\s\S]*?[^`]|[^`])\1$/.exec(text);
      if (delimited) {
        const content = delimited[2];
        const insert = /^ .* $/.test(content) && /\S/.test(content) ? content.slice(1, -1) : content;
        return {from, to, insert, anchor:from, head:from + insert.length};
      }
      const longest = (text.match(/`+/g) || []).reduce((max, run) => Math.max(max, run.length), 0);
      marker = '`'.repeat(longest + 1);
    }
    const size = marker.length;
    if (text.length > 2 * size && text.startsWith(marker) && text.endsWith(marker)) {
      const insert = text.slice(size, -size);
      return {from, to, insert, anchor:from, head:from + insert.length};
    }
    if (text && from >= size && doc.sliceString(from - size, from) === marker && doc.sliceString(to, to + size) === marker) {
      return {from:from - size, to:to + size, insert:text, anchor:from - size, head:to - size};
    }
    const padding = marker.startsWith('`') && (text.startsWith('`') || text.endsWith('`')) ? ' ' : '';
    const start = from + size + padding.length;
    return {from, to, insert:marker + padding + text + padding + marker, anchor:start, head:start + text.length};
  }

  function lineEdit(doc, {from, to}, kind) {
    const first = doc.lineAt(from);
    const last = doc.lineAt(to > from ? to - 1 : to);
    if (kind === 'heading' && first.number !== last.number) return null;
    const lines = doc.sliceString(first.from, last.to).split('\n');
    const pattern = {heading:/^( {0,3})#{1,6}[ \t]+/, list:/^(\s*)[-+*][ \t]+/, quote:/^(\s*)>[ \t]?/}[kind];
    const filled = lines.filter(line => line.trim());
    if (!filled.length && lines.length > 1) return null;
    const remove = filled.length > 0 && filled.every(line => pattern.test(line));
    const insert = lines.map(line => {
      if (lines.length > 1 && !line.trim()) return line;
      if (pattern.test(line)) return remove ? line.replace(pattern, '$1') : line;
      return line.replace(/^[ \t]*/, indent => indent + linePrefix[kind]);
    }).join('\n');
    if (from === to) {
      const anchor = Math.min(first.from + insert.length, Math.max(first.from, from + insert.length - first.text.length));
      return {from:first.from, to:last.to, insert, anchor, head:anchor};
    }
    return {from:first.from, to:last.to, insert, anchor:first.from, head:first.from + insert.length};
  }

  function edit(doc, range, kind, url) {
    if (inline[kind]) return inlineEdit(doc, range, inline[kind]);
    if (linePrefix[kind]) return lineEdit(doc, range, kind);
    if (kind !== 'link' || !url) return null;
    const label = doc.sliceString(range.from, range.to) || url;
    if (label.includes('\n')) return null;
    const escapedLabel = label.replace(/[\\[\]]/g, '\\$&');
    const destination = url.replace(/[\s\\<>]/g, encodeURIComponent);
    return {from:range.from, to:range.to, insert:`[${escapedLabel}](<${destination}>)`, anchor:range.from + 1, head:range.from + 1 + escapedLabel.length};
  }

  // 수식은 아래 표시 규칙의 대상에서 빠지는 원문 노드로 파싱한다.
  const math = {
    defineNodes:[{name:'WritingMathBlock', block:true}, 'WritingMath'],
    parseBlock:[{name:'WritingMathBlock', before:'ATXHeading', parse(cx, line) {
      if (!/^\$\$[ \t]*$/.test(line.text.slice(line.pos))) return false;
      const from = cx.lineStart + line.pos;
      while (cx.nextLine()) {
        if (/^\$\$[ \t]*$/.test(line.text.slice(line.pos))) { cx.nextLine(); break; }
      }
      cx.addElement(cx.elt('WritingMathBlock', from, cx.prevLineEnd()));
      return true;
    }}],
    parseInline:[{name:'WritingMath', before:'Emphasis', parse(cx, next, pos) {
      if (next !== 36) return -1;
      const source = cx.slice(pos, Math.min(cx.end, pos + 4096));
      const match = /^(\${1,2})(?![\s$])(?:\\.|[^\\$\n])+\1(?!\$)/.exec(source);
      return match ? cx.addElement(cx.elt('WritingMath', pos, pos + match[0].length)) : -1;
    }}],
  };

  function presentation(api, EditorState) {
    const {Decoration, EditorView, StateEffect, StateField, ViewPlugin, WidgetType, markdown, markdownLanguage, syntaxTree} = api;
    const hide = Decoration.replace({});
    const mark = className => Decoration.mark({class:className});
    const inlineStyles = {
      StrongEmphasis:['EmphasisMark', mark('writing-bold')],
      Emphasis:['EmphasisMark', mark('writing-italic')],
      InlineCode:['CodeMark', mark('writing-code')],
    };
    const headings = Array.from({length:6}, (_, level) => Decoration.line({class:`writing-h${level + 1}`}));
    const link = mark('writing-link');
    const quote = Decoration.line({class:'writing-quote'});
    const rawBlocks = new Set(['FencedCode', 'CodeBlock', 'Table', 'HTMLBlock', 'WritingMathBlock', 'Image']);
    const bullet = Decoration.replace({widget:new class extends WidgetType {
      toDOM() {
        const span = document.createElement('span');
        span.className = 'writing-bullet';
        span.setAttribute('aria-hidden', 'true');
        span.textContent = '•';
        return span;
      }
    }()});

    let previewIndex = 0;
    const openedCells = new WeakSet();
    function clonePreview(element) {
      const copy = element.cloneNode(true);
      const nodes = [copy, ...copy.querySelectorAll('*')];
      const ids = new Map();
      const prefix = `viewer-preview-${++previewIndex}-`;
      for (const node of nodes) {
        if (node.id) { ids.set(node.id, prefix + node.id); node.id = prefix + node.id; }
      }
      if (ids.size) for (const node of nodes) {
        const rewrite = value => value.replace(/#([\w-]+)/g, (match, id) => ids.has(id) ? `#${ids.get(id)}` : match);
        for (const attr of node.attributes) {
          if (attr.name === 'id' || !attr.value.includes('#')) continue;
          attr.value = rewrite(attr.value);
        }
        if (node.localName === 'style') node.textContent = rewrite(node.textContent);
      }
      copy.inert = true;
      return copy;
    }

    class RenderedBlock extends WidgetType {
      constructor(block) { super(); this.block = block; }
      eq(other) { return this.block.element === other.block.element && this.block.from === other.block.from; }
      toDOM(view) {
        const holder = document.createElement('div');
        holder.className = 'viewer-editor-preview';
        const clone = clonePreview(this.block.element);
        holder.append(clone);
        if (this.block.isTable && this.mountTable(clone, view)) return holder;
        holder.addEventListener('pointerdown', event => {
          if (event.button !== 0) return;
          event.preventDefault();
          view.dispatch({selection:{anchor:this.block.from}});
          view.focus();
        });
        return holder;
      }

      mountTable(clone, view) {
        const table = clone.matches('table') ? clone : clone.querySelector('table');
        if (!table) return false;
        clone.inert = false;
        clone.querySelector('.table-bar')?.remove();
        for (const link of table.querySelectorAll('a')) link.removeAttribute('href');
        const {openCell} = this.block;
        const activate = cell => {
          const block = view.state.field(renderedBlocks).blocks.find(item => item.element === this.block.element);
          if (!block) return;
          const {from, to} = block;
          const doc = view.state.doc;
          const item = StructuredEdit.tableCell(doc.sliceString(from, to), from, cell.parentElement.rowIndex, cell.cellIndex);
          if (!item) return;
          StructuredEdit.openField(cell, {value:item.source, label:cell.getAttribute('aria-label'), commit(next) {
            if (view.state.doc !== doc) { setStatus('표가 변경되었습니다. 셀을 다시 선택하세요'); return false; }
            view.dispatch({changes:{from:item.from, to:item.to, insert:StructuredEdit.tableValue(item, next)},
              annotations:api.isolateHistory.of('full'), userEvent:'input.structure.table'});
            if (cell.isConnected) cell.textContent = next;
            return true;
          }});
        };
        for (const row of table.rows) for (const cell of row.cells) {
          cell.tabIndex = 0;
          cell.setAttribute('aria-label', `${row.rowIndex + 1}행 ${cell.cellIndex + 1}열 편집`);
          cell.addEventListener('click', event => { if (!event.target.closest('input')) activate(cell); });
          cell.addEventListener('keydown', event => {
            if (!event.isComposing && event.target === cell && (event.key === 'Enter' || event.key === 'F2')) {
              event.preventDefault();
              activate(cell);
            }
          });
        }
        if (openCell && !openedCells.has(openCell)) {
          requestAnimationFrame(() => {
            const cell = table.rows[openCell.row]?.cells[openCell.col];
            if (!cell?.isConnected || openedCells.has(openCell)) return;
            openedCells.add(openCell);
            activate(cell);
          });
        }
        return true;
      }
    }

    const setRenderedBlocks = StateEffect.define();
    const renderedBlocks = StateField.define({
      create:() => ({blocks:[], yamlEnd:0, hideProperties:false, decorations:Decoration.none}),
      update(value, tr) {
        const next = tr.effects.find(effect => effect.is(setRenderedBlocks));
        if (!next && !tr.docChanged && !tr.selection) return value;
        const blocks = next ? next.value.previews : tr.docChanged ? value.blocks.flatMap(block => {
          const touched = tr.changes.touchesRange(block.from, block.to);
          const editingCell = touched && block.isTable && tr.isUserEvent('input.structure.table');
          if (touched && !editingCell) return [];
          return [{...block, from:tr.changes.mapPos(block.from, editingCell ? -1 : 1),
            to:tr.changes.mapPos(block.to, editingCell ? 1 : -1)}];
        }) : value.blocks;
        const hideProperties = next?.value.hideProperties ?? value.hideProperties;
        const yamlEnd = hideProperties && (next || tr.docChanged) ? frontmatterEnd(tr.newDoc) : hideProperties ? value.yamlEnd : 0;
        const hidden = blocks.filter(block => !tr.newSelection.ranges.some(range => block.isTable ?
          range.from < block.to && range.to > block.from : range.from <= block.to && range.to >= block.from));
        const ranges = hidden.map(block => Decoration.replace({block:true, widget:new RenderedBlock(block)}).range(block.from, block.to));
        if (yamlEnd) ranges.push(Decoration.replace({block:true}).range(0, yamlEnd));
        return {blocks, yamlEnd, hideProperties, decorations:Decoration.set(ranges, true)};
      },
      provide:field => EditorView.decorations.from(field, value => value.decorations),
    });

    function frontmatterEnd(doc) {
      if (!/^---[ \t]*$/.test(doc.line(1).text)) return 0;
      return StructuredEdit.frontmatterRange(doc.sliceString(0, Math.min(doc.length, 65544)))?.end ?? 0;
    }

    function build(view, yamlEnd) {
      const {state, viewport} = view;
      const {doc, selection} = state;
      const items = [];
      const active = (from, to) => selection.ranges.some(range => range.from <= to && range.to >= from);
      const add = (decoration, from, to = from) => { if (to >= from) items.push(decoration.range(from, to)); };
      const slice = node => doc.sliceString(node.from, node.to);
      const from = Math.max(yamlEnd, viewport.from);
      if (from >= viewport.to) return Decoration.none;
      syntaxTree(state).iterate({from, to:viewport.to, enter(ref) {
        const {name, node} = ref;
        if (rawBlocks.has(name)) return false;
        if (node.from < yamlEnd) return;
        const heading = /^ATXHeading([1-6])$/.exec(name);
        if (heading) {
          const line = doc.lineAt(node.from);
          add(headings[Number(heading[1]) - 1], line.from);
          if (!active(line.from, line.to)) {
            for (const part of node.getChildren('HeaderMark')) {
              const rest = doc.sliceString(part.to, line.to);
              add(hide, part.from, part.to + /^[ \t]*/.exec(rest)[0].length);
            }
          }
          return;
        }
        const style = inlineStyles[name];
        if (style) {
          const parts = node.getChildren(style[0]);
          if (parts.length !== 2 || parts[0].to >= parts[1].from) return;
          add(style[1], parts[0].to, parts[1].from);
          if (!active(node.from, node.to)) for (const part of parts) add(hide, part.from, part.to);
          return;
        }
        if (name === 'Link') {
          const parts = node.getChildren('LinkMark');
          if (parts.length !== 4 || parts[0].to >= parts[1].from || slice(parts[2]) !== '(' ||
              doc.lineAt(parts[1].from).number !== doc.lineAt(node.to).number) return;
          add(link, parts[0].to, parts[1].from);
          if (!active(node.from, node.to)) {
            add(hide, parts[0].from, parts[0].to);
            add(hide, parts[1].from, node.to);
          }
          return;
        }
        if (name !== 'ListMark' && name !== 'QuoteMark') return;
        const line = doc.lineAt(node.from);
        if (name === 'QuoteMark') {
          if (line.text.slice(0, node.from - line.from).trim() === '') add(quote, line.from);
          if (!active(line.from, line.to)) add(hide, node.from, node.to);
        } else if (slice(node).length === 1 && !active(line.from, line.to) &&
                   !/^[ \t]+\[[ xX]\]/.test(doc.sliceString(node.to, line.to))) {
          add(bullet, node.from, node.to);
        }
      }});
      return Decoration.set(items, true);
    }

    const plugin = ViewPlugin.fromClass(class {
      constructor(view) {
        this.yamlEnd = frontmatterEnd(view.state.doc);
        this.decorations = build(view, this.yamlEnd);
      }
      update(update) {
        if (update.docChanged) this.yamlEnd = frontmatterEnd(update.state.doc);
        if (update.view.compositionStarted) {
          this.resume = true;
          this.decorations = this.decorations.map(update.changes);
          return;
        }
        if (this.resume || update.docChanged || update.viewportChanged || update.selectionSet ||
            syntaxTree(update.startState) !== syntaxTree(update.state)) {
          this.resume = false;
          this.decorations = build(update.view, this.yamlEnd);
        }
      }
      destroy() { cancelAnimationFrame(this.frame); }
    }, {decorations:pluginValue => pluginValue.decorations, eventHandlers:{compositionend(_event, view) {
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => view.dispatch({}));
    }}});
    const bodyStart = state => state.field(renderedBlocks, false)?.yamlEnd ?? 0;
    const protectProperties = EditorState.changeFilter.of(tr => {
      const start = bodyStart(tr.startState);
      if (!start || tr.isUserEvent('input.structure.property') || tr.isUserEvent('undo') || tr.isUserEvent('redo')) return true;
      return [0, start];
    });
    const extensions = [markdown({base:markdownLanguage, extensions:math, addKeymap:false, completeHTMLTags:false, pasteURLAsLink:false}),
      plugin, renderedBlocks, protectProperties];
    return {extensions, setRenderedBlocks, bodyStart};
  }

  return {edit, presentation};
})();
