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
    let detail=null;
    const base={courseId,expectedSourceRevision:state.sourceRevision};
    if(state.draft?.state==='draft' && state.draft.revisionMatches) {
      detail=validateDraftView(await api('placementDraftViewCandidate',{...base,expectedDraftRevision:state.draft.revision}),state);
    } else if(state.comparison?.revisionMatches) {
      detail=validateComparisonView(await api('placementComparisonViewCandidate',{...base,comparisonId:state.comparison.comparisonId}),state);
    }
    live(); view={state,detail}; return view;
  }
  async function mutate(action,fields) {
    live(); view=null; await api(action,{courseId,...fields}); live(); return refresh();
  }
  return {get view(){return view;},previewPreferences,refresh,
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
  function showTimetable(parent,rows,key){
    const details=element(doc,'details');details.append(element(doc,'summary','時間割で確認'));
    const prefs=controller.previewPreferences[key]||={date:course?.startDate,mode:'day'};
    details.open=prefs.open===true;
    const build=()=>{prefs.open=details.open;if(details.open&&details.children.length===1)
      details.append(mountPlacementPreview(doc,{course,courseId:s.courseId,rows,roster,teachers,slots,preferences:prefs,blocked}));};
    details.addEventListener('toggle',build);build();parent.append(details);
  }
  if(s.draft?.state==='published'){add('p','公開済みです。新規配置案は作成できません。');return panel;}
  if(s.draft && !s.draft.revisionMatches){add('p','元データが更新されています。下書きの編集は停止しています。','muted');return panel;}
  if(s.draft){
    add('h3','保存済み下書き');add('p',totals(d));add('p',rate(d));add('p','定員警告 '+d.warnings.length+'件 ・ 固定 '+(d.fixed.length+d.manualLocks.length)+'件');
    showTimetable(panel,d.rows,'draft');showRows(panel,d.rows);add('p','手動編集・正式公開は後続工程で接続します。','muted');return panel;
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
