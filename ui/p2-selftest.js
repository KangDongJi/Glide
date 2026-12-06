// MDV_SELFTEST와 MDV_P2_CASE를 지정한 디버그 실행에서만 호출된다.
'use strict';
const P2SelfTest = (() => {
  let started = false;
  async function run(test) {
    if (started) return;
    started = true;
    const report = data => invoke('debug_report',{report:data});
    try {
      const d = state.doc;
      if (test === 'block') {
        // 블록 편집 시험은 라이브 프리뷰 시제품을 끄고 실행한다.
        if (typeof LivePreview !== 'undefined') LivePreview.setSession(false);
        await report({test, ok:await blockCase(d), text:Editing.value(d), status:$('#status').textContent});
        return;
      }
      if (test === 'edit_entry') {
        await editEntryCase();
        await report({test, ok:true});
        return;
      }
      await Editing.toggle();
      if (!Editor.isCM()) throw Error('CodeMirror를 불러오지 못했습니다');
      const original = Editor.getValue();
      let ok = false;
      if (test === 'roundtrip') {
        ok = await Editing.save();
      } else if (test === 'encoding') {
        Editor.insertAtCursor('😀');
        const done = Editing.save();
        const dialog = $('#choiceDialog');
        await waitFor(() => dialog.open);
        const message = $('#choiceDetail').textContent;
        const choices = [...$('#choiceButtons').children].map(b => b.textContent);
        dialog.close('');
        ok = !await done && message.includes('😀') && choices.includes('UTF-8로 변환해 저장') && Editor.getValue().includes('😀');
      } else if (test === 'late') {
        Editor.insertAtCursor('첫 편집');
        const saved = Editing.save();
        Editor.insertAtCursor('추가 입력');
        ok = await saved && d.savedRev < d.rev && $('#saveState').textContent === '미저장' && Editor.getValue().includes('추가 입력');
      } else if (test === 'switch') {
        Editor.insertAtCursor('첫 편집');
        const text = Editor.getValue();
        const result = await invoke('save_doc',{docId:d.docId,rev:d.rev,text,baseHash:d.diskHash});
        // A 응답을 보류한 채 B를 새 탭에서 열고, 늦은 저장이 A만 갱신하는지 확인한다.
        await openInRoot('B.md');
        const b = state.doc;
        if (!Editing.isEditing()) await Editing.toggle();
        Editor.insertAtCursor('B 편집');
        Editing.applySaved(d,result,text);
        ok = b !== d && b.name === 'B.md' && Tabs.contains(d) && !$('#choiceDialog').open
          && d.savedRev === result.rev && d.diskHash === result.diskHash
          && b.savedRev === 0 && $('#saveState').textContent === '미저장' && Editor.getValue().includes('B 편집');
      } else if (['conflict','readonly','locked'].includes(test)) {
        Editor.insertAtCursor('편집본');
        ok = !await Editing.save() && Editor.getValue().includes('편집본') && d.rev > d.savedRev;
        if (test === 'conflict') ok = ok && !!d.conflict;
      } else if (test === 'keepformat') {
        // 편집 중 외부 프로그램이 UTF-16·CRLF로 다시 저장 → "내 변경 유지" → 저장해도 UTF-8·LF 유지
        Editor.insertAtCursor('편집본 ');
        await new Promise(resolve => setTimeout(resolve,400));      // mark_edited 전달 대기
        await report({phase:'checkpoint'});                           // 시험 스크립트가 외부 파일을 바꾼다
        await waitFor(() => !!d.conflict);
        $('#saveError button').click();
        await waitFor(() => $('#choiceDialog').open);
        $('#choiceDialog').close('keepMine');
        await waitFor(() => !d.conflict);
        const kept = {...d.textInfo};
        const saving = Editing.save();
        await waitFor(() => $('#choiceDialog').open);                // "외부 변경을 덮어쓸까요?"
        $('#choiceDialog').close('yes');
        ok = await saving && kept.encoding === 'UTF-8' && kept.eol === 'LF' && !kept.readOnly;
      } else if (test === 'keepformat_same_text') {
        // A6+ ②: 정규화 텍스트는 같고 형식(BOM+CRLF)만 다른 외부 파일 → "내 변경 유지" → 저장 시 실제 디스크를 UTF-8 LF로 덮어씀
        Editor.insertAtCursor('x');
        await new Promise(resolve => setTimeout(resolve,300));
        // 텍스트를 다시 원래대로 되돌려 정규화 텍스트가 외부 파일과 완전히 같아지게 함 (rev > savedRev 유지)
        Editor.setValue(original);
        await new Promise(resolve => setTimeout(resolve,250));
        await report({phase:'checkpoint_same_text'});
        await waitFor(() => !!d.conflict);
        $('#saveError button').click();
        await waitFor(() => $('#choiceDialog').open);
        $('#choiceDialog').close('keepMine');
        await waitFor(() => !d.conflict);
        const saving = Editing.save();
        await waitFor(() => $('#choiceDialog').open);                // "외부 변경을 덮어쓸까요?"
        $('#choiceDialog').close('yes');
        const savedOk = await saving;
        const barText = $('#statusbar').textContent || '';
        ok = savedOk && d.textInfo.encoding === 'UTF-8' && !d.textInfo.bom && d.textInfo.eol === 'LF'
          && barText.includes('UTF-8') && !barText.includes('BOM') && barText.includes('LF');
      } else if (test === 'dirty_delete_recreate') {
        // A6+ ②: Dirty 문서 삭제(Missing 배너) → 재생성 → Missing 해제 + 충돌 해결 + 저장 가능
        Editor.insertAtCursor('미저장 ');
        await new Promise(resolve => setTimeout(resolve,350));
        await report({phase:'checkpoint_delete'});
        await waitFor(() => state.missing === true);
        const sawMissingBanner = ($('#docBanners').textContent || '').includes('삭제되었거나');
        await report({phase:'checkpoint_recreate'});
        await waitFor(() => !state.missing && !!d.conflict);
        const bannerCleared = !($('#docBanners').textContent || '').includes('삭제되었거나');
        $('#saveError button').click();
        await waitFor(() => $('#choiceDialog').open);
        $('#choiceDialog').close('keepMine');
        await waitFor(() => !d.conflict);
        const saving = Editing.save();
        await waitFor(() => $('#choiceDialog').open);
        $('#choiceDialog').close('yes');
        const savedOk = await saving;
        ok = sawMissingBanner && bannerCleared && !state.missing && savedOk
          && $('#saveState').textContent === '저장됨'
          && Editor.getValue().includes('미저장 ');
      } else if (test === 'paste') {
        await Promise.all([Editing.pasteAtCursor(),Editing.pasteAtCursor()]);
        const links = Editor.getValue().match(/!\[이미지\]\(\.\/assets\/[^)]+\)/g) || [];
        ok = links.length === 2 && new Set(links).size === 2;
      } else throw Error('알 수 없는 시험');
      await report({test,ok,original,text:state.doc && Editing.value(state.doc),status:$('#status').textContent});
    } catch(e) { await report({test,ok:false,error:errText(e)}); }
  }
  async function editEntryCase() {
    LivePreview.setSession(true);
    await waitFor(() => $('#docBody table td'), '읽기 화면이 준비되지 않았습니다');
    for (const selector of ['#docBody > p[data-sourcepos]', '#docBody table td']) {
      $(selector).dispatchEvent(new MouseEvent('dblclick', {bubbles:true, button:0}));
      await Editing.exclusive(() => {});
      if (Editing.isEditing()) throw Error('본문을 더블클릭해 편집 모드가 열렸습니다');
    }
    $('#btnEdit').click();
    await waitFor(() => Editing.isEditing() && Editor.isCM(), '편집 버튼으로 라이브 프리뷰가 열리지 않았습니다');
    $('#btnRead').click();
    await waitFor(() => !Editing.isEditing(), '읽기 버튼으로 돌아오지 못했습니다');
    const mac = state.platform === 'macos';
    $('#content').dispatchEvent(new KeyboardEvent('keydown', {
      key:'e', bubbles:true, cancelable:true, metaKey:mac, ctrlKey:!mac,
    }));
    await waitFor(() => Editing.isEditing() && Editor.isCM(), '단축키로 라이브 프리뷰가 열리지 않았습니다');
  }

  // 읽기 화면에서 문단 블록과 표 셀을 더블클릭으로 고치고, Rust 렌더링 반영 뒤 저장한다(§3.3, §4.6).
  async function blockCase(d) {
    const dblclick = (target, at = null) => target.dispatchEvent(new MouseEvent('dblclick', {bubbles:true, button:0, ...at}));
    await waitFor(() => $('#docBody > p[data-sourcepos]'), '본문이 렌더링되지 않았습니다');
    dblclick($('#docBody > p[data-sourcepos]'));
    await waitFor(() => document.activeElement?.closest('.block-editor'), '블록 편집기가 열리지 않았습니다');
    // 좌표 없는 더블클릭은 블록 맨 앞에 커서를 둔다.
    document.execCommand('insertText', false, '블록 ');
    // 편집기는 DOM 입력을 비동기로 읽으므로 문서 버퍼에 들어올 때까지 기다린다.
    await waitFor(() => Editing.value(d).includes('블록 첫 문단'), '블록 입력이 문서 원문에 반영되지 않았습니다');
    const buffered = Editing.dirty(d) && $('#docBody > p[data-sourcepos]').hidden;
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
    // 다시 그리기를 기다리지 않고 바로 셀을 더블클릭해, 렌더링 뒤 같은 위치의 새 셀이 열리는지 확인한다.
    const cell = $('#docBody table').rows[1].cells[1];
    const box = cell.getBoundingClientRect();
    dblclick(cell, {clientX:box.left + box.width / 2, clientY:box.top + box.height / 2});
    await waitFor(() => $('.structured-value-input') && !d.needsPreview, `표 셀 입력란이 열리지 않았습니다 (원문 반영 ${buffered})`);
    const rendered = $('#docBody').textContent.includes('블록 첫 문단') && !cell.isConnected;
    const input = $('.structured-value-input');
    input.value = '2 | 3';
    input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
    await waitFor(() => !d.needsPreview && $('#docBody table').rows[1].cells[1].textContent === '2 | 3',
      '표 셀 수정 뒤 본문이 다시 렌더링되지 않았습니다');
    return buffered && rendered && await Editing.save() && !Editing.isEditing();
  }
  async function waitFor(condition, message = '선택 대화상자가 열리지 않았습니다') {
    for (let i=0;i<200;i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve,25));
    }
    throw Error(message);
  }
  return {run};
})();
