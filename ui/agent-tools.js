// 외부 변경 기록과 읽기 모드 저장 도구 (SPEC §4.5, §14.1, §14.2).
'use strict';

const AgentTools = (() => {
  const labels = {open:'열기', external:'외부', self:'내 저장'};
  const timeFormat = new Intl.DateTimeFormat('ko-KR', {
    month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit',
  });
  let list, diff, restore, toast, undo;
  let toastTimer;
  let entries = [];
  let selected = [];
  let loadedDoc = null;
  let loadedVersion = -1;
  let listRequest = 0;
  let diffRequest = 0;
  let renderedBody;
  let previousTaskReason;
  let previousCodeReason;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function readEditReason(d, task = false) {
    if (!d || state.missing) return '파일을 찾을 수 없습니다';
    if (state.writing) return '파일이 외부에서 작성 중입니다';
    if (d.textInfo.readOnly) return d.textInfo.readOnly;
    if (task && d.textInfo.eol === 'mixed') return '혼합 개행 문서입니다';
    if (d.modeChanging) return '문서 모드를 바꾸고 있습니다';
    if (Editing.isEditing()) return '읽기 모드에서 사용할 수 있습니다';
    if (d.rev !== d.savedRev || d.conflict || d.confirmOverwrite || d.saving) return '변경 내용을 먼저 저장하세요';
    if (d.readEdit) return '변경 내용을 저장하고 있습니다';
    return '';
  }

  function refreshReadControls() {
    const reason = readEditReason(state.doc, true);
    const codeReason = readEditReason(state.doc);
    const body = $('#docBody');
    const rebuilt = body.firstChild !== renderedBody;
    if (rebuilt) for (const input of body.querySelectorAll('li > input[type="checkbox"]:disabled, li > p > input[type="checkbox"]:disabled')) {
      const li = input.closest('li');
      const position = /^(\d+):(\d+)-/.exec(li.dataset.sourcepos || '');
      if (!position) continue;
      const control = element('span', 'mdv-task-toggle');
      control.setAttribute('role', 'checkbox');
      control.setAttribute('aria-checked', String(input.checked));
      control.dataset.line = position[1];
      control.dataset.col = position[2];
      const content = input.parentElement;
      const label = [...content.childNodes]
        .filter(node => node !== input && !['UL','OL'].includes(node.nodeName))
        .map(node => node.textContent).join(' ').replace(/\s+/g, ' ').trim();
      control.setAttribute('aria-label', label || '작업 항목');
      input.setAttribute('aria-hidden', 'true');
      input.replaceWith(control);
      control.append(input);
    }
    if (rebuilt || reason !== previousTaskReason) {
      renderedBody = body.firstChild;
      previousTaskReason = reason;
      for (const control of body.querySelectorAll('.mdv-task-toggle')) {
        control.tabIndex = reason ? -1 : 0;
        control.title = reason;
        control.setAttribute('aria-disabled', String(!!reason));
      }
    }
    if (rebuilt || codeReason !== previousCodeReason) {
      previousCodeReason = codeReason;
      for (const control of body.querySelectorAll('.blk-lang-edit')) {
        control.disabled = !!codeReason;
        control.title = codeReason || '코드 언어 변경';
      }
    }
    if (undo) {
      const same = state.doc === undo.doc && state.doc.diskHash === undo.diskHash;
      if (!same) hideUndo();
      else toast.querySelector('button').disabled = !!reason;
    }
  }

  function hideUndo() {
    clearTimeout(toastTimer);
    undo = null;
    toast.hidden = true;
  }

  function showUndo(doc, diskHash, target) {
    hideUndo();
    undo = {doc, diskHash, ...target};
    toast.hidden = false;
    toastTimer = setTimeout(hideUndo, 8000);
  }

  function checkboxEvent(event) {
    const control = event.target.closest('.mdv-task-toggle');
    if (!control || (event.type === 'keydown' && event.key !== ' ')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || readEditReason(state.doc, true)) return;
    const target = {line:Number(control.dataset.line), col:Number(control.dataset.col),
      expected:control.getAttribute('aria-checked') === 'true'};
    toggleTask(target, event.type === 'keydown');
  }

  function toggleTask(target, keyboard = false) {
    const d = state.doc;
    if (readEditReason(d, true)) return;
    hideUndo();
    return saveReadEdit(d, 'toggle_task', target, (saved) => {
      showUndo(d, saved.diskHash, {...target, expected:!target.expected});
      if (keyboard) {
        requestAnimationFrame(() => {
          if (d === state.doc) {
            $('#docBody').querySelector('.mdv-task-toggle[data-line="' + target.line +
              '"][data-col="' + target.col + '"]')?.focus({preventScroll:true});
          }
        });
      }
    });
  }

  function saveReadEdit(d, command, target, onSaved) {
    const operation = (async () => {
      try {
        const saved = await invoke(command, {docId:d.docId, baseHash:d.diskHash, ...target});
        if (Editing.applyReadEdit(d, saved) && d === state.doc) onSaved(saved);
      } catch (error) {
        if (d === state.doc) setStatus(errText(error));
      }
    })().finally(() => {
      if (d.readEdit === operation) d.readEdit = null;
      refresh();
    });
    d.readEdit = operation;
    refresh();
    return operation;
  }

  async function chooseCodeLanguage(event) {
    const label = event.target.closest('.blk-lang-edit');
    const d = state.doc;
    const dialog = $('#codeLanguageDialog');
    if (!label || dialog.open || readEditReason(d)) return;
    const hash = d.diskHash;
    const sourcepos = label.closest('.code-card').dataset.sourcepos;
    const [line, col] = sourcepos.split(/[:-]/).map(Number);
    let hljs;
    try {
      hljs = await Vendor.highlight();
    } catch (error) {
      if (d === state.doc) setStatus(errText(error));
      return;
    }
    if (d !== state.doc || hash !== d.diskHash || !label.isConnected || modalOpen() || readEditReason(d)) return;

    const select = $('#codeLanguageSelect');
    const saveButton = $('#codeLanguageSave');
    const plain = hljs.getLanguage('plaintext');
    const current = plain && hljs.getLanguage(label.textContent) === plain ? 'text' : label.textContent;
    const supported = hljs.listLanguages().filter(id => id !== 'plaintext' && id !== 'text').sort();
    select.replaceChildren(new Option('text (일반 텍스트)', 'text'),
      ...supported.map(id => new Option(hljs.getLanguage(id).name || id, id)));
    if (current !== 'text' && !supported.includes(current)) select.add(new Option(current, current));
    select.value = current;
    saveButton.disabled = true;
    select.onchange = () => { saveButton.disabled = select.value === current; };
    dialog.returnValue = '';
    dialog.addEventListener('close', () => {
      const language = select.value;
      if (dialog.returnValue !== 'save' || language === current || d !== state.doc) return;
      if (hash !== d.diskHash || !label.isConnected || readEditReason(d)) {
        setStatus('문서가 변경되었습니다. 코드 언어를 다시 선택하세요');
        return;
      }
      void saveReadEdit(d, 'set_code_language', {line, col, language}, () => {
        setStatus('코드 언어를 저장했습니다');
        requestAnimationFrame(() => {
          if (d === state.doc) $('#docBody').querySelector(
            `.code-card[data-sourcepos^="${line}:${col}-"] .blk-lang-edit`
          )?.focus({preventScroll:true});
        });
      });
    }, {once:true});
    dialog.showModal();
  }

  function renderEntries() {
    const focused = document.activeElement?.dataset.timelineSeq;
    const rows = entries.slice().reverse().map(entry => {
      const button = element('button', 'mdv-timeline-item');
      button.type = 'button';
      button.dataset.timelineSeq = String(entry.seq);
      button.setAttribute('aria-pressed', String(selected.includes(entry.seq)));
      const summary = element('span', 'mdv-timeline-summary');
      const time = element('time', '', timeFormat.format(new Date(entry.at)));
      time.dateTime = new Date(entry.at).toISOString();
      summary.append(time, element('span', 'mdv-timeline-source', labels[entry.source]));
      const counts = element('span', 'mdv-timeline-counts');
      counts.append(element('span', 'mdv-timeline-added', '+' + entry.added),
        element('span', 'mdv-timeline-removed', '−' + entry.removed));
      button.append(summary, counts);
      button.onclick = () => {
        if (selected.includes(entry.seq)) selected = selected.filter(seq => seq !== entry.seq);
        else selected = selected.length === 2 ? [entry.seq] : [...selected, entry.seq];
        renderEntries();
        void showDiff();
      };
      return button;
    });
    list.replaceChildren(...(rows.length ? rows : [
      element('p', 'mdv-timeline-empty', state.doc ? '표시할 변경 기록이 없습니다' : '문서를 열면 변경 기록을 표시합니다'),
    ]));
    if (focused !== undefined) rows.find(row => row.dataset.timelineSeq === focused)?.focus({preventScroll:true});
    updateRestore();
  }

  function updateRestore() {
    const d = state.doc;
    restore.disabled = !d || selected.length !== 1 || state.writing || !!d.textInfo.readOnly;
    restore.textContent = state.missing ? '다른 이름으로 저장' : '이 시점으로 되돌리기';
  }

  async function showDiff() {
    const serial = ++diffRequest;
    const d = state.doc;
    if (!d || selected.length === 0) {
      diff.textContent = '';
      diff.hidden = true;
      return;
    }
    diff.hidden = false;
    const [first, second] = selected.slice().sort((a,b) => a - b);
    const index = entries.findIndex(entry => entry.seq === first);
    const fromSeq = second === undefined ? entries[index - 1]?.seq : first;
    if (fromSeq === undefined) {
      diff.textContent = '이 기록보다 앞선 시점이 없습니다.';
      return;
    }
    diff.textContent = '변경 차이를 불러오는 중…';
    try {
      const result = await invoke('timeline_diff', {docId:d.docId, fromSeq, toSeq:second ?? first});
      if (serial === diffRequest && d === state.doc && result.docId === d.docId) {
        diff.textContent = result.diff || '텍스트 차이가 없습니다.';
      }
    } catch (error) {
      if (serial === diffRequest && d === state.doc) diff.textContent = errText(error);
    }
  }

  async function reload(d) {
    const serial = ++listRequest;
    try {
      const data = await invoke('timeline_list', {docId:d.docId});
      if (serial !== listRequest || d !== state.doc) return;
      entries = data;
      selected = selected.filter(seq => entries.some(entry => entry.seq === seq));
      renderEntries();
      if (selected.length || !diff.hidden) void showDiff();
    } catch (error) {
      if (serial === listRequest && d === state.doc) setStatus(errText(error));
    }
  }

  function refresh(forceTimeline = false) {
    if (!list) return;
    const d = state.doc;
    const dialogOpen = !!$('#timelineDialog')?.open;
    if (d !== loadedDoc) {
      loadedDoc = d;
      loadedVersion = -1;
      entries = [];
      selected = [];
      listRequest++;
      diffRequest++;
      hideUndo();
      diff.textContent = '';
      diff.hidden = true;
      renderEntries();
    }
    if (d && (forceTimeline || (dialogOpen && d.version !== loadedVersion))) {
      loadedVersion = d.version;
      void reload(d);
    }
    refreshReadControls();
    updateRestore();
  }

  async function restoreSelected() {
    const d = state.doc;
    const [seq] = selected;
    if (restore.disabled || seq === undefined) return;
    try {
      const result = await invoke('timeline_text', {docId:d.docId, seq});
      if (d !== state.doc || result.docId !== d.docId || result.seq !== seq || selected.length !== 1 || selected[0] !== seq) return;
      if (await Editing.restoreTimeline(d, result.text) && d === state.doc) {
        $('#timelineDialog').close();
        Editor.focus();
        setStatus('선택한 변경 기록을 편집본에 불러왔습니다');
      }
    } catch (error) {
      if (d === state.doc) setStatus(errText(error));
    }
  }

  async function init() {
    const pane = $('#timelinePane');
    list = element('div', 'mdv-timeline-list');
    diff = element('pre', 'mdv-timeline-diff');
    diff.hidden = true;
    diff.tabIndex = 0;
    diff.setAttribute('aria-label', '선택한 변경 기록의 차이');
    restore = element('button', 'mdv-timeline-action');
    restore.type = 'button';
    restore.onclick = restoreSelected;
    pane.append(list, diff, restore);
    toast = element('div', 'mdv-task-undo');
    toast.hidden = true;
    const undoButton = element('button', 'mdv-timeline-action', '되돌리기');
    undoButton.type = 'button';
    undoButton.onclick = () => {
      if (!undo || state.doc !== undo.doc || state.doc.diskHash !== undo.diskHash) return;
      const {line, col, expected} = undo;
      toggleTask({line, col, expected});
    };
    const message = element('span', '', '체크 상태를 저장했습니다');
    message.setAttribute('role', 'status');
    toast.append(message, undoButton);
    document.body.append(toast);
    for (const type of ['click','keydown']) $('#doc').addEventListener(type, event => {
      if (event.target.closest('#docBody')) checkboxEvent(event);
    });
    $('#doc').addEventListener('click', event => {
      if (event.target.closest('#docBody')) void chooseCodeLanguage(event);
    });
    $('#timelineDialog')?.addEventListener('close', () => {
      diffRequest++;
      diff.textContent = '';
      diff.hidden = true;
    });
    renderEntries();
    refresh();
    await listen('doc://timeline', ({payload}) => {
      const d = state.doc;
      if (d?.docId !== payload.docId) return;
      if ($('#timelineDialog')?.open) void reload(d);
      else loadedVersion = -1;
    });
  }

  return {init, refresh};
})();
