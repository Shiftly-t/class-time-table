// Administrator-only seasonal teaching eligibility, inside the existing teacher management page.
const basic = ['国語','数学・算数','英語','理科','社会'];
export function readTeacherSubjectProfile(value, uid) {
  const p = value?.setting;
  if (value?.teacherUid !== uid || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
    typeof value.configured !== 'boolean' || value.configured !== (value.revision > 0) ||
    !p || !['all','custom','none'].includes(p.mode) || !Array.isArray(p.subjects) ||
    p.subjects.length > 50 || p.subjects.some(x => typeof x !== 'string' || !x.trim() || x.length > 80 || /[\x00-\x1f\x7f]/u.test(x)) ||
    new Set(p.subjects).size !== p.subjects.length || (p.mode === 'custom') !== (p.subjects.length > 0) ||
    (!value.configured && p.mode !== 'all')) throw Error('担当可能科目の応答が不正です。');
  return {revision:value.revision,configured:value.configured,setting:{mode:p.mode,subjects:[...p.subjects]}};
}
export function installTeacherSubjectSettings({root,transport,isAdmin}) {
  root.innerHTML = '<h3>各講師の担当可能科目</h3><p class="muted">講師ごとに担当できる科目を設定します。未設定の講師は全科目担当可能です。設定は講師単位で保持され、自動配置時に参照されます。通常勤務時間の設定には影響しません。</p>' +
    '<label>対象講師<select id="subjectTeacherSelect"></select></label><div class="teacher-work-buttons"><button type="button" id="subjectLoad">設定を読み込む</button><button type="button" id="subjectCheck" hidden>送信結果を確認</button></div><p id="subjectStatus" role="status"></p>' +
    '<form id="subjectSettingsForm" hidden><p id="subjectProfileStatus"></p><label>担当範囲<select name="subjectMode"><option value="all">全科目担当可能</option><option value="custom">担当可能科目を指定</option><option value="none">自動配置の対象外</option></select></label>' +
    '<fieldset id="subjectChoices" hidden disabled><legend>担当可能科目</legend>' + basic.map(x=>'<label><input type="checkbox" name="basicSubject" value="'+x+'"> '+x+'</label>').join('') +
    '<label>その他の科目（1行に1科目）<textarea name="extraSubjects" maxlength="4050"></textarea></label></fieldset><button type="submit" class="primary">担当可能科目を保存</button></form>';
  const $ = id=>root.querySelector('#'+id), select=$('subjectTeacherSelect'), form=$('subjectSettingsForm'),
    mode=form.elements.subjectMode, choices=$('subjectChoices'), status=$('subjectStatus');
  let profile=null, busy=false, dirty=false, generation=0, listKey='', blocked=false;
  const pending=()=>Boolean(transport?.hasPending());
  function controls() {
    select.disabled=busy||pending()||!select.options.length||blocked;
    $('subjectLoad').disabled=select.disabled||!transport;
    $('subjectCheck').hidden=!pending();
    $('subjectCheck').disabled=busy||blocked;
    form.hidden=!profile;
    mode.disabled=busy||pending()||blocked;
    choices.hidden=mode.value!=='custom';
    choices.disabled=choices.hidden||busy||pending()||blocked;
    form.querySelector('button[type=submit]').disabled=busy||pending()||blocked;
  }
  function fill(p) {
    profile=p; dirty=false; mode.value=p.setting.mode;
    for(const input of form.querySelectorAll('[name=basicSubject]')) input.checked=p.setting.subjects.includes(input.value);
    form.elements.extraSubjects.value=p.setting.subjects.filter(x=>!basic.includes(x)).join('\n');
    $('subjectProfileStatus').textContent=p.configured?'設定済み':'未設定（初期状態）';
    controls();
  }
  function clearProfile(){profile=null;dirty=false;form.reset();$('subjectProfileStatus').textContent='';controls();}
  function refresh(teachers,disabled=false) {
    blocked=disabled;
    if(!isAdmin()){reset();return;}
    const key=JSON.stringify(teachers.map(t=>[t.id,t.name]));
    if(key!==listKey){
      const old=select.value;
      select.replaceChildren();
      for(const t of teachers){const o=document.createElement('option');o.value=t.id;o.textContent=t.name||t.id;select.append(o);}
      if(teachers.some(t=>t.id===old))select.value=old;
      else {generation++;busy=false;clearProfile();}
      listKey=key;
    }
    controls();
  }
  function discard(){generation++;busy=false;clearProfile();status.textContent='';}
  function reset(){discard();transport?.reset();select.replaceChildren();listKey='';controls();}
  async function perform(fn) {
    if(busy||blocked||!isAdmin()||!transport||!select.value)return;
    const seq=generation,uid=select.value;busy=true;controls();
    const current=()=>seq===generation&&isAdmin()&&uid===select.value;
    try{await fn(uid,current);}catch(e){
      if(current())status.textContent=pending()?'送信結果が未確認です。「送信結果を確認」を使用してください。':String(e?.message||'設定を取得できません。').slice(0,200);
    }finally{if(current()){busy=false;controls();}}
  }
  async function load(uid,current) {
    const caps=(await transport.call({action:'capabilities'}))?.data;
    if(!current())return;
    if(caps?.teacherSubjectSettingsEnabled!==true){
      status.textContent='準備中：担当可能科目の設定APIはまだ有効になっていません。';return;
    }
    const p=readTeacherSubjectProfile((await transport.call({action:'teacherSubjectView',teacherUid:uid}))?.data,uid);
    if(current()){fill(p);status.textContent='設定を読み込みました。';}
  }
  select.addEventListener('change',()=>{
    if(dirty&&!confirm('未保存の担当可能科目を破棄しますか？')){
      select.value=profile.uid;return;
    }
    discard();
  });
  $('subjectLoad').addEventListener('click',()=>{
    if(dirty&&!confirm('未保存の担当可能科目を破棄しますか？'))return;
    clearProfile();void perform(async(uid,current)=>{await load(uid,current);if(current()&&profile)profile.uid=uid;});
  });
  form.addEventListener('input',()=>{if(profile){dirty=true;controls();}});
  form.addEventListener('change',()=>{if(profile){dirty=true;controls();}});
  form.addEventListener('submit',e=>{
    e.preventDefault();
    if(!profile||busy||pending()||blocked||profile.uid!==select.value)return;
    const f=new FormData(form),m=mode.value,subjects=m==='custom'?[...new Set([...f.getAll('basicSubject'),...String(f.get('extraSubjects')||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean)])]:[];
    if(!['all','custom','none'].includes(m)||(m==='custom'&&!subjects.length)||subjects.length>50||subjects.some(x=>x.length>80)){status.textContent='担当可能科目を1〜50件、各80文字以内で指定してください。';return;}
    const revision=profile.revision;
    void perform(async(uid,current)=>{
      const response=(await transport.call({action:'teacherSubjectSave',teacherUid:uid,expectedRevision:revision,setting:{mode:m,subjects}}))?.data;
      if(!current())return;
      const p=readTeacherSubjectProfile(response,uid);
      if(response.ok!==true||p.revision!==revision+1){clearProfile();throw Error('保存結果を確認できません。再読み込みしてください。');}
      fill(p);profile.uid=uid;status.textContent='担当可能科目を保存しました。';
    });
  });
  $('subjectCheck').addEventListener('click',()=>void perform(async(uid,current)=>{
    await transport.confirmPending();
    if(!current())return;
    clearProfile();await load(uid,current);if(current()&&profile){profile.uid=uid;status.textContent='保存結果を確認しました。';}
  }));
  return {refresh,discard,reset,isBusy:()=>busy,hasChanges:()=>dirty||pending()};
}
