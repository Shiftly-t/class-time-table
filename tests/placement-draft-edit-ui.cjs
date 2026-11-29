const test=require('node:test'),assert=require('node:assert/strict');
const load=()=>import('../placement-workspace-ui.js');
const c='course',row={studentId:'s',teacherUid:'t',slotId:c+'__2026-12-21__0',subject:'数学'},next={...row,slotId:c+'__2026-12-21__1'};
const students=[{studentId:'s',candidateSlotIds:[row.slotId,next.slotId],subjectCounts:[{subject:'数学',count:2}],desiredCount:2},{studentId:'u',candidateSlotIds:[next.slotId],subjectCounts:[{subject:'数学',count:1}],desiredCount:1}];
function fixture(){let rev=3,draft=1,rows=[row],manualLocks=[],fixed=[],stale=false;const calls=[];
 const state=()=>({status:'OFFLINE_WORKSPACE_STATE',courseId:c,sourceRevision:rev,comparison:null,draft:{state:'draft',revision:draft,sourceRevision:stale?rev-1:rev,revisionMatches:!stale}});
 const detail=()=>({status:'OFFLINE_DRAFT_VIEW',published:false,courseId:c,sourceRevision:rev,draftRevision:draft,rows,fixed,manualLocks,summary:{desired:3,assigned:rows.length,missing:3-rows.length},warnings:[]});
 return {calls,state,detail,setStale:()=>stale=true,setFixed:()=>fixed=[row],api:async(a,q)=>{calls.push([a,q]);
  if(a==='placementStateCandidate')return state();if(a==='placementDraftViewCandidate')return detail();
  if(a==='placementInputCandidate')return {sourceRevision:rev,raw:{courseId:c,students}};
  assert.equal(q.expectedSourceRevision,rev);assert.equal(q.expectedDraftRevision,draft);
  if(a==='placementEditCandidate'){
   const sameAssignment=(a,b)=>['studentId','slotId','teacherUid','subject'].every(k=>a[k]===b[k]);
   for(const target of q.remove)assert.equal(rows.filter(r=>sameAssignment(r,target)).length,1,'remove must identify exactly one existing assignment');
   rows=[...rows.filter(r=>!q.remove.some(x=>sameAssignment(x,r))),...q.add];
  }
  if(a==='placementLocksCandidate')manualLocks=q.lock;
  if(a==='placementRebindCandidate'){assert.equal(q.expectedStoredSourceRevision,rev-1);assert.equal(q.confirmUnchangedSnapshot,true);stale=false;}
  rev++;draft++;return {};
 }};}
async function setup(){const {createPlacementWorkspace}=await load(),f=fixture(),w=createPlacementWorkspace({courseId:c,isCurrent:()=>true,api:f.api});return {f,w};}
test('atomic move uses expected revision and exact row shape',async()=>{const {w,f}=await setup();await w.refresh();await w.edit([row],[next]);assert.deepEqual(f.calls.find(([a])=>a==='placementEditCandidate')[1],{courseId:c,expectedSourceRevision:3,expectedDraftRevision:1,remove:[row],add:[next]});assert.deepEqual(w.view.detail.rows,[next]);});
test('fixed or locked row cannot move or delete',async()=>{const {w,f}=await setup();f.setFixed();await w.refresh();await assert.rejects(w.edit([row],[next]));await assert.rejects(w.lock(row,false));assert.equal(f.calls.length,3);});
test('lock and unlock advance revision and refresh',async()=>{const {w}=await setup();await w.refresh();await w.lock(row,true);assert.deepEqual(w.view.detail.manualLocks,[row]);await assert.rejects(w.edit([row],[]));await w.lock(row,false);assert.deepEqual(w.view.detail.manualLocks,[]);});
test('partial optimization includes applicants with zero placed rows',async()=>{const {w,f}=await setup();await w.refresh();await assert.rejects(w.reoptimize(['missing'],'fill'));await assert.rejects(w.reoptimize(['u','u'],'fill'));await w.reoptimize(['u'],'fill');assert.deepEqual(f.calls.find(([a])=>a==='placementReoptimizeCandidate')[1],{courseId:c,expectedSourceRevision:3,expectedDraftRevision:1,studentIds:['u'],mode:'fill'});});
test('stale draft can only explicitly rebind',async()=>{const {w,f}=await setup();f.setStale();await w.refresh();await assert.rejects(w.edit([row],[next]));await w.rebind();assert.equal(w.view.state.draft.revisionMatches,true);});
test('input must match current revision',async()=>{const {validateEditInput}=await load();assert.throws(()=>validateEditInput({sourceRevision:2,raw:{courseId:c,students}},{courseId:c,sourceRevision:3}));});
