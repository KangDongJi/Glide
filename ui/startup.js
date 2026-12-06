// 앱 초기화와 내장 렌더러 실행 전에 준비 화면을 표시한다 (SPEC §3.1).
'use strict';

try {
  const theme = localStorage.getItem('mdv.theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {}

window.__TAURI__?.window.getCurrentWindow().show().catch((error) => console.warn(error));

// 무거운 내장 라이브러리와 자체 시험 스크립트를 필요 시점에만 동적 로드한다 (CSP script-src/style-src 'self' 준수).
const Vendor = (() => {
  const scripts = new Map();
  const styles = new Map();

  function loadScript(src) {
    if (scripts.has(src)) return scripts.get(src);
    const p = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.onload = () => resolve();
      el.onerror = () => { scripts.delete(src); reject(new Error(`스크립트 로드 실패: ${src}`)); };
      document.head.appendChild(el);
    });
    scripts.set(src, p);
    return p;
  }

  function loadStyle(href) {
    if (styles.has(href)) return styles.get(href);
    const p = new Promise((resolve) => {
      const el = document.createElement('link');
      el.rel = 'stylesheet';
      el.href = href;
      el.onload = () => resolve();
      el.onerror = () => resolve();
      document.head.appendChild(el);
    });
    styles.set(href, p);
    return p;
  }

  return {
    loadScript,
    loadStyle,
    highlight: () => typeof window.hljs !== 'undefined'
      ? Promise.resolve(window.hljs)
      : loadScript('vendor/highlight/highlight.min.js').then(() => window.hljs),
    katex: () => typeof window.katex !== 'undefined'
      ? Promise.resolve(window.katex)
      : Promise.all([
          loadStyle('vendor/katex/katex.min.css'),
          loadScript('vendor/katex/katex.min.js'),
        ]).then(() => window.katex),
    mermaid: () => typeof window.mermaid !== 'undefined'
      ? Promise.resolve(window.mermaid)
      : loadScript('vendor/mermaid/mermaid.min.js').then(() => window.mermaid),
    svgPanZoom: () => typeof window.svgPanZoom === 'function'
      ? Promise.resolve(window.svgPanZoom)
      : loadScript('vendor/svg-pan-zoom/svg-pan-zoom.min.js').then(() => window.svgPanZoom),
  };
})();
