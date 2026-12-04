// CodeMirror와 textarea의 공통 편집 인터페이스 (SPEC §1.2).
'use strict';
const Editor = (() => {
  let bundle;
  function load() {
    bundle ??= import('./vendor/codemirror.bundle.js').then(module => {
      api = module;
      if (api.StateField && api.Compartment) viewerConfig = new api.Compartment();
    }).catch(() => {});
    return bundle;
  }
  let api, view, area, numbers, host, changed, scrolled;
  let fallbackLineHeight;
  let fallbackPaddingTop;
  let fallbackLines = [];
  let pending = new Set();
  let previous = '';
  let silentChange = false;
  let inlinePresentation, viewerConfig, viewerHost;
  const sourcePresentation = [];

  function format(kind, url) {
    if (!view || view.compositionStarted) return false;
    const {doc, selection} = view.state;
    const edit = Writing.edit(doc, selection.main, kind, url);
    if (!edit) return false;
    const {from, to, insert, anchor, head} = edit;
    view.dispatch({changes:{from, to, insert}, selection:{anchor, head},
      annotations:api.isolateHistory?.of('full'), userEvent:'input.format', scrollIntoView:true});
    view.focus();
    return true;
  }

  function lineRange(first, last = first) {
    const doc = view?.state.doc;
    if (!doc || !Number.isInteger(first) || !Number.isInteger(last) || first < 1 || first > last || last > doc.lines) return null;
    const from = doc.line(first).from, to = doc.line(last).to;
    return {from, to, text:doc.sliceString(from, to)};
  }

  function refreshViewer(previews, hideProperties) {
    if (!viewerHost) return;
    view.dispatch({effects:inlinePresentation.setRenderedBlocks.of({previews, hideProperties})});
  }

  function placeInViewer(parent, previews = [], hideProperties = false) {
    if (!view || !viewerConfig) return false;
    if (parent) inlinePresentation ??= Writing.presentation(api, view.state.constructor);
    viewerHost = parent;
    (parent ?? host).append(view.dom);
    const extensions = parent ? inlinePresentation.extensions : sourcePresentation;
    view.dispatch({effects:viewerConfig.reconfigure(extensions)});
    if (parent) refreshViewer(previews, hideProperties);
    view.requestMeasure();
    return true;
  }

  function applyProperty(item, insert) {
    if (!view || view.state.doc.sliceString(item.from, item.to) !== item.source) return false;
    view.dispatch({changes:{from:item.from, to:item.to, insert}, annotations:api.isolateHistory.of('full'),
      userEvent:'input.structure.property'});
    return true;
  }

  function applyBody(start, expected, text) {
    if (!view || view.state.doc.sliceString(start) !== expected) return false;
    let from = 0, to = expected.length, end = text.length;
    while (from < to && from < end && expected[from] === text[from]) from++;
    while (to > from && end > from && expected[to - 1] === text[end - 1]) { to--; end--; }
    view.dispatch({changes:{from:start + from, to:start + to, insert:text.slice(from, end)}, userEvent:'input.rich'});
    return true;
  }

  function selectBody() {
    if (!view || !viewerHost) return false;
    const start = inlinePresentation.bodyStart(view.state);
    if (!start) return false;
    view.dispatch({selection:{anchor:start, head:view.state.doc.length}, userEvent:'select'});
    return true;
  }

  function init(parent, onChange, onScroll) {
    host = parent;
    changed = onChange;
    scrolled = onScroll;

  }
  function dispose() {
    view?.destroy();
    viewerHost = null;
    view = area = numbers = null;
    previous = '';
    fallbackLines = [];
    pending.clear();
    host.replaceChildren();
  }
  function detachIfState(saved) {
    if (view && saved?.state && view.state === saved.state) {
      view.setState(createState(''));
      previous = '';
    }
  }
  function createState(text) {
    const { EditorView, basicSetup } = api;
      // 단일 번들이 공개하는 뷰에서 같은 모듈의 상태 타입과 번역 facet을 얻는다.
      const State = view.state.constructor;
      const phrases = {
        Find:'찾기', Replace:'바꾸기', next:'다음', previous:'이전', all:'모두 선택',
        'match case':'대소문자 구분', regexp:'정규식', 'by word':'단어 단위',
        replace:'바꾸기', 'replace all':'모두 바꾸기', close:'닫기', 'Go to line':'줄로 이동',
        go:'이동', 'on line':'줄', 'current match':'현재 일치 항목', 'folded code':'접힌 코드',
        unfold:'펼치기', 'Control character':'제어 문자', 'Selection deleted':'선택 영역을 삭제했습니다',
        'replaced $ matches':'$개를 바꿨습니다', 'replaced match on line $':'$번째 줄에서 바꿨습니다',
      };
      return State.create({
        doc:text,
        extensions: [State.phrases.of(phrases), basicSetup, EditorView.lineWrapping, EditorView.contentAttributes.of({'aria-label':'Markdown 편집기'}),
          viewerConfig?.of(sourcePresentation) ?? sourcePresentation,
          EditorView.updateListener.of((u) => {
            if (!u.docChanged) return;
            for (const mark of pending) mark.pos = u.changes.mapPos(mark.pos, 1);
            if (!silentChange) changed(u.transactions.some(tr => tr.isUserEvent('input.structure') ||
              tr.isUserEvent('undo') || tr.isUserEvent('redo')));
          })],
      });
  }
  function snapshot() {
    if (view) return {state: view.state, scroll: view.scrollDOM.scrollTop, left: view.scrollDOM.scrollLeft};
    if (area) return {text: area.value, from: area.selectionStart, to: area.selectionEnd, scroll: area.scrollTop, left: area.scrollLeft};
    return null;
  }
  function setValue(text, saved = null) {
    pending.clear();
    const initial = saved?.text ?? text;
    if (api) {
      if (!view) {
        dispose();
        view = new api.EditorView({parent:host});
        view.scrollDOM.addEventListener('scroll', scrolled);
      }
      previous = initial;
      const next = saved?.state ?? createState(initial);
      view.setState(next);
      view.scrollDOM.scrollTop = saved?.scroll ?? 0;
      view.scrollDOM.scrollLeft = saved?.left ?? 0;
      if (saved) requestAnimationFrame(() => {
        if (view?.state === next) {
          view.scrollDOM.scrollTop = saved.scroll;
          view.scrollDOM.scrollLeft = saved.left;
        }
      });
    } else {
      dispose();
      previous = initial;
      numbers = document.createElement('pre');
      numbers.className = 'line-numbers';
      numbers.setAttribute('aria-hidden', 'true');
      area = document.createElement('textarea');
      area.setAttribute('aria-label', 'Markdown 편집기');
      area.wrap = 'off';
      area.spellcheck = false;
      area.value = initial;
      host.append(numbers, area);
      const style = getComputedStyle(area);
      fallbackLineHeight = Number.parseFloat(style.lineHeight);
      fallbackPaddingTop = Number.parseFloat(style.paddingTop);
      updateNumbers();
      if (saved) {
        area.setSelectionRange(saved.from, saved.to);
        area.scrollTop = saved.scroll;
        area.scrollLeft = saved.left;
      }
      area.addEventListener('input', fallbackChange);
      area.addEventListener('keydown', e => {
        if (e.key === 'Tab') { e.preventDefault(); insertAtCursor('\t'); }
      });
      area.addEventListener('scroll', () => { numbers.scrollTop = area.scrollTop; scrolled(); });
    }
  }
  function updateNumbers() {
    fallbackLines = area.value.split('\n');
    numbers.textContent = fallbackLines.map((_, i) => i + 1).join('\n');
  }
  function fallbackChange() {
    const value = area.value;
    let start = 0, oldEnd = previous.length, end = value.length;
    while (start < oldEnd && start < end && previous[start] === value[start]) start++;
    while (oldEnd > start && end > start && previous[oldEnd - 1] === value[end - 1]) { oldEnd--; end--; }
    for (const m of pending) if (m.pos >= start) m.pos = m.pos <= oldEnd ? end : m.pos + end - oldEnd;
    previous = value;
    updateNumbers();
    if (!silentChange) changed();
  }
  function getValue() { return view ? view.state.doc.toString() : area.value; }
  function replaceValue(text, {silent = false} = {}) {
    const old = getValue();
    if (old === text) return;
    let from = 0, to = old.length, end = text.length;
    if (silent) {
      // 저장된 체크 한 글자만 바꿔 기존 편집 기록과 위치를 최대한 보존한다.
      while (from < to && from < end && old[from] === text[from]) from++;
      while (to > from && end > from && old[to - 1] === text[end - 1]) { to--; end--; }
    }
    silentChange = silent;
    try {
      const insert = text.slice(from, end);
      if (view) {
        const spec = {changes: {from, to, insert}, userEvent: 'timeline.restore'};
        if (silent) spec.annotations = view.state.update().constructor.addToHistory.of(false);
        view.dispatch(spec);
      } else {
        area.setRangeText(insert, from, to, 'preserve');
        fallbackChange();
      }
    } finally {
      silentChange = false;
    }
  }
  function getCursorLine() {
    if (view) return view.state.doc.lineAt(view.state.selection.main.head).number;
    return (area?.value.slice(0, area.selectionStart).split('\n').length ?? 1);
  }
  function insertAtCursor(text, at) {
    if (view) {
      const sel = view.state.selection.main;
      const from = at ?? sel.from;
      view.dispatch({changes:{from, to:at ?? sel.to, insert:text}, selection:{anchor:from + text.length}});
    } else {
      area.setRangeText(text, at ?? area.selectionStart, at ?? area.selectionEnd, 'end');
      fallbackChange();
    }
  }
  function bookmark() {
    const m = {pos:view ? view.state.selection.main.head : area.selectionStart};
    pending.add(m);
    return m;
  }
  function getTopLine() {
    if (!view) return 1 + Math.floor(area.scrollTop / fallbackLineHeight);
    const scroller = viewerHost?.closest('#content') ?? view.scrollDOM;
    const block = view.lineBlockAtHeight(Math.max(0, scroller.getBoundingClientRect().top - view.documentTop));
    return view.state.doc.lineAt(block.from).number;
  }
  function scrollElement() { return viewerHost?.closest('#content') ?? (view?.scrollDOM || area); }

  // 미니맵에 들어오는 줄만 편집기 스크롤 좌표로 전달한다.
  function visitSourceLines(top, bottom, visit) {
    if (view) {
      const doc = view.state.doc;
      const scroller = scrollElement();
      const origin = view.documentTop - scroller.getBoundingClientRect().top + scroller.scrollTop;
      const lineHeight = Math.max(1, view.defaultLineHeight);
      let block = view.lineBlockAtHeight(Math.max(0, top - origin));
      while (origin + block.top < bottom) {
        const line = doc.lineAt(block.from);
        visit(line.text, origin + block.top, block.height, lineHeight);
        if (block.to >= doc.length) break;
        const next = view.lineBlockAt(block.to + 1);
        if (next.to <= block.to) break;
        block = next;
      }
    } else if (area) {
      const first = Math.max(0, Math.floor((top - fallbackPaddingTop) / fallbackLineHeight));
      const end = Math.min(fallbackLines.length, Math.ceil((bottom - fallbackPaddingTop) / fallbackLineHeight));
      for (let i = first; i < end; i++) {
        visit(fallbackLines[i], fallbackPaddingTop + i * fallbackLineHeight, fallbackLineHeight, fallbackLineHeight);
      }
    }
  }

  function revealLine(line, cursor = false) {
    if (!view) {
      area.scrollTop = (line - 1) * fallbackLineHeight;
      if (cursor) {
        const offset = area.value.split('\n').slice(0,line-1).reduce((n,s) => n+s.length+1,0);
        area.setSelectionRange(offset,offset); area.focus();
      }
      return;
    }
    const lineStart = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines,line))).from;
    const pos = viewerHost ? Math.max(lineStart, inlinePresentation.bodyStart(view.state)) : lineStart;
    view.dispatch({ effects:api.EditorView.scrollIntoView(pos,{y:'start',yMargin:0}), ...(cursor ? {selection:{anchor:pos}} : {}) });
    if (cursor) view.focus();
  }
  return {init, load, dispose, detachIfState, setValue, getValue, snapshot, format, lineRange,
    placeInViewer, refreshViewer, applyProperty, applyBody, selectBody,
    snapshotText:(saved, fallback) => saved?.state?.doc.toString() ?? saved?.text ?? fallback, insertAtCursor, bookmark, forget:m => pending.delete(m), valid:m => pending.has(m),
    getTopLine, getCursorLine, revealLine, replaceValue, scrollElement, visitSourceLines, focus:() => (view ?? area)?.focus(), isCM:() => !!view,
    select:(a,b) => {
      if (view) {
        const start = viewerHost ? inlinePresentation.bodyStart(view.state) : 0;
        const anchor = Math.max(start, a);
        view.dispatch({ selection:{anchor,head:Math.max(start, b)}, effects:api.EditorView.scrollIntoView(anchor,{y:'nearest'}) });
      } else if (area) {
        area.setSelectionRange(a,b);
        revealLine(area.value.slice(0,a).split('\n').length);
      }
    }};
})();
