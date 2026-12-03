// §3.4 문서 내 찾기. 정규식은 같은 스크립트를 별도의 웹 워커에서 실행한다.
'use strict';

const FindPattern = (() => {
  const firstWordChar = /^[\p{L}\p{M}\p{N}_]/u;
  const lastWordChar = /[\p{L}\p{M}\p{N}_](?![\s\S])/u;
  const regexLimit = 10000;

  function search({ texts, query, caseSensitive, wholeWord, regexp }) {
    const source = regexp ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(source, caseSensitive ? 'gmu' : 'gimu');
    const matches = [];
    for (let block = 0; block < texts.length; block++) {
      const text = texts[block];
      for (const match of text.matchAll(pattern)) {
        const start = match.index;
        const end = start + match[0].length;
        if (start === end) continue;
        if (wholeWord && (lastWordChar.test(text.slice(Math.max(0, start - 2), start)) ||
            firstWordChar.test(text.slice(end, end + 2)))) continue;
        if (regexp && matches.length === regexLimit) return { matches, limited: true };
        matches.push([block, start, end]);
      }
    }
    return { matches, limited: false };
  }

  return { search };
})();

if (typeof document === 'undefined') {
  self.onmessage = ({ data }) => {
    try { self.postMessage(FindPattern.search(data)); }
    catch (error) { self.postMessage({ invalid: error instanceof SyntaxError }); }
  };
}
