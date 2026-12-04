// 본문 WYSIWYG 편집과 Markdown 원문 범위 대응 (SPEC §3.3).
'use strict';
const RichEditor = (() => {
  const base = new URL('./vendor/vditor/', document.baseURI).href.slice(0, -1);
  const assets = new Map();
  const themePreference = matchMedia('(prefers-color-scheme: dark)');

  function asset(id, path, stylesheet = false) {
    if (assets.has(id)) return assets.get(id);
    const load = new Promise((resolve, reject) => {
      const element = document.createElement(stylesheet ? 'link' : 'script');
      element.id = id;
      if (stylesheet) {
        element.rel = 'stylesheet';
        element.href = path;
      } else element.src = path;
      element.onload = resolve;
      element.onerror = () => {
        assets.delete(id);
        element.remove();
        reject(new Error('내장 본문 편집기 파일을 불러오지 못했습니다'));
      };
      // 편집기의 공통 기본값 뒤에 앱의 본문 스타일을 적용한다.
      if (stylesheet) document.getElementById('appStyle').before(element);
      else document.head.append(element);
    });
    assets.set(id, load);
    return load;
  }

  function load() {
    // 아이콘도 외부 스크립트로 먼저 읽어 Vditor의 인라인 로딩을 피한다.
    return Promise.all([
      asset('vditorStyle', base + '/dist/index.css', true),
      asset('vditorScript', base + '/dist/index.min.js'),
      asset('vditorLuteScript', base + '/dist/js/lute/lute.min.js'),
      asset('vditorI18nScriptko_KR', base + '/dist/js/i18n/ko_KR.js'),
      asset('markGlideVditorIcons', base + '/dist/js/icons/ant.js'),
      asset('mdvJsDiff', './vendor/jsdiff/diff.min.js'),
    ]);
  }

  function bodyStart(text, hasProperties) {
    return hasProperties ? StructuredEdit.frontmatterRange(text)?.end ?? 0 : 0;
  }

  function supports(source, preview) {
    // HTML과 이미지는 Rust에서 정화하고 경로를 해석하는 기존 본문 편집 경로를 사용한다.
    return !/<(?:[a-z][\w-]*(?=[\s/>])|\/[a-z]|[!?])/i.test(source) && !preview.querySelector('img');
  }

  function changes(parts) {
    let offset = 0, pending;
    const edits = [];
    for (const part of parts) {
      if (!part.added && !part.removed) {
        pending = null;
        offset += part.value.length;
        continue;
      }
      if (!pending) {
        pending = {from:offset, to:offset, insert:''};
        edits.push(pending);
      }
      if (part.removed) pending.to = offset += part.value.length;
      else pending.insert += part.value;
    }
    return edits;
  }

  function sourceOffsets(normalizations) {
    let index = 0, shift = 0;
    return (point, after) => {
      while (index < normalizations.length) {
        const {from, to, insert} = normalizations[index];
        if (point < from || (point === from && (from < to || !after))) break;
        if (point < to) return from + shift + Math.min(point - from, insert.length);
        index++;
        shift += insert.length - (to - from);
      }
      return point + shift;
    };
  }

  function project(source, baseline, normalizations, next) {
    if (next === baseline) return source;
    const options = {timeout:25, maxEditLength:1024};
    const parts = Diff.diffChars(baseline, next, options) ?? Diff.diffLines(baseline, next, options);
    if (!parts) return null;
    const map = sourceOffsets(normalizations);
    const output = [];
    let end = 0;
    for (const edit of changes(parts)) {
      const from = map(edit.from, true);
      const to = edit.from === edit.to ? from : map(edit.to, false);
      output.push(source.slice(end, from), edit.insert);
      end = to;
    }
    output.push(source.slice(end));
    return output.join('');
  }

  function darkTheme() {
    const theme = document.documentElement.dataset.theme;
    return theme ? theme === 'dark' : themePreference.matches;
  }

  function mount(host, source, changed) {
    return new Promise((resolve, reject) => {
      const node = document.createElement('div');
      host.append(node);
      let editor, baseline, normalizations, lastValue, applied = source;
      let active = true, composing = false;
      const sync = next => {
        if (!active || baseline === undefined) return true;
        if (composing) return false;
        next ??= editor.getValue();
        if (next === lastValue) return true;
        const text = project(source, baseline, normalizations, next);
        if (text === null) {
          setStatus('편집 변경 범위가 너무 큽니다. 편집을 나누거나 실행 취소한 뒤 다시 시도하세요');
          return false;
        }
        if (text !== applied && !changed(text, applied)) return false;
        lastValue = next;
        applied = text;
        return true;
      };
      const updateTheme = () => editor.setTheme(darkTheme() ? 'dark' : 'classic', darkTheme() ? 'dark' : 'light');
      const timer = setTimeout(() => {
        active = false;
        node.remove();
        reject(new Error('본문 편집기 초기화가 지연되어 기존 편집기로 엽니다'));
      }, 3000);
      try {
        editor = new Vditor(node, {
          cdn:base, lang:'ko_KR', icon:'', mode:'wysiwyg', value:source,
          cache:{enable:false}, link:{isOpen:false}, image:{isPreview:false},
          hint:{parse:false, emoji:{}, emojiPath:base + '/dist/images/emoji'},
          toolbar:['headings','bold','italic','strike','link','|','list','ordered-list','check','quote',
            'code','inline-code','table','|','undo','redo'],
          toolbarConfig:{pin:true}, undoDelay:200, theme:darkTheme() ? 'dark' : 'classic',
          preview:{actions:[], hljs:{enable:false}, render:{media:{enable:false}},
            markdown:{sanitize:true, codeBlockPreview:false, mathBlockPreview:false},
            theme:{current:darkTheme() ? 'dark' : 'light', path:base + '/dist/css/content-theme'}},
          input:sync, blur:() => { sync(); },
          after() {
            clearTimeout(timer);
            if (!active) { editor.destroy(); return; }
            try {
              lastValue = baseline = editor.getValue();
              const parts = Diff.diffChars(baseline, source, {timeout:40, maxEditLength:2048});
              if (!parts) throw new Error('기존 본문 편집기로 문서를 엽니다');
              normalizations = changes(parts);
              const area = node.querySelector('.vditor-wysiwyg > .vditor-reset');
              area.setAttribute('aria-label', 'Markdown 본문 편집기');
              area.addEventListener('compositionstart', () => { composing = true; });
              area.addEventListener('compositionend', () => { composing = false; });
              area.addEventListener('paste', event => {
                event.preventDefault();
                event.stopImmediatePropagation();
                document.execCommand('insertText', false, event.clipboardData?.getData('text/plain') || '');
              }, true);
              area.addEventListener('drop', event => {
                event.preventDefault();
                event.stopImmediatePropagation();
              }, true);
              themePreference.addEventListener('change', updateTheme);
              resolve({
                node, area, sync, updateTheme,
                focus:(block, caret, cell) => focus(area, block, caret, cell),
                dispose() {
                  active = false;
                  themePreference.removeEventListener('change', updateTheme);
                  editor.destroy();
                  node.remove();
                },
              });
            } catch (error) {
              active = false;
              editor.destroy();
              node.remove();
              reject(error);
            }
          },
        });
      } catch (error) {
        clearTimeout(timer);
        active = false;
        node.remove();
        reject(error);
      }
    });
  }

  function focus(area, block, caret, cell) {
    const text = (block?.querySelector('table') ?? block)?.textContent.trim();
    const candidates = [...area.children];
    let target = text && candidates.find(el => el.textContent.trim() === text);
    if (cell) {
      const table = target?.matches('table') ? target : target?.querySelector('table') ??
        (area.querySelectorAll('table').length === 1 ? area.querySelector('table') : null);
      target = table?.rows[cell.row]?.cells[cell.col] ?? target;
    }
    if (!target) return area.focus({preventScroll:true});
    let offset = caret?.offset ?? 0;
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && offset > node.length) {
      offset -= node.length;
      node = walker.nextNode();
    }
    area.focus({preventScroll:true});
    const selection = window.getSelection();
    selection.collapse(node ?? target, node ? offset : 0);
    target.scrollIntoView({block:'nearest'});
  }

  return {load, mount, supports, bodyStart};
})();
