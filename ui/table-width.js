// 본문 표의 표시 너비 조절과 복원 (SPEC §4.6).
'use strict';

const TableWidth = (() => {
  const tableWidthStorage = document.currentScript?.dataset.storageKey ?? 'mdv.tableWidths';
  const maxTableWidths = 400;
  const minTableWidth = 96;
  const maxTableWidth = 4096;
  const tableWidths = new Map();
  const tableWidthHandles = new WeakMap();
  try {
    const saved = JSON.parse(localStorage.getItem(tableWidthStorage) ?? '[]');
    for (const [key, width] of saved.slice(-maxTableWidths)) {
      if (typeof key === 'string' && Number.isInteger(width) && width >= minTableWidth && width <= maxTableWidth) {
        tableWidths.set(key, width);
      }
    }
  } catch {}

  function tableWidthKey(header, occurrences) {
    if (header == null) return null;
    let hash = 2166136261;
    for (const char of header.trim()) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
    const count = (occurrences.get(hash) ?? 0) + 1;
    occurrences.set(hash, count);
    return `${hash >>> 0}:${count}`;
  }

  function mountTableWidthHandle(frame, viewKey, onResize) {
    const handle = document.createElement('div');
    handle.className = 'table-width-handle';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', '표 너비 조절');
    handle.title = '끌거나 좌우 방향키로 표 너비 조절 · 더블클릭 또는 Home으로 자동 복원';
    frame.append(handle);
    let key = null;
    let width = null;
    let drag = null;

    function applyWidth(next) {
      width = next;
      if (width === null) frame.style.removeProperty('--table-width');
      else frame.style.setProperty('--table-width', `${width}px`);
    }

    function availableWidth() {
      const parent = frame.parentElement;
      const style = getComputedStyle(parent);
      return Math.min(maxTableWidth, Math.floor(parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)));
    }

    function updateLabel() {
      const actual = Math.round(frame.getBoundingClientRect().width);
      handle.setAttribute('aria-valuemin', String(Math.min(actual, minTableWidth)));
      handle.setAttribute('aria-valuemax', String(availableWidth()));
      handle.setAttribute('aria-valuenow', String(actual));
      if (width === null) handle.setAttribute('aria-valuetext', '자동 너비');
      else handle.removeAttribute('aria-valuetext');
    }

    function saveWidth() {
      if (key !== null) {
        tableWidths.delete(key);
        if (width !== null) tableWidths.set(key, width);
        if (tableWidths.size > maxTableWidths) tableWidths.delete(tableWidths.keys().next().value);
        try { localStorage.setItem(tableWidthStorage, JSON.stringify([...tableWidths])); } catch {}
        // 분할 화면의 같은 표와 읽기·편집 전환 때 남아 있는 표에도 적용한다.
        for (const other of document.querySelectorAll('.table-width-handle')) {
          if (other !== handle) tableWidthHandles.get(other)?.(key, width);
        }
      }
      updateLabel();
      onResize();
    }

    function resizeTo(requested, max) {
      if (max < minTableWidth) return;
      applyWidth(Math.min(max, Math.max(minTableWidth, Math.round(requested))));
    }

    handle.addEventListener('focus', updateLabel);
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || drag) return;
      event.preventDefault();
      handle.focus({preventScroll:true});
      drag = {id:event.pointerId, x:event.clientX, start:frame.getBoundingClientRect().width, width, max:availableWidth()};
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', (event) => {
      if (drag?.id !== event.pointerId) return;
      if (event.clientX === drag.x) applyWidth(drag.width);
      else resizeTo(drag.start + event.clientX - drag.x, drag.max);
    });
    handle.addEventListener('pointerup', (event) => {
      if (drag?.id !== event.pointerId) return;
      const changed = width !== drag.width;
      drag = null;
      if (changed) saveWidth();
    });
    handle.addEventListener('lostpointercapture', () => {
      if (!drag) return;
      applyWidth(drag.width);
      drag = null;
      onResize();
    });
    function reset() {
      applyWidth(null);
      saveWidth();
    }
    handle.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      reset();
    });
    handle.addEventListener('keydown', (event) => {
      if (drag || !['Home', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Home') reset();
      else {
        const step = event.key === 'ArrowLeft' ? -16 : 16;
        resizeTo(frame.getBoundingClientRect().width + step, availableWidth());
        saveWidth();
      }
    });

    tableWidthHandles.set(handle, (otherKey, nextWidth) => {
      if (key === otherKey && !drag) {
        applyWidth(nextWidth);
        onResize();
      }
    });
    return (tableKey) => {
      const next = viewKey && tableKey ? JSON.stringify([viewKey, tableKey]) : null;
      if (next === key) return;
      drag = null;
      key = next;
      applyWidth(tableWidths.get(key) ?? null);
    };
  }

  return {key: tableWidthKey, mount: mountTableWidthHandle};
})();
