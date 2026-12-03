const test=require('node:test');const assert=require('node:assert/strict');
const load=()=>import('../placement-workspace-ui.js');
const h='a'.repeat(64),p='b'.repeat(64),c='course';
const summary={desired:2,assigned:1,missing:1};
const row={studentId:'s',teacherUid:'t',slotId:'course__2026-12-01__0',subject:'数学'};
const state=(sourceRevision=1,comparison=null,draft=null)=>({status:'OFFLINE_WORKSPACE_STATE',courseId:c,sourceRevision,comparison,draft});
const comp=(sourceRevision=2)=>({comparisonId:h,sourceRevision,revisionMatches:true});
const detail={status:'OFFLINE_COMPARISON_VIEW',published:false,courseId:c,sourceRevision:2,comparisonId:h,plans:[{planId:p,rows:[row],summary}]};
test('workspace rejects mismatched revision and course',async()=>{
 const {validateWorkspaceState:f}=await load();
 assert.deepEqual(f(state(),c),state());
 assert.throws(()=>f(state(), 'other'));
 assert.throws(()=>f(state(2,{...comp(),revisionMatches:false}),c));
 assert.throws(()=>f(state(1,comp()),c));
});
test('comparison validates assignments and count',async()=>{
 const {validateComparisonView:f}=await load();
 assert.equal(f(detail,state(2,comp())),detail);
 assert.throws(()=>f({...detail,published:true},state(2,comp())));
 assert.throws(()=>f({...detail,plans:[{...detail.plans[0],rows:[]}]},state(2,comp())));
});
test('draft validates locks and published status',async()=>{
 const {validateDraftView:f}=await load();
 const s=state(3,null,{state:'draft',revision:1,sourceRevision:3,revisionMatches:true});
 const d={status:'OFFLINE_DRAFT_VIEW',published:false,courseId:c,sourceRevision:3,draftRevision:1,rows:[row],fixed:[],manualLocks:[],summary,warnings:[]};
 assert.equal(f(d,s),d);assert.throws(()=>f({...d,draftRevision:2},s));
});
test('compare and adopt refresh from server using exact revisions',async()=>{
 const {createPlacementWorkspace:f}=await load();let stage=0;const seen=[];
 const w=f({courseId:c,isCurrent:()=>true,api:async(action,fields)=>{
  seen.push([action,fields]);
  if(action==='placementCompareCandidate'){assert.deepEqual(fields,{courseId:c,expectedSourceRevision:1,expectedDraftRevision:0});stage=1;return {};}
  if(action==='placementSelectCandidate'){assert.deepEqual(fields,{courseId:c,expectedSourceRevision:2,expectedDraftRevision:0,comparisonId:h,planId:p});stage=2;return {};}
  if(action==='placementInputCandidate')return {sourceRevision:3,raw:{courseId:c,students:[]}};
  if(action==='placementComparisonViewCandidate')return detail;
  if(action==='placementDraftViewCandidate')return {status:'OFFLINE_DRAFT_VIEW',published:false,courseId:c,sourceRevision:3,draftRevision:1,rows:[row],fixed:[],manualLocks:[],summary,warnings:[]};
  return stage===0?state():stage===1?state(2,comp()):state(3,null,{state:'draft',revision:1,sourceRevision:3,revisionMatches:true});
 }});
 await w.refresh();await w.compare();await assert.rejects(w.select(h));await w.select(p);
 assert.equal(w.view.state.draft.revision,1);await assert.rejects(w.compare());
 assert.equal(seen.filter(([a])=>a==='placementSelectCandidate').length,1);
});
test('stale session discards asynchronous result',async()=>{
 const {createPlacementWorkspace:f}=await load();let current=true;
 const w=f({courseId:c,isCurrent:()=>current,api:async()=>{current=false;return state();}});
 await assert.rejects(w.refresh());assert.equal(w.view,null);
});
test('failed mutation clears stale view without retry',async()=>{
 const {createPlacementWorkspace:f}=await load();let calls=0;
 const w=f({courseId:c,isCurrent:()=>true,api:async(a)=>{calls++;if(a==='placementStateCandidate')return state();throw Error('aborted');}});
 await w.refresh();await assert.rejects(w.compare());assert.equal(w.view,null);assert.equal(calls,2);
});
test('stale comparison is not fetched or adopted',async()=>{
 const {createPlacementWorkspace:f}=await load();let calls=0;
 const w=f({courseId:c,isCurrent:()=>true,api:async()=>{calls++;return state(3,{...comp(),revisionMatches:false});}});
 await w.refresh();await assert.rejects(w.select(p));assert.equal(calls,1);
});
test('disabled workspace does not access DOM',async()=>{
 const {mountPlacementWorkspace:f}=await load();
 assert.equal(f(null,{access:{isQa:true,role:'admin',capabilities:{protocolVersion:2,placementApiEnabled:false}}}),null);
});
test('profile comparison shows three choices only with validated workload and recommendation',async()=>{
 const {validateComparisonView}=await load();
 const plans=['student','balanced','efficiency'].map((profile,index)=>({
  ...detail.plans[0],profile,planId:String(index).repeat(64),score:{studentDays:1},
  workload:{profile,teacherCount:1,newTeacherDays:0,extraSpanMinutes:0,netSinglePeriodTeacherDays:-1,netGapPeriods:-1},
 }));
 const profiled={...detail,plans,recommendedPlanId:plans[1].planId};
 assert.equal(validateComparisonView(profiled,state(2,comp())),profiled);
 assert.throws(()=>validateComparisonView({...profiled,recommendedPlanId:h},state(2,comp())));
 assert.throws(()=>validateComparisonView({...profiled,plans:plans.slice(0,2)},state(2,comp())));
 assert.throws(()=>validateComparisonView({...profiled,plans:[...plans.slice(0,2),{...plans[2],workload:{...plans[2].workload,teacherCount:-1}}]},state(2,comp())));
});
test('adoption binds the server result and source revision before loading the draft',async()=>{
 const {createPlacementWorkspace,validateWorkspaceState}=await load();
 const provisional={id:p,sourceRevision:1,computedAtMs:24};
 const pending={...state(),provisional};
 assert.throws(()=>validateWorkspaceState({...pending,sourceRevision:2},c));
 const draft={state:'draft',revision:1,sourceRevision:2,revisionMatches:true};
 let adopted=false;
 const w=createPlacementWorkspace({courseId:c,isCurrent:()=>true,api:async(action,fields)=>{
  if(action==='placementAdoptProvisionalCandidate'){
   assert.deepEqual(fields,{courseId:c,expectedSourceRevision:1,expectedDraftRevision:0,expectedProvisionalId:p});
   adopted=true;
  } else if(action==='placementProvisionalViewCandidate'){
   assert.deepEqual(fields,{courseId:c,expectedSourceRevision:1,expectedProvisionalId:p});
   return {status:'OFFLINE_PROVISIONAL_VIEW',published:false,courseId:c,sourceRevision:1,provisionalId:p,summary,rows:[row]};
  } else if(action==='placementInputCandidate'){
   return {sourceRevision:2,raw:{courseId:c,students:[]}};
  } else if(action==='placementDraftViewCandidate'){
   return {status:'OFFLINE_DRAFT_VIEW',published:false,courseId:c,sourceRevision:2,draftRevision:1,rows:[row],fixed:[],manualLocks:[],summary,warnings:[]};
  } else return adopted?state(2,null,draft):pending;
 }});
 await w.refresh();
 await assert.rejects(w.adoptProvisional(h));
 assert.equal(adopted,false);
 await assert.rejects(w.previewProvisional(h));
 await w.previewProvisional(p);
 assert.deepEqual(w.view.provisionalDetail.rows,[row]);
 await w.adoptProvisional(p);
 assert.equal(w.view.state.draft.revision,1);
 assert.equal(w.view.provisionalDetail,undefined);
 await assert.rejects(w.adoptProvisional(p));
});
