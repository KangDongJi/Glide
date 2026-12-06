// Markdown 서식 명령과 블록 편집기의 수식 구문 (SPEC §3.3).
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

  // 수식은 강조 등으로 오인하지 않도록 별도 원문 노드로 파싱한다.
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

  return {edit, math};
})();
