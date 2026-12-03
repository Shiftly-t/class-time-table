import { placementWorkspaceAvailable, placementPublicationAvailable, placementMutationResult } from './placement-workspace-contract.js';
import { mountPlacementPreview } from './placement-timetable-preview.js';

const nat = n => Number.isSafeInteger(n) && n >= 0;
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const id = s => typeof s === 'string' && /^[\w-]{1,150}$/.test(s);
const ensure = v => { if (!v) throw Error('配置データの形式またはリビジョンが一致しません。再読み込みしてください。'); };
const summaryOk = s => s && ['desired','assigned','missing'].every(k=>nat(s[k])) && s.desired===s.assigned+s.missing;
const profileLabels = Object.freeze({student:'生徒優先',balanced:'バランス型',efficiency:'勤務効率優先'});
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
  if (Object.hasOwn(s,'provisional')) {
    const v=s.provisional;
    ensure(d===null && hex(v?.id) && v.sourceRevision===s.sourceRevision && nat(v.computedAtMs));
  }
  return s;
}
export function validateComparisonView(v,s) {
  ensure(v?.status==='OFFLINE_COMPARISON_VIEW' && v.published===false && v.courseId===s.courseId &&
    v.sourceRevision===s.sourceRevision && v.comparisonId===s.comparison?.comparisonId &&
    Array.isArray(v.plans) && v.plans.length>0 && v.plans.length<=5 &&
    v.plans.every(p=>hex(p?.planId) && summaryOk(p.summary) && rowsOk(p.rows,s.courseId) &&
    p.rows.length===p.summary.assigned) && new Set(v.plans.map(p=>p.planId)).size===v.plans.length);
  if (v.plans.some(p=>Object.hasOwn(p,'profile'))) {
    ensure(v.plans.length===3 && new Set(v.plans.map(p=>p.profile)).size===3 &&
      v.plans.some(p=>p.planId===v.recommendedPlanId) && v.plans.every(p=>{
        const w=p.workload;
        return Object.hasOwn(profileLabels,p.profile) && w?.profile===p.profile &&
          nat(p.score?.studentDays) && nat(w.teacherCount) && nat(w.newTeacherDays) && nat(w.extraSpanMinutes) &&
          Number.isSafeInteger(w.netSinglePeriodTeacherDays) && Number.isSafeInteger(w.netGapPeriods);
      }));
  }
  return v;
}
export function validateDraftView(v,s) {
  ensure(v?.status==='OFFLINE_DRAFT_VIEW' && v.published===false && v.courseId===s.courseId &&
    v.sourceRevision===s.sourceRevision && v.draftRevision===s.draft?.revision &&
    summaryOk(v.summary) && rowsOk(v.rows,s.courseId) && v.rows.length===v.summary.assigned &&
    rowsOk(v.fixed,s.courseId) && rowsOk(v.manualLocks,s.courseId) && Array.isArray(v.warnings));
  return v;
}
export function validateProvisionalView(v,s) {
  ensure(v?.status==='OFFLINE_PROVISIONAL_VIEW' && v.published===false && s.draft===null &&
    v.courseId===s.courseId && v.sourceRevision===s.sourceRevision && v.provisionalId===s.provisional?.id &&
    summaryOk(v.summary) && rowsOk(v.rows,s.courseId) && v.rows.length>0 && v.rows.length===v.summary.assigned);
  return v;
}
// Preview and confirmation are read-only. Neither may be treated as a publication receipt.
const sameRows=(a,b,c)=>rowsOk(a,c)&&rowsOk(b,c)&&a.length===b.length&&
  new Set(a.map(assignmentKey)).size===a.length&&a.every(r=>contains(b,r));
