const test=require('node:test'),assert=require('node:assert/strict');
const load=()=>import('../placement-workspace-ui.js');
const c='course',date='2026-12-21',row={studentId:'s',slotId:c+'__'+date+'__0',teacherUid:'t',subject:'数学'};
const summary={desired:2,assigned:1,missing:1},state={status:'OFFLINE_WORKSPACE_STATE',courseId:c,sourceRevision:3,comparison:null,draft:{state:'draft',revision:1,sourceRevision:3,revisionMatches:true}};
const detail={status:'OFFLINE_DRAFT_VIEW',published:false,courseId:c,sourceRevision:3,draftRevision:1,rows:[row],fixed:[],manualLocks:[],summary,warnings:[]};
const p={schemaVersion:1,courseId:c,sourceRevision:3,draftRevision:1,snapshotDigest:'b'.repeat(64),previewId:'a'.repeat(64),rows:[{...row,date,index:0,start:'14:00',end:'15:00'}],fixed:[],manualLocks:[],summary,capacityWarnings:[{code:'TEACHER_CAPACITY',teacherUid:'t',slotId:row.slotId,limit:2,peak:3}],longDays:[],shortfalls:[{studentId:'s',remaining:1,unknownSubjectCount:0,subjects:[{subject:'数学',remaining:1}]}],requires:{capacityOverride:true,partialPlacement:true}};
const response={status:'OFFLINE_PUBLICATION_PREVIEW',published:false,preview:p};
const approval={capacityOverride:true,partialPlacement:true};
async function fixture(){const {createPlacementWorkspace}=await load();const calls=[];let current=true,reply=null;const w=createPlacementWorkspace({courseId:c,isCurrent:()=>current,api:async(a,q)=>{calls.push([a,q]);if(a==='placementStateCandidate')return state;if(a==='placementDraftViewCandidate')return detail;if(a==='placementInputCandidate')return {sourceRevision:3,raw:{courseId:c,students:[]}};if(a==='placementPreviewCandidate')return response;if(a==='placementConfirmPreviewCandidate')return reply||{status:'OFFLINE_PREVIEW_CONFIRMED',published:false,ledgerApprovalIssued:false,preview:p,confirmed:approval};throw Error('unexpected action '+a);}});await w.refresh();return {w,calls,setReply:x=>reply=x,logout:()=>current=false};}
test('valid preview retains precise warning and shortage data',async()=>{const {validatePublicationPreview:f}=await load();assert.equal(f(response,{state,detail}),p);});
test('rejects stale revisions, altered rows and publication status',async()=>{const {validatePublicationPreview:f}=await load();for(const bad of [{...response,published:true},{...response,preview:{...p,sourceRevision:2}},{...response,preview:{...p,draftRevision:2}},{...response,preview:{...p,rows:[{...p.rows[0],teacherUid:'other'}]}}])assert.throws(()=>f(bad,{state,detail}));});
test('rejects inconsistent approvals, shortage totals and warning peaks',async()=>{const {validatePublicationPreview:f}=await load();for(const preview of [{...p,requires:{...p.requires,capacityOverride:false}},{...p,shortfalls:[]},{...p,capacityWarnings:[{...p.capacityWarnings[0],peak:2}]}])assert.throws(()=>f({...response,preview},{state,detail}));});
test('preview and confirmation are reads bound to exact revision and digest',async()=>{const {w,calls}=await fixture();await w.previewPublication();assert.equal(w.publicationReview.confirmed,false);await w.confirmPublication(approval);assert.equal(w.publicationReview.confirmed,true);assert.deepEqual(calls.at(-1),['placementConfirmPreviewCandidate',{courseId:c,expectedSourceRevision:3,expectedDraftRevision:1,previewId:p.previewId,acceptCapacityOverride:true,acceptPartialPlacement:true}]);assert.equal(calls.some(([a])=>a==='placementPublishCandidate'),false);});
test('missing acknowledgement never calls confirmation API',async()=>{const {w,calls}=await fixture();await w.previewPublication();await assert.rejects(w.confirmPublication({...approval,partialPlacement:false}));assert.equal(w.publicationReview,null);assert.equal(calls.some(([a])=>a==='placementConfirmPreviewCandidate'),false);});
test('wrong preview identity and false confirmation rejected',async()=>{const {w,setReply}=await fixture();await w.previewPublication();setReply({status:'OFFLINE_PREVIEW_CONFIRMED',published:false,ledgerApprovalIssued:false,preview:{...p,previewId:'c'.repeat(64)},confirmed:approval});await assert.rejects(w.confirmPublication(approval));assert.equal(w.publicationReview,null);});
test('refresh invalidates confirmation and requires a new preview',async()=>{const {w}=await fixture();await w.previewPublication();await w.confirmPublication(approval);await w.refresh();assert.equal(w.publicationReview,null);await assert.rejects(w.confirmPublication(approval));});
test('logout prevents approval',async()=>{const {w,logout,calls}=await fixture();await w.previewPublication();logout();await assert.rejects(w.confirmPublication(approval));assert.equal(calls.some(([a])=>a==='placementConfirmPreviewCandidate'),false);});
test('unexpected approval for clean preview rejected locally',async()=>{const {validatePublicationPreview:f}=await load();const clean={...p,summary:{desired:1,assigned:1,missing:0},capacityWarnings:[],shortfalls:[],requires:{capacityOverride:false,partialPlacement:false}};assert.equal(f({...response,preview:clean},{state,detail:{...detail,summary:clean.summary}}),clean);assert.throws(()=>f({...response,preview:{...clean,requires:{capacityOverride:true,partialPlacement:false}}},{state,detail:{...detail,summary:clean.summary}}));});

