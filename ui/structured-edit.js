// 화면에서 수정한 속성과 셀을 Markdown의 원문 범위로 연결한다(§4.2, §4.6).
'use strict';
const StructuredEdit = (() => {
  const yamlLimit = 64 * 1024;
  let active, pending;

  function frontmatterRange(text) {
    const prefix = text.slice(0, yamlLimit + 8);
    const start = /^---[ \t]*\n/.exec(prefix);
    if (!start) return null;
    const from = start[0].length;
    const stop = /^---[ \t]*(?:\n|$)/m.exec(prefix.slice(from));
    return stop ? {from, to:from + stop.index, end:from + stop.index + stop[0].length} : null;
  }

  function separators(text, delimiter) {
    const positions = [];
    let quote = '';
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (quote) {
        if ((quote === '"' && char === '\\') || (quote === "'" && char === "'" && text[i + 1] === "'")) i++;
        else if (char === quote) quote = '';
      } else if ((char === '"' || char === "'") && (i === 0 || /[\s,[{]/.test(text[i - 1]))) {
        quote = char;
      } else if (char === delimiter && (delimiter !== '#' || i === 0 || /[ \t]/.test(text[i - 1]))) {
        positions.push(i);
        if (delimiter === '#') break;
      }
    }
    return positions;
  }

  function token(text, offset) {
    const beforeComment = text.slice(0, separators(text, '#')[0] ?? text.length);
    const leading = /^[ \t]*/.exec(beforeComment)[0].length;
    const source = beforeComment.trim();
    return {from:offset + leading, to:offset + leading + source.length, source};
  }

  function scalar(text) {
    return !text || /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')$/.test(text) ||
      (!/^[|>!&*\[\]{},'"%@`]/.test(text) && !/:[ \t]/.test(text));
  }

  function flowItems(root) {
    const text = root.source.slice(1, -1);
    const boundaries = [-1, ...separators(text, ','), text.length];
    return boundaries.slice(1).map((end, i) => {
      const start = boundaries[i] + 1;
      return token(text.slice(start, end), root.from + 1 + start);
    }).filter(item => item.source);
  }

  function properties(text, entries) {
    const range = frontmatterRange(text);
    const result = new Map();
    if (!range || !entries) return result;
    const values = new Map(entries);
    const lines = [];
    for (const line of text.slice(range.from, range.to).split('\n')) {
      lines.push({text:line, offset:lines.length ? lines.at(-1).offset + lines.at(-1).text.length + 1 : range.from});
    }
    const seen = new Set();
    for (let i = 0; i < lines.length; i++) {
      const row = lines[i];
      const match = /^([\p{L}\p{N}_.-]+):(?=[ \t]|$)(.*)$/u.exec(row.text);
      if (!match || !values.has(match[1])) continue;
      const [, key, remainder] = match;
      if (seen.has(key)) { result.delete(key); continue; }
      seen.add(key);
      const offset = row.offset + key.length + 1;
      const base = token(remainder, offset);
      const next = [];
      for (let j = i + 1; j < lines.length; j++) {
        const line = lines[j];
        if (/^[ \t]*(?:#.*)?$/.test(line.text)) continue;
        if (!/^[ \t]/.test(line.text) && !/^-\s/.test(line.text)) break;
        next.push(line);
      }
      const current = values.get(key);
      if (Array.isArray(current)) {
        if (current.some(item => item !== null && typeof item === 'object')) continue;
        let items;
        if (/^\[.*\]$/.test(base.source) && !next.length) items = flowItems(base);
        else if (!base.source && next.length) items = next.map(line => {
          const marker = /^[ \t]*-[ \t]+/.exec(line.text);
          return marker ? token(line.text.slice(marker[0].length), line.offset + marker[0].length) : null;
        });
        if (items?.length === current.length && items.every(item => item && scalar(item.source))) {
          result.set(key, items.map((item, index) => ({...item, value:current[index]})));
        }
      } else if (!next.length && (current === null || typeof current !== 'object') && scalar(base.source)) {
        result.set(key, [{...base, value:current, prefix:base.from === offset ? ' ' : '',
          suffix:!base.source && text[base.to] === '#' ? ' ' : ''}]);
      }
    }
    return result;
  }

  function yamlValue(item, next) {
    const value = next.trim();
    let encoded;
    if (item.source.startsWith('"')) encoded = JSON.stringify(next);
    else if (item.source.startsWith("'")) encoded = `'${next.replaceAll("'", "''")}'`;
    else if (typeof item.value === 'boolean') {
      if (!/^(?:true|false)$/i.test(value)) return null;
      encoded = value;
    } else if (typeof item.value === 'number' || /^[+-]?\d+(?:\.\d+)(?:e[+-]?\d+)?$/i.test(item.source)) {
      const number = typeof item.value === 'number' ? /^[+-]?\d+$/ : /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
      if (!number.test(value)) return null;
      encoded = value;
    } else if (item.value === null && !value) encoded = 'null';
    else {
      const plain = /^[\p{L}_/][\p{L}\p{N}_./ -]*$/u.test(value) && !/^(?:null|true|false)$/i.test(value);
      encoded = plain && value === next ? value : JSON.stringify(next);
    }
    return (item.prefix ?? '') + encoded + (item.suffix ?? '');
  }

  // 선택적으로 쓰는 양끝 파이프와 셀 안의 이스케이프를 구분하고, 원문 여백의 범위도 보관한다.
  function tableLine(line, base) {
    const pipes = [];
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\') i++;
      else if (line[i] === '|') pipes.push(i);
    }
    const bounds = [-1, ...pipes, line.length];
    const leading = pipes.length > 0 && !line.slice(0, pipes[0]).trim();
    const trailing = pipes.length > 0 && !line.slice(pipes.at(-1) + 1).trim();
    if (leading) bounds.shift();
    if (trailing) bounds.pop();
    const cells = bounds.slice(1).map((end, col) => {
      const start = bounds[col] + 1;
      const raw = line.slice(start, end);
      const source = raw.trim();
      const left = source ? raw.indexOf(source) : /^[ \t]*/.exec(raw)[0].length;
      return {start:base + start, end:base + end, from:base + start + left,
        to:base + start + left + source.length, source};
    });
    return {cells, leading, trailing, end:base + (trailing ? pipes.at(-1) : line.trimEnd().length)};
  }

  function tableCell(text, tableFrom, row, col) {
    const lines = text.split('\n');
    const lineIndex = row === 0 ? 0 : row + 1;
    const line = lines[lineIndex];
    if (line == null || !/^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[1] ?? '')) return null;
    const base = tableFrom + lines.slice(0, lineIndex).reduce((sum, part) => sum + part.length + 1, 0);
    const {cells, trailing, end} = tableLine(line, base);
    if (!cells[col]) {
      // 마크다운에 생략된 마지막 셀은 렌더러가 빈 셀로 채워 보여준다.
      if (row === 0) return null;
      const point = end + Number(trailing);
      return {from:point, to:point, source:'', prefix:(trailing ? ' ' : ' | ') + '| '.repeat(col - cells.length), suffix:' |'};
    }
    const {from, to, source} = cells[col];
    return {from, to, source};
  }

  function tableValue(item, next) {
    return (item.prefix ?? '') + next.trim().replace(/\\.|[|\\]/g, part => part.length > 1 ? part : `\\${part}`) + (item.suffix ?? '');
  }

  function openField(target, {value, label, commit}) {
    if (active?.target === target) return;
    if (active) void active.finish();
    const children = [...target.childNodes];
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'structured-value-input';
    input.setAttribute('aria-label', label);
    input.value = value;
    let settled;
    const field = {target, finish(cancel = false) {
      if (settled) return settled;
      active = null;
      const next = input.value;
      settled = Promise.resolve(pending).then(() => !cancel && next !== value ? commit(next) : true)
        .catch(error => { setStatus(errText(error)); return false; });
      pending = settled;
      void settled.then(() => { if (pending === settled) pending = null; });
      target.replaceChildren(...children);
      return settled;
    }};
    active = field;
    target.replaceChildren(input);
    input.addEventListener('blur', () => { void field.finish(); });
    input.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229 || !['Enter', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      void field.finish(event.key === 'Escape').then(() => {
        (target.querySelector('button') ?? target).focus({preventScroll:true});
      });
    });
    input.focus();
    input.select();
  }

  return {frontmatterRange, properties, yamlValue, tableLine, tableCell, tableValue, openField,
    busy:() => !!active, idle:() => !active && !pending, flush:() => active?.finish() ?? pending ?? Promise.resolve(true), cancel:() => active?.finish(true)};
})();