const timeOk=t=>typeof t==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t);
export function validatePublicationPreview(response,view,confirmed=false){
  const s=view?.state,d=view?.detail,p=response?.preview;
  ensure(s?.draft?.state==='draft'&&s.draft.revisionMatches&&d&&
    response?.status===(confirmed?'OFFLINE_PREVIEW_CONFIRMED':'OFFLINE_PUBLICATION_PREVIEW')&&response.published===false&&
    (!confirmed||response.ledgerApprovalIssued===false)&&p?.schemaVersion===1&&p.courseId===s.courseId&&
    p.sourceRevision===s.sourceRevision&&p.draftRevision===s.draft.revision&&hex(p.previewId)&&hex(p.snapshotDigest)&&
    summaryOk(p.summary)&&p.summary.desired===d.summary.desired&&p.summary.assigned===d.summary.assigned&&p.summary.missing===d.summary.missing&&
    sameRows(p.rows,d.rows,s.courseId)&&p.rows.length>0&&p.rows.every(r=>nat(r.index)&&r.index<=11&&
      r.slotId===s.courseId+'__'+r.date+'__'+r.index&&timeOk(r.start)&&timeOk(r.end)&&r.start<r.end)&&
    sameRows(p.fixed,d.fixed,s.courseId)&&sameRows(p.manualLocks,d.manualLocks,s.courseId));
  ensure(Array.isArray(p.capacityWarnings)&&p.capacityWarnings.length<=6000&&
    p.capacityWarnings.every(w=>w?.code==='TEACHER_CAPACITY'&&id(w.teacherUid)&&
      typeof w.slotId==='string'&&p.rows.some(r=>r.slotId===w.slotId&&r.teacherUid===w.teacherUid)&&nat(w.limit)&&w.limit>0&&nat(w.peak)&&w.peak>w.limit)&&
    new Set(p.capacityWarnings.map(w=>JSON.stringify([w.teacherUid,w.slotId]))).size===p.capacityWarnings.length&&
    Array.isArray(p.shortfalls)&&p.shortfalls.length<=500&&p.shortfalls.every(x=>id(x.studentId)&&nat(x.remaining)&&x.remaining>0&&
      nat(x.unknownSubjectCount)&&Array.isArray(x.subjects)&&x.subjects.length<=200&&
      x.subjects.every(q=>typeof q.subject==='string'&&q.subject.length>0&&q.subject.length<=80&&nat(q.remaining)&&q.remaining>0)&&
      new Set(x.subjects.map(q=>q.subject)).size===x.subjects.length&&
      x.unknownSubjectCount+x.subjects.reduce((a,q)=>a+q.remaining,0)===x.remaining)&&
    new Set(p.shortfalls.map(x=>x.studentId)).size===p.shortfalls.length&&
    p.shortfalls.reduce((a,x)=>a+x.remaining,0)===p.summary.missing&&
    Array.isArray(p.longDays)&&p.longDays.length<=6000&&p.longDays.every(x=>id(x.studentId)&&typeof x.date==='string'&&nat(x.count)&&x.count>2&&
      p.rows.filter(r=>r.studentId===x.studentId&&r.date===x.date).length===x.count)&&
    p.requires?.capacityOverride===(p.capacityWarnings.length>0)&&p.requires?.partialPlacement===(p.summary.missing>0));
  return p;
}
export function createPlacementWorkspace({api,courseId,isCurrent,canPublish=()=>false}) {
  let view=null, publicationReview=null;
  const previewPreferences={};
  const live=()=>ensure(isCurrent());
  async function refresh() {
    view=null; publicationReview=null; live();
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
    live(); view=null; publicationReview=null; await api(action,{courseId,...fields}); live(); return refresh();
  }
  function draftFields(){
    const s=view?.state;ensure(s?.draft?.state==='draft'&&s.draft.revisionMatches&&view.detail);
    return {expectedSourceRevision:s.sourceRevision,expectedDraftRevision:s.draft.revision};
  }
  return {get view(){return view;},get publicationReview(){return publicationReview;},previewPreferences,refresh,
    async previewPublication(){
      live();publicationReview=null;
      const fields=draftFields(),source=view;
      const p=validatePublicationPreview(await api('placementPreviewCandidate',{courseId,...fields}),source);
      live();ensure(view===source);publicationReview={preview:p,confirmed:false};return publicationReview;
    },
    async confirmPublication({capacityOverride,partialPlacement}){
      live();
      const existing=publicationReview,source=view,fields=draftFields();
      publicationReview=null;
      ensure(existing&&!existing.confirmed&&typeof capacityOverride==='boolean'&&typeof partialPlacement==='boolean'&&
        capacityOverride===existing.preview.requires.capacityOverride&&partialPlacement===existing.preview.requires.partialPlacement);
      const response=await api('placementConfirmPreviewCandidate',{courseId,...fields,previewId:existing.preview.previewId,
        acceptCapacityOverride:capacityOverride,acceptPartialPlacement:partialPlacement});
      const p=validatePublicationPreview(response,source,true);
      live();ensure(view===source&&p.previewId===existing.preview.previewId&&
        response.confirmed?.capacityOverride===capacityOverride&&response.confirmed?.partialPlacement===partialPlacement);
      publicationReview={preview:p,confirmed:true};return publicationReview;
    },
    async publish(){
      live();ensure(canPublish()===true);
      const current=publicationReview,fields=draftFields();
      ensure(current?.confirmed===true&&current.preview.sourceRevision===fields.expectedSourceRevision&&
        current.preview.draftRevision===fields.expectedDraftRevision);
      const p=current.preview;
      const payload={courseId,...fields,previewId:p.previewId,acceptCapacityOverride:p.requires.capacityOverride,
        acceptPartialPlacement:p.requires.partialPlacement};
      view=null;publicationReview=null;
      const receipt=await api('placementPublishCandidate',payload);
      live();
      // Transport has already verified the exact generated requestId.
      ensure(placementMutationResult(receipt,{action:'placementPublishCandidate',...payload,requestId:receipt?.requestId})===true&&receipt.count===p.rows.length);
      const next=await refresh();
      ensure(next.state.draft?.state==='published'&&next.state.draft.revision>=receipt.draftRevision&&next.state.sourceRevision>=receipt.sourceRevision);
      return receipt;
    },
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
    async compare(replaceComparisonId){
      const s=view?.state; ensure(s && s.draft===null && replaceComparisonId===s.comparison?.comparisonId);
      return mutate('placementCompareCandidate',{expectedSourceRevision:s.sourceRevision,expectedDraftRevision:0,
        ...(replaceComparisonId?{replaceComparisonId}:{})});
    },
    async select(planId){
      const s=view?.state; ensure(s && !s.draft && s.comparison?.revisionMatches &&
        view.detail?.plans?.some(p=>p.planId===planId));
      return mutate('placementSelectCandidate',{expectedSourceRevision:s.sourceRevision,expectedDraftRevision:0,
        comparisonId:s.comparison.comparisonId,planId});
    },
    async adoptProvisional(expectedProvisionalId){
      const s=view?.state;
      ensure(s && !s.draft && hex(expectedProvisionalId) && s.provisional?.id===expectedProvisionalId);
      return mutate('placementAdoptProvisionalCandidate',{expectedSourceRevision:s.sourceRevision,
        expectedDraftRevision:0,expectedProvisionalId});
    },
    async previewProvisional(expectedProvisionalId){
      live();
      const source=view,s=source?.state;
      ensure(s && !s.draft && hex(expectedProvisionalId) && s.provisional?.id===expectedProvisionalId);
      delete source.provisionalDetail;
      const result=validateProvisionalView(await api('placementProvisionalViewCandidate',{
        courseId,expectedSourceRevision:s.sourceRevision,expectedProvisionalId,
      }),s);
      live();
      ensure(view===source);
      source.provisionalDetail=result;
      return result;
    }
  };
}
function element(doc,tag,text,cls) {
  const n=doc.createElement(tag);
  if(text!==undefined)n.textContent=String(text);
  if(cls)n.className=cls;
  return n;
}
export function mountPlacementWorkspace(root,{access,controller,guarded,course,roster=[],teachers=[],slots=[],blocked=false,onPublished=async()=>{}}) {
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
    const layout=element(doc,'div',undefined,'booking-placement-grid');
    const left=element(doc,'aside',undefined,'panel booking-placement-side');
    const center=element(doc,'div',undefined,'booking-placement-main');
    const right=element(doc,'aside',undefined,'panel booking-placement-side');
    const assignedCounts=new Map();for(const row of d.rows)assignedCounts.set(row.studentId,(assignedCounts.get(row.studentId)||0)+1);
    const unplaced=view.students.filter(st=>(assignedCounts.get(st.studentId)||0)<st.desiredCount);
    left.append(element(doc,'h3','未配置の生徒 '+unplaced.length+'名'));
    const search=element(doc,'input');search.type='search';search.placeholder='生徒名で検索';search.setAttribute('aria-label','未配置生徒の検索');search.disabled=blocked;
    const listBox=element(doc,'ul',undefined,'booking-unplaced');
    const drawUnplaced=()=>{listBox.replaceChildren();for(const st of unplaced){const name=names.get(st.studentId)||st.studentId;if(!name.includes(search.value))continue;const count=assignedCounts.get(st.studentId)||0;const li=element(doc,'li');li.append(element(doc,'strong',name),element(doc,'small','配置 '+count+' / '+st.desiredCount+' コマ'));listBox.append(li);}if(!listBox.children.length)listBox.append(element(doc,'li','該当なし'));};
    search.addEventListener('input',drawUnplaced);left.append(search,listBox);drawUnplaced();
    center.append(element(doc,'h3','配置エディター（時間割）'));
    right.append(element(doc,'h3','配置サマリー'));
    const metrics=element(doc,'div',undefined,'booking-placement-metrics');
    for(const [label,value] of [['希望コマ数',d.summary.desired],['配置済み',d.summary.assigned],['未配置',d.summary.missing],['定員警告',d.warnings.length],['固定授業',d.fixed.length+d.manualLocks.length]]){const m=element(doc,'div');m.append(element(doc,'small',label),element(doc,'strong',value));metrics.append(m);}
    right.append(metrics,element(doc,'p',rate(d),'muted'),element(doc,'p','下書きの編集は各操作ごとに保存されます。','muted'));
    layout.append(left,center,right);panel.append(layout);
    showTimetable(center,d.rows,'draft',editing);showRows(center,d.rows);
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
    right.append(partial);
    const review=element(doc,'section',undefined,'panel placement-publication-review');
    review.append(element(doc,'h3','公開前確認'),element(doc,'p','最新の下書きをサーバーで再検証します。確認を完了しても正式公開は行いません。','muted'));
    actions('公開前の内容を確認する',()=>controller.previewPublication(),review);
    const result=controller.publicationReview;
    if(result){
      const p=result.preview;
      const metrics=element(doc,'div',undefined,'placement-review-metrics');
      for(const [label,value] of [['希望コマ数',p.summary.desired],['配置済み',p.summary.assigned],['未配置',p.summary.missing],['定員超過の枠',p.capacityWarnings.length]]){
        const m=element(doc,'div');m.append(element(doc,'small',label),element(doc,'strong',value));metrics.append(m);
      }review.append(metrics);
      const section=(title,items,format)=>{
        const box=element(doc,'details');box.open=items.length>0;
        box.append(element(doc,'summary',title+'（'+items.length+'件）'));
        if(items.length){const ul=element(doc,'ul');for(const x of items)ul.append(element(doc,'li',format(x)));box.append(ul);}
        else box.append(element(doc,'p','該当なし','muted'));
        review.append(box);
      };
      section('未配置の生徒',p.shortfalls,x=>(names.get(x.studentId)||x.studentId)+'：残り'+x.remaining+'コマ'+
        (x.subjects.length?'（'+x.subjects.map(q=>q.subject+' '+q.remaining+'コマ').join('、')+'）':'')+
        (x.unknownSubjectCount?'／科目未設定 '+x.unknownSubjectCount+'コマ':''));
      section('講師の定員超過',p.capacityWarnings,w=>(teacherNames.get(w.teacherUid)||w.teacherUid)+' ｜ '+
        (slotNames.get(w.slotId)||w.slotId)+' ｜ '+w.peak+'人（上限 '+w.limit+'人）');
      section('生徒の3コマ以上連続',p.longDays,x=>(names.get(x.studentId)||x.studentId)+' ｜ '+x.date+' ｜ '+x.count+'コマ');
      review.append(element(doc,'p','固定授業 '+(p.fixed.length+p.manualLocks.length)+'件','muted'));
      showTimetable(review,p.rows,'publication-'+p.previewId);
      if(result.confirmed){
        const msg=element(doc,'p','公開前確認済み・未公開です。下書きの変更や再読み込みをすると確認は取り消されます。','placement-review-confirmed');
        msg.setAttribute('role','status');review.append(msg);
      } else {
        const approvals={capacityOverride:false,partialPlacement:false};
        const checks=element(doc,'div',undefined,'placement-review-approvals');
        const required=[['capacityOverride','定員超過の内容を確認し、この配置を承認する'],['partialPlacement','未配置の授業が残っていることを確認し、この配置を承認する']];
        for(const [key,label] of required)if(p.requires[key]){
          const l=element(doc,'label'),cb=element(doc,'input');cb.type='checkbox';cb.disabled=blocked;
          cb.addEventListener('change',()=>{approvals[key]=cb.checked;syncApproval();});
          l.append(cb,element(doc,'span',label));checks.append(l);
        }
        review.append(checks);
        const confirm=actions('公開前確認を完了する',()=>controller.confirmPublication({...approvals}),review);
        function syncApproval(){confirm.disabled=blocked||required.some(([key])=>p.requires[key]&&!approvals[key]);}syncApproval();
      }
    }
    const enabled=placementPublicationAvailable(access);
    const publish=element(doc,'button',enabled?'授業日程を正式公開する':'正式公開（まだ利用できません）','primary');
    publish.type='button';publish.disabled=blocked||!enabled||result?.confirmed!==true;
    publish.addEventListener('click',()=>{
      if(publish.disabled||!placementPublicationAvailable(access)||controller.publicationReview!==result||!result?.confirmed)return;
      if(!doc.defaultView.confirm('確定した授業日程を教室の時間割に反映し、保護者のQR画面に公開します。正式公開しますか？'))return;
      guarded('正式公開',async()=>{await controller.publish();await onPublished();});
    });
    review.append(publish);panel.append(review);
    return panel;
  }
  if (access.capabilities?.provisionalReceptionEnabled===true && s.provisional) {
    actions('仮配置の時間割を表示',()=>controller.previewProvisional(s.provisional.id));
    if (view.provisionalDetail) {
      const preview=element(doc,'section',undefined,'panel');
      preview.append(element(doc,'h3','最新の仮配置'),element(doc,'p',totals(view.provisionalDetail)));
      showTimetable(preview,view.provisionalDetail.rows,s.provisional.id);
      showRows(preview,view.provisionalDetail.rows);
      panel.append(preview);
    }
    actions('最新の仮配置を下書きに採用',()=>{
      if(!doc.defaultView.confirm('最新の仮配置を編集できる下書きとして保存します。保護者にはまだ公開されません。保存しますか？'))return;
      return controller.adoptProvisional(s.provisional.id);
    });
  }
  actions(s.comparison?'配置案を再作成する':'自動配置案を作成する',()=>{
    if(s.comparison&&!doc.defaultView.confirm('講習 '+s.courseId+' の比較案と配置行をすべて置き換えます。共通リビジョン '+s.sourceRevision+'、比較案の入力リビジョン '+s.comparison.sourceRevision+'。続けますか？'))return;
    return controller.compare(s.comparison?.comparisonId);
  });
  if(s.comparison && !s.comparison.revisionMatches){add('p','以前の比較案は古くなっています。再作成してください。','muted');return panel;}
  if(d?.plans){
    add('h3','配置案の比較');
    d.plans.forEach((p,i)=>{
      const card=element(doc,'section',undefined,'panel');
      const title=profileLabels[p.profile] || '案 '+(i+1);
      const recommended=d.recommendedPlanId?p.planId===d.recommendedPlanId:i===0;
      card.append(element(doc,'h3',title+(recommended?'（推奨）':'')),element(doc,'p',totals(p)),element(doc,'p',rate(p),'muted'));
      if (p.workload) {
        const w=p.workload;
        card.append(element(doc,'p','生徒の延べ通塾日数 '+p.score.studentDays+'日 ・ 担当講師 '+w.teacherCount+'人'),
          element(doc,'p','通常授業などを含む勤務への影響：講師の延べ勤務日数 '+w.newTeacherDays+'日増、1コマ勤務 '+w.netSinglePeriodTeacherDays+'日増減、空き '+w.netGapPeriods+'コマ増減、拘束時間 '+w.extraSpanMinutes+'分増','muted'));
      }
      showTimetable(card,p.rows,p.planId);showRows(card,p.rows);actions(title+' を下書きに採用',()=>controller.select(p.planId),card);panel.append(card);
    });
  }
  return panel;
}
