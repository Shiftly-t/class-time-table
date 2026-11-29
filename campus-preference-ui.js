import { placementWorkspaceAvailable, quotaKey, placementMutationResult } from './placement-workspace-contract.js';
import { readPublicPreference } from './booking-public-response.js';
const nat=n=>Number.isSafeInteger(n)&&n>=0;
const id=s=>typeof s==='string'&&/^[\w-]{1,150}$/.test(s);
const ensure=v=>{if(!v)throw Error('申し込み内容または保存条件を確認してください。');};
export function parseCampusView(v,courseId,studentId){
  ensure(v?.status==='OFFLINE_CAMPUS_PREFERENCE'&&v.published===false&&v.courseId===courseId&&v.studentId===studentId&&
    nat(v.sourceRevision)&&nat(v.subjectRevision));
  const preference=readPublicPreference({mode:'flexible',preference:v.preference},courseId);
  const quotas=JSON.parse(quotaKey(v.subjectCounts)).map(([subject,count])=>({subject,count}));
  ensure(quotas.reduce((n,x)=>n+x.count,0)<=preference.desiredCount&&
    (v.subjectRevision>0||quotas.length===0)&&(preference.revision>0||v.subjectRevision===0));
  return {courseId,studentId,sourceRevision:v.sourceRevision,subjectRevision:v.subjectRevision,preference,subjectCounts:quotas};
}
export function campusPayload(view,values){
  ensure(view&&id(view.courseId)&&id(view.studentId)&&['submitted','declined'].includes(values.status)&&
    typeof values.remarks==='string'&&values.remarks.length<=1000);
  const p=readPublicPreference({mode:'flexible',preference:{status:values.status,revision:view.preference.revision+1,
    candidateSlotIds:values.candidateSlotIds,desiredCount:values.desiredCount,remarks:values.remarks}},view.courseId);
  const subjectCounts=JSON.parse(quotaKey(values.subjectCounts)).map(([subject,count])=>({subject,count}));
  ensure(subjectCounts.reduce((n,x)=>n+x.count,0)<=p.desiredCount);
  return {courseId:view.courseId,studentId:view.studentId,expectedSourceRevision:view.sourceRevision,
    expectedPreferenceRevision:view.preference.revision,expectedSubjectRevision:view.subjectRevision,
    status:p.status,candidateSlotIds:[...p.candidateSlotIds].sort(),desiredCount:p.desiredCount,remarks:p.remarks.trim(),subjectCounts};
}
export function createCampusController({api,courseId,isCurrent}){
  let view=null,studentId='';
  const live=()=>ensure(isCurrent());
  return {get view(){return view;},get studentId(){return studentId;},clear(){view=null;studentId='';},
    async load(s){live();ensure(id(s));view=null;studentId=s;
      const r=await api('placementPreferenceViewCandidate',{courseId,studentId:s});live();ensure(studentId===s);
      view=parseCampusView(r,courseId,s);return view;},
    async save(values){live();const payload=campusPayload(view,values);view=null;
      const r=await api('placementPreferenceSaveCandidate',payload);live();
      ensure(placementMutationResult(r,{action:'placementPreferenceSaveCandidate',...payload})===true);
      view=parseCampusView(r,courseId,payload.studentId);return view;}
  };
}
const el=(d,t,s,cls)=>{const x=d.createElement(t);if(s!==undefined)x.textContent=String(s);if(cls)x.className=cls;return x;};
export function mountCampusPreference(root,{access,controller,guarded,roster,slots,onSaved,blocked}){
  if(!placementWorkspaceAvailable(access))return null;
  const doc=root.ownerDocument,panel=el(doc,'section',undefined,'panel campus-preference');
  panel.id='campusPreference';panel.append(el(doc,'h2','申し込み内容の代理修正'),
    el(doc,'p','保護者から連絡を受けた場合に使用します。配置下書きがある場合・公開済みの場合は変更できません。','muted'));
  const student=el(doc,'select');student.setAttribute('aria-label','代理修正する生徒');
  const opt=(select,value,label)=>{const n=el(doc,'option',label);n.value=value;select.append(n);};
  opt(student,'','生徒を選択');for(const st of roster)opt(student,st.id,st.name);
  student.value=controller.studentId;student.disabled=blocked;
  const load=el(doc,'button','申し込みを読み込む','secondary');load.type='button';load.disabled=blocked||!student.value;
  student.addEventListener('change',()=>{controller.clear();load.disabled=blocked||!student.value;panel.querySelector('form')?.remove();});
  load.addEventListener('click',()=>guarded('申し込み取得',()=>controller.load(student.value)));
  const row=el(doc,'div',undefined,'actions');row.append(student,load);panel.append(row);
  const v=controller.view;if(!v||v.studentId!==student.value)return panel;
  const p=v.preference,form=el(doc,'form');
  form.append(el(doc,'p','現在の回答：'+({unanswered:'未回答',submitted:'参加・提出済み',declined:'不参加'}[p.status])));
  const label=(title,input)=>{const l=el(doc,'label',title,'field');l.append(input);form.append(l);};
  const status=el(doc,'select');opt(status,'submitted','参加');opt(status,'declined','不参加');status.value=p.status==='declined'?'declined':'submitted';status.disabled=blocked;label('参加区分',status);
  const choices=el(doc,'div'),selected=new Set(p.candidateSlotIds),byDate=new Map(),known=new Set();
  for(const s of slots){if(!id(s.id)||known.has(s.id))continue;known.add(s.id);if(!byDate.has(s.date))byDate.set(s.date,[]);byDate.get(s.date).push(s);}
  const boxes=[];
  for(const [date,items] of byDate){const day=el(doc,'section',undefined,'slotday'),grid=el(doc,'div',undefined,'slotgrid');day.append(el(doc,'div',date,'daytitle'));
    for(const s of items){const l=el(doc,'label',undefined,'slot'),cb=el(doc,'input');cb.type='checkbox';cb.value=s.id;cb.checked=selected.has(s.id);
      const unavailable=s.disabled===true||!Number.isSafeInteger(s.remaining)||s.remaining<1;
      boxes.push({cb,unavailable});l.append(cb,el(doc,'strong',s.start+'〜'+s.end),el(doc,'small',unavailable?'現在選択不可':'選択可能'));grid.append(l);}
    day.append(grid);choices.append(day);}
  for(const k of selected)if(!known.has(k)){const l=el(doc,'label',undefined,'field'),cb=el(doc,'input');cb.type='checkbox';cb.value=k;cb.checked=true;boxes.push({cb,unavailable:true});l.append(cb,el(doc,'span',k+'（現在の枠情報なし・解除してください）'));choices.append(l);}
  form.append(el(doc,'h3','受講可能日時'),choices);
  const count=el(doc,'input');count.type='number';count.min='1';count.max='200';count.step='1';count.value=p.desiredCount||'';label('希望受講コマ数',count);
  const quota=el(doc,'textarea');quota.rows=4;quota.placeholder='数学:2\n英語:3';quota.value=v.subjectCounts.map(q=>q.subject+':'+q.count).join('\n');label('科目別希望数（1行につき 科目:コマ数、未設定は空欄）',quota);
  const remarks=el(doc,'textarea');remarks.maxLength=1000;remarks.value=p.remarks;remarks.disabled=blocked;label('備考',remarks);
  const save=el(doc,'button','代理修正内容を保存する','primary');save.type='submit';save.disabled=blocked;form.append(save);
  const note=el(doc,'p',undefined,'muted');note.setAttribute('role','status');form.append(note);
  function sync(){const decline=status.value==='declined';count.disabled=quota.disabled=blocked||decline;for(const {cb,unavailable} of boxes)cb.disabled=blocked||decline||(unavailable&&!cb.checked);
    note.textContent=decline?'不参加として保存すると希望日時と科目別希望数は空になります。':boxes.filter(x=>x.cb.checked).length+'候補選択中';}
  status.addEventListener('change',sync);choices.addEventListener('change',sync);sync();
  form.addEventListener('submit',event=>{event.preventDefault();if(blocked)return;
    try{const decline=status.value==='declined';ensure(decline||!boxes.some(x=>x.cb.checked&&x.unavailable));
      const subjectCounts=decline?[]:quota.value.split(/\r?\n/).filter(x=>x.trim()).map(line=>{const m=/^(.+?)[:：]([0-9]+)$/.exec(line.trim());ensure(m);return {subject:m[1].trim(),count:Number(m[2])};});
      const values={status:status.value,candidateSlotIds:decline?[]:boxes.filter(x=>x.cb.checked).map(x=>x.cb.value),desiredCount:decline?0:Number(count.value),remarks:remarks.value,subjectCounts};
      campusPayload(v,values);
      if(!doc.defaultView.confirm('保護者から連絡を受けた内容で申し込みを更新しますか？'))return;
      guarded('代理修正保存',async()=>{await controller.save(values);await onSaved();});
    }catch(e){note.textContent=e.message+' 利用できない枠は解除し、科目別希望数と合計を確認してください。';}
  });panel.append(form);return panel;
}