async function publishFixture({enabled=true,reply={},fail=false}={}){
 const {createPlacementWorkspace}=await load();let current=true,published=false,allow=enabled;const calls=[];
 const w=createPlacementWorkspace({courseId:c,isCurrent:()=>current,canPublish:()=>allow,api:async(a,q)=>{
   calls.push([a,q]);if(a==='placementStateCandidate')return published?{...state,sourceRevision:4,draft:{state:'published',revision:2,sourceRevision:3,revisionMatches:false}}:state;
   if(a==='placementDraftViewCandidate')return detail;
   if(a==='placementInputCandidate')return {sourceRevision:3,raw:{courseId:c,students:[]}};
   if(a==='placementPreviewCandidate')return response;
   if(a==='placementConfirmPreviewCandidate')return {status:'OFFLINE_PREVIEW_CONFIRMED',published:false,ledgerApprovalIssued:false,preview:p,confirmed:approval};
   if(a==='placementPublishCandidate'){if(fail)throw Error('network');published=true;return {protocolVersion:2,status:'PLACEMENT_PUBLISHED',ok:true,published:true,courseId:c,requestId:'req',previewId:p.previewId,sourceRevision:4,draftRevision:2,count:1,exceptionCount:1,...reply};}
   throw Error('unexpected '+a);
 }});await w.refresh();return {w,calls,disable:()=>allow=false,logout:()=>current=false};
}
test('official publication requires confirmed preview and live capability',async()=>{
 const x=await publishFixture();await assert.rejects(x.w.publish());await x.w.previewPublication();await assert.rejects(x.w.publish());await x.w.confirmPublication(approval);x.disable();await assert.rejects(x.w.publish());assert.equal(x.calls.some(([a])=>a==='placementPublishCandidate'),false);
});
test('official publication binds exact confirmed preview and refreshes published state',async()=>{
 const {w,calls}=await publishFixture();await w.previewPublication();await w.confirmPublication(approval);const r=await w.publish();assert.equal(r.published,true);assert.equal(w.view.state.draft.state,'published');assert.equal(w.publicationReview,null);
 assert.deepEqual(calls.find(([a])=>a==='placementPublishCandidate'),['placementPublishCandidate',{courseId:c,expectedSourceRevision:3,expectedDraftRevision:1,previewId:p.previewId,acceptCapacityOverride:true,acceptPartialPlacement:true}]);await assert.rejects(w.publish());
});
test('offline, wrong count, or failed publication cannot report success or reuse approval',async()=>{
 for(const options of [{reply:{published:false}},{reply:{count:2}},{fail:true}]){const {w,calls}=await publishFixture(options);await w.previewPublication();await w.confirmPublication(approval);await assert.rejects(w.publish());assert.equal(w.publicationReview,null);assert.equal(w.view,null);await assert.rejects(w.publish());assert.equal(calls.filter(([a])=>a==='placementPublishCandidate').length,1);}
});
