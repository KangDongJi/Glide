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
        ok = await saved && d.savedRev < d.rev && $('#docTitle').textContent.startsWith('●') && Editor.getValue().includes('추가 입력');
      } else if (test === 'switch') {
        Editor.insertAtCursor('첫 편집');
        const text = Editor.getValue();
        const result = await invoke('save_doc',{docId:d.docId,rev:d.rev,text,baseHash:d.diskHash});
        // A 응답의 UI 전달을 보류한 채 실제 전환 확인을 거친다.
        const opening = openInRoot('B.md');
        await waitFor(() => $('#choiceDialog').open);
        $('#choiceDialog').close('discard');
        await opening;
        const b = state.doc;
        Editor.insertAtCursor('B 편집');
        Editing.applySaved(d,result,text);
        ok = b !== d && b.name === 'B.md' && b.savedRev === 0 && $('#docTitle').textContent.startsWith('●') && Editor.getValue().includes('B 편집');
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
        $('#btnConflict').click();
        await waitFor(() => $('#choiceDialog').open);
        $('#choiceDialog').close('keepMine');
        await waitFor(() => !d.conflict);
        const kept = {...d.textInfo};
        const saving = Editing.save();
        await waitFor(() => $('#choiceDialog').open);                // "외부 변경을 덮어쓸까요?"
        $('#choiceDialog').close('yes');
        ok = await saving && kept.encoding === 'UTF-8' && kept.eol === 'LF' && !kept.readOnly;
      } else if (test === 'paste') {
        await Promise.all([Editing.pasteAtCursor(),Editing.pasteAtCursor()]);
        const links = Editor.getValue().match(/!\[이미지\]\(\.\/assets\/[^)]+\)/g) || [];
        ok = links.length === 2 && new Set(links).size === 2;
      } else throw Error('알 수 없는 시험');
      await report({test,ok,original,text:state.doc && Editing.value(state.doc),status:$('#status').textContent});
    } catch(e) { await report({test,ok:false,error:errText(e)}); }
  }
  async function waitFor(condition) {
    for (let i=0;i<200;i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve,25));
    }
    throw Error('선택 대화상자가 열리지 않았습니다');
  }
  return {run};
})();
