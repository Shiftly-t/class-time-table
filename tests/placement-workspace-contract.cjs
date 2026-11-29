const test=require('node:test');
const assert=require('node:assert/strict');
const load=()=>import('../placement-workspace-contract.js');
const transport=()=>import('../booking-transport.js');
const hash='a'.repeat(64);
const q={action:'placementCompareCandidate',courseId:'course',expectedSourceRevision:8,expectedDraftRevision:0};
const result={status:'OFFLINE_COMPARISON_STAGED',published:false,sourceRevision:9,comparisonId:hash,plans:[{planId:hash}]};
test('workspace requires QA, explicit capability, and staff role',async()=>{
 const {placementWorkspaceAvailable:f}=await load();const v={isQa:true,role:'admin',capabilities:{protocolVersion:2,placementApiEnabled:true}};
 assert.equal(f(v),true);assert.equal(f({...v,role:'employee'}),false);assert.equal(f({...v,isQa:false}),false);assert.equal(f({...v,capabilities:{}}),false);
});
test('classifies every placement read without request ID',async()=>{
 const {bookingMutation,createBookingTransport}=await transport();
 for(const action of ['placementInputCandidate','placementDraftViewCandidate','placementPreviewCandidate','placementConfirmPreviewCandidate','placementStateCandidate','placementComparisonViewCandidate']){
  assert.equal(bookingMutation(action),false);
  const t=createBookingTransport({getSession:()=> 'u',call:async x=>{assert.deepEqual(x,{action,courseId:'c'});return {data:{}}}});
  await t.call({action,courseId:'c'});assert.equal(t.hasPending(),false);
 }
 assert.equal(bookingMutation(q.action),true);
});
test('compare validates revision and plan identities',async()=>{
 const {placementMutationResult:f}=await load();assert.equal(f(result,q),true);
 for(const d of [{...result,sourceRevision:8},{...result,published:true},{...result,plans:[]},{...result,plans:[{planId:hash},{planId:hash}]}])assert.equal(f(d,q),false);
});
test('draft edits and unchanged reoptimization bind revisions',async()=>{
 const {placementMutationResult:f}=await load();const req={...q,expectedDraftRevision:2,action:'placementEditCandidate'};
 const d={status:'OFFLINE_DRAFT_STAGED',published:false,sourceRevision:9,draftRevision:3};
 assert.equal(f(d,req),true);assert.equal(f({...d,draftRevision:2},req),false);
 assert.equal(f({...d,draftRevision:2},{...req,action:'placementReoptimizeCandidate'}),true);
 assert.equal(f({...d,draftRevision:4},req),false);
});
test('rebind requires matching course',async()=>{
 const {placementMutationResult:f}=await load();const req={...q,expectedDraftRevision:2,action:'placementRebindCandidate'};
 const d={status:'OFFLINE_DRAFT_REBOUND',published:false,sourceRevision:9,draftRevision:3,courseId:'course'};
 assert.equal(f(d,req),true);assert.equal(f({...d,courseId:'other'},req),false);
});
test('subject save binds canonical quotas, identity and revision',async()=>{
 const {placementMutationResult:f}=await load();const req={action:'placementSubjectsSaveCandidate',courseId:'c',studentId:'s',expectedRevision:1,expectedPreferenceRevision:4,subjectCounts:[{subject:'算数',count:2}]};
 const d={ok:true,courseId:'c',studentId:'s',revision:2,preferenceRevision:4,unknownCount:1,subjectCounts:[{subject:'数学・算数',count:2}]};
 assert.equal(f(d,req),true);assert.equal(f({...d,revision:3},req),false);
 assert.equal(f({...d,subjectCounts:[{subject:'数学',count:1}]},req),false);
});
test('a staged compare succeeds and gets a request ID',async()=>{
 const {createBookingTransport}=await transport();const t=createBookingTransport({getSession:()=> 'u',newRequestId:()=> 'r',call:async x=>{assert.equal(x.requestId,'r');return {data:result}}});
 await t.call(q);assert.equal(t.hasPending(),false);assert.equal(t.commits(),1);
});
test('malformed acknowledgement stays pending and prevents duplicate mutation',async()=>{
 const {createBookingTransport}=await transport();let calls=0;
 const t=createBookingTransport({getSession:()=> 'u',newRequestId:()=> 'r',call:async()=>{calls++;return {data:{ok:true}}}});
 await assert.rejects(t.call(q));assert.equal(t.hasPending(),true);await assert.rejects(t.call(q));assert.equal(calls,1);
});
test('publication cannot be called or confirmed as completed',async()=>{
 const {createBookingTransport}=await transport();const {placementMutationResult:f}=await load();let calls=0;
 const t=createBookingTransport({getSession:()=> 'u',call:async()=>{calls++;return {data:{ok:true}}}});
 for(const action of ['placementPublishCandidate','publishPlacementCandidate']){
  assert.equal(f({ok:true,published:false},{action}),false);await assert.rejects(t.call({action}));
 }
 assert.equal(calls,0);assert.equal(t.hasPending(),false);
});
test('legacy acknowledgement path remains intact',async()=>{
 const {createBookingTransport}=await transport();const t=createBookingTransport({getSession:()=> 'u',newRequestId:()=> 'r',call:async()=>({data:{ok:true}})});
 await t.call({action:'confirm'});assert.equal(t.commits(),1);
});
