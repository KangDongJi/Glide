// 앱 초기화와 내장 렌더러 실행 전에 준비 화면을 표시한다 (SPEC §3.1).
'use strict';

try {
  const theme = localStorage.getItem('mdv.theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {}

window.__TAURI__?.window.getCurrentWindow().show().catch((error) => console.warn(error));
