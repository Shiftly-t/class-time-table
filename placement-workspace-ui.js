import { placementWorkspaceAvailable } from './placement-workspace-contract.js';
import { mountPlacementPreview } from './placement-timetable-preview.js';

const nat = n => Number.isSafeInteger(n) && n >= 0;
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const id = s => typeof s === 'string' && /^[\w-]{1,150}$/.test(s);
const ensure = v => { if (!v) throw Error('配置データの形式またはリビジョンが一致しません。再読み込みしてください。'); };
const summaryOk = s => s && ['desired','assigned','missing'].every(k=>nat(s[k])) && s.desired===s.assigned+s.missing;
const rowOk = (r,c) => r && id(r.studentId) && id(r.teacherUid) &&
  typeof r.slotId==='string' && r.slotId.startsWith(c+'__') &&
  /^\d{4}-\d{2}-\d{2}__(?:[0-9]|1[01])$/.test(r.slotId.slice(c.length+2)) &&
  typeof r.subject==='string' && r.subject.length>0 && r.subject.length<=80;
const rowsOk = (rows,c) => Array.isArray(rows) && rows.length<=6000 && rows.every(r=>rowOk(r,c));
export const assignmentKey=r=>JSON.stringify([r.studentId,r.slotId,r.teacherUid,r.subject]);
const exactRow=r=>({studentId:r.studentId,slotId:r.slotId,teacherUid:r.teacherUid,subject:r.subject});
const contains=(rows,r)=>rows.some(a=>assignmentKey(a)===assignmentKey(r));
export function validateEditInput(v,s){
  ensure(v?.sourceRevision===s.sourceRevision && v.raw?.courseId===s.courseId &&
    Array.isArray(v.raw.students) && v.raw.students.length<=500 &&
    v.raw.students.every(x=>id(x.studentId)&&Array.isArray(x.candidateSlotIds)&&
      Array.isArray(x.subjectCounts)&&x.subjectCounts.every(q=>typeof q.subject==='string'&&q.subject.length>0&&nat(q.count)&&q.count>0)) &&
    new Set(v.raw.students.map(x=>x.studentId)).size===v.raw.students.length);
  return v.raw.students;
}
export function editBatch(view,remove,add){
  const d=view?.detail,s=view?.state;
  ensure(s?.draft?.state==='draft'&&s.draft.revisionMatches&&d&&Array.isArray(remove)&&Array.isArray(add)&&
    remove.length+add.length>0&&remove.length+add.length<=100&&rowsOk(remove,s.courseId)&&rowsOk(add,s.courseId));
  ensure(new Set(remove.map(assignmentKey)).size===remove.length&&new Set(add.map(assignmentKey)).size===add.length&&
    remove.every(r=>contains(d.rows,r)&&!contains(d.fixed,r)&&!contains(d.manualLocks,r))&&
    add.every(r=>!contains(d.rows,r)&&!contains(remove,r)));
  return {remove:remove.map(exactRow),add:add.map(exactRow)};
}
export function validateWorkspaceState(s,c) {
  ensure(s?.status==='OFFLINE_WORKSPACE_STATE' && s.courseId===c && nat(s.sourceRevision));
  const d=s.draft, p=s.comparison;
  ensure(d===null || (d && ['draft','published'].includes(d.state) && nat(d.revision) && d.revision>0 &&
    nat(d.sourceRevision) && d.sourceRevision<=s.sourceRevision && d.revisionMatches===(d.sourceRevision===s.sourceRevision)));
  ensure(p===null || (p && d===null && hex(p.comparisonId) && nat(p.sourceRevision) &&
    p.sourceRevision<=s.sourceRevision && p.revisionMatches===(p.sourceRevision===s.sourceRevision)));
  return s;
}
export function validateComparisonView(v,s) {
  ensure(v?.status==='OFFLINE_COMPARISON_VIEW' && v.published===false && v.courseId===s.courseId &&
    v.sourceRevision===s.sourceRevision && v.comparisonId===s.comparison?.comparisonId &&
    Array.isArray(v.plans) && v.plans.length>0 && v.plans.length<=5 &&
    v.plans.every(p=>hex(p?.planId) && summaryOk(p.summary) && rowsOk(p.rows,s.courseId) &&
    p.rows.length===p.summary.assigned) && new Set(v.plans.map(p=>p.planId)).size===v.plans.length);
  return v;
}
export function validateDraftView(v,s) {
  ensure(v?.status==='OFFLINE_DRAFT_VIEW' && v.published===false && v.courseId===s.courseId &&
    v.sourceRevision===s.sourceRevision && v.draftRevision===s.draft?.revision &&
    summaryOk(v.summary) && rowsOk(v.rows,s.courseId) && v.rows.length===v.summary.assigned &&
    rowsOk(v.fixed,s.courseId) && rowsOk(v.manualLocks,s.courseId) && Array.isArray(v.warnings));
  return v;
}
export function createPlacementWorkspace({api,courseId,isCurrent}) {
  let view=null;
  const previewPreferences={};
  const live=()=>ensure(isCurrent());
  async function refresh() {
    view=null; live();
    const state=validateWorkspaceState(await api('placementStateCandidate',{courseId}),courseId); live();
    let detail=null, students=[];
    const base={courseId,expectedSourceRevision:state.sourceRevision};
    if(state.draft?.state==='draft' && state.draft.revisionMatches) {
      detail=validateDraftView(await api('placementDraftViewCandidate',{...base,expectedDraftRevision:state.draft.revision}),state);
      live(); students=validateEditInput(await api('placementInputCandidate',{courseId}),state);
    } else if(state.comparison?.revisionMatches) {
      detail=validateComparisonView(await api('placementComparisonViewCandidate',{...base,comparisonId:state.comparison.comparisonId}),state);
    }
    live(); view={state,detail,students}; return view;
  }
  async function mutate(action,fields) {
    live(); view=null; await api(action,{courseId,...fields}); live(); return refresh();
  }
  function draftFields(){
    const s=view?.state;ensure(s?.draft?.state==='draft'&&s.draft.revisionMatches&&view.detail);
    return {expectedSourceRevision:s.sourceRevision,expectedDraftRevision:s.draft.revision};
  }
  return {get view(){return view;},previewPreferences,refresh,
    async edit(remove,add){
      const fields=draftFields(),batch=editBatch(view,remove,add);
      return mutate('placementEditCandidate',{...fields,...batch});
    },
    async lock(row,locked){
      const fields=draftFields(),d=view.detail;
      ensure(rowOk(row,courseId)&&contains(d.rows,row)&&!contains(d.fixed,row)&&typeof locked==='boolean'&&
        contains(d.manualLocks,row)!==locked);
      return mutate('placementLocksCandidate',{...fields,lock:locked?[exactRow(row)]:[],unlock:locked?[]:[exactRow(row)]});
    },
    async reoptimize(studentIds,mode){
      const fields=draftFields(),known=new Set(view.students.map(x=>x.studentId));
      ensure(['fill','rearrange'].includes(mode)&&Array.isArray(studentIds)&&studentIds.length>0&&studentIds.length<=500&&
        new Set(studentIds).size===studentIds.length&&studentIds.every(x=>known.has(x)));
      return mutate('placementReoptimizeCandidate',{...fields,studentIds,mode});
    },
    async rebind(){
      const s=view?.state;ensure(s?.draft?.state==='draft'&&!s.draft.revisionMatches);
      return mutate('placementRebindCandidate',{expectedSourceRevision:s.sourceRevision,expectedDraftRevision:s.draft.revision,
        expectedStoredSourceRevision:s.draft.sourceRevision,confirmUnchangedSnapshot:true});
    },
    async compare(){
      const s=view?.state; ensure(s && s.draft===null);
      return mutate('placementCompareCandidate',{expectedSourceRevision:s.sourceRevision,expectedDraftRevision:0});
    },
    async select(planId){
      const s=view?.state; ensure(s && !s.draft && s.comparison?.revisionMatches &&
        view.detail?.plans?.some(p=>p.planId===planId));
      return mutate('placementSelectCandidate',{expectedSourceRevision:s.sourceRevision,expectedDraftRevision:0,
        comparisonId:s.comparison.comparisonId,planId});
    }
  };
}
function element(doc,tag,text,cls) {
  const n=doc.createElement(tag);
  if(text!==undefined)n.textContent=String(text);
  if(cls)n.className=cls;
  return n;
}
export function mountPlacementWorkspace(root,{access,controller,guarded,course,roster=[],teachers=[],slots=[],blocked=false}) {
  if(!placementWorkspaceAvailable(access)) return null;
  const doc=root.ownerDocument, panel=element(doc,'section',undefined,'panel');
  panel.id='placementWorkspace';
  const add=(tag,text,cls)=>{const n=element(doc,tag,text,cls);panel.append(n);return n;};
  const actions=(label,fn,parent=panel)=>{
    const b=element(doc,'button',label,'secondary');b.type='button';b.disabled=blocked;
    b.addEventListener('click',()=>guarded(label,fn));parent.append(b);return b;
  };
  add('h2','自動配置・下書き');
  add('p','希望日時・科目・勤務条件から配置案を作成します。採用しても保護者には公開されません。','muted');
  actions('配置状況を読み込む',()=>controller.refresh());
  const view=controller.view;
  if(!view){add('p','最新の配置状況を読み込んでください。','muted');return panel;}
  const {state:s,detail:d}=view;
  const names=new Map(roster.map(x=>[x.id,x.name])), teacherNames=new Map(teachers.map(x=>[x.id,x.name]));
  const slotNames=new Map(slots.map(x=>[x.id,x.date+' '+x.start+'〜'+x.end]));
  const totals=p=>'配置 '+p.summary.assigned+' / '+p.summary.desired+' コマ ・ 未配置 '+p.summary.missing+' コマ';
  const rate=p=>nat(p.score?.regularMatches)&&nat(p.score?.regularEvaluated)&&p.score.regularEvaluated>0&&p.score.regularMatches<=p.score.regularEvaluated
    ? '通常担当一致 '+Math.round(p.score.regularMatches/p.score.regularEvaluated*100)+'%（'+p.score.regularMatches+'/'+p.score.regularEvaluated+'）'
    : '通常担当一致率：対象なし';
  function showRows(parent,rows){
    const box=element(doc,'details');box.append(element(doc,'summary','配置明細・一覧（'+rows.length+'件）'));
    const list=element(doc,'ul');let offset=0;
    const next=element(doc,'button','次の50件','secondary');next.type='button';next.disabled=blocked;
    const draw=()=>{for(const r of rows.slice(offset,offset+50)){
      const slot=slotNames.get(r.slotId)||r.slotId;
      list.append(element(doc,'li',slot+' ｜ '+(names.get(r.studentId)||r.studentId)+' ｜ '+(teacherNames.get(r.teacherUid)||r.teacherUid)+' ｜ '+r.subject));
    }offset+=50;next.hidden=offset>=rows.length;};
    next.addEventListener('click',draw);draw();box.append(list,next);parent.append(box);
  }
  function showTimetable(parent,rows,key,editing=null){
    const details=element(doc,'details');details.append(element(doc,'summary','時間割で確認'));
    const prefs=controller.previewPreferences[key]||={date:course?.startDate,mode:'day'};
    details.open=prefs.open===true||(prefs.open===undefined&&!!editing);
    const build=()=>{prefs.open=details.open;if(details.open&&details.children.length===1)
      details.append(mountPlacementPreview(doc,{course,courseId:s.courseId,rows,roster,teachers,slots,preferences:prefs,blocked,editing}));};
    details.addEventListener('toggle',build);build();parent.append(details);
  }
  if(s.draft?.state==='published'){add('p','公開済みです。新規配置案は作成できません。');return panel;}
  if(s.draft && !s.draft.revisionMatches){add('p','元データが更新されています。下書きの編集は停止しています。','muted');actions('条件が同じ場合のみ下書きを復旧',()=>controller.rebind());return panel;}
  if(s.draft){
    add('h3','保存済み下書き');add('p',totals(d));add('p',rate(d));add('p','定員警告 '+d.warnings.length+'件 ・ 固定 '+(d.fixed.length+d.manualLocks.length)+'件');
    if(d.warnings.length)add('p','講師の担当人数が通常上限を超えています。正式公開前に承認が必要です。','editor-warning');
    const editing={fixed:d.fixed,manualLocks:d.manualLocks,students:view.students,
      move:(old,next)=>guarded('授業移動',()=>controller.edit([old],[next])),
      add:row=>guarded('授業追加',()=>controller.edit([],[row])),
      remove:row=>guarded('授業削除',()=>controller.edit([row],[])),
      lock:(row,value)=>guarded(value?'授業固定':'固定解除',()=>controller.lock(row,value))};
    showTimetable(panel,d.rows,'draft',editing);showRows(panel,d.rows);
    const partial=element(doc,'details');partial.append(element(doc,'summary','部分再最適化'));
    partial.append(element(doc,'p','対象生徒を選択してください。固定済み授業は保持し、選択していない生徒の配置は維持します。','muted'));
    const chosen=new Set(), list=element(doc,'div',undefined,'placement-student-picker');
    for(const st of view.students){
      const label=element(doc,'label'),check=element(doc,'input');check.type='checkbox';check.disabled=blocked;
      check.addEventListener('change',()=>{if(check.checked)chosen.add(st.studentId);else chosen.delete(st.studentId);sync();});
      const assigned=d.rows.filter(r=>r.studentId===st.studentId).length;
      label.append(check,element(doc,'span',(names.get(st.studentId)||st.studentId)+'（配置 '+assigned+'/'+st.desiredCount+'）'));list.append(label);
    }
    partial.append(list);
    const mode=element(doc,'select');mode.setAttribute('aria-label','再最適化方式');mode.disabled=blocked;
    for(const [value,label] of [['fill','未配置だけ補充'],['rearrange','対象生徒の配置を組み直す']]){
      const opt=element(doc,'option',label);opt.value=value;mode.append(opt);
    }
    partial.append(mode);
    const run=actions('選択した生徒を再最適化',()=>controller.reoptimize([...chosen],mode.value),partial);
    function sync(){run.disabled=blocked||chosen.size===0;}sync();
    panel.append(partial);add('p','編集内容は下書きに保存されます。正式公開は未接続です。','muted');return panel;
  }
  actions(s.comparison?'配置案を再作成する':'自動配置案を作成する',()=>controller.compare());
  if(s.comparison && !s.comparison.revisionMatches){add('p','以前の比較案は古くなっています。再作成してください。','muted');return panel;}
  if(d?.plans){
    add('h3','配置案の比較');
    d.plans.forEach((p,i)=>{
      const card=element(doc,'section',undefined,'panel');
      card.append(element(doc,'h3','案 '+(i+1)+(i===0?'（推奨）':'')),element(doc,'p',totals(p)),element(doc,'p',rate(p),'muted'));
      showTimetable(card,p.rows,p.planId);showRows(card,p.rows);actions('案 '+(i+1)+' を下書きに採用',()=>controller.select(p.planId),card);panel.append(card);
    });
  }
  return panel;
}
