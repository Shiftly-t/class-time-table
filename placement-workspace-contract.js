// STEP 16-C: placement transport contract; not a mounted UI or activation gate.
const reads = new Set([
  'placementInputCandidate', 'placementDraftViewCandidate',
  'placementPreviewCandidate', 'placementConfirmPreviewCandidate',
  'placementStateCandidate', 'placementComparisonViewCandidate', 'placementPreferenceViewCandidate',
  'placementProvisionalViewCandidate',
]);
const drafts = new Set(['placementSelectCandidate','placementEditCandidate',
  'placementLocksCandidate','placementReoptimizeCandidate','placementRebindCandidate','placementAdoptProvisionalCandidate']);
const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const nat = x => Number.isSafeInteger(x) && x >= 0;
export const placementRead = action => reads.has(action);
export const placementPublishBlocked = (action,enabled=false) =>
  action==='publishPlacementCandidate'||(action==='placementPublishCandidate'&&enabled!==true);
export function quotaKey(list) {
  if (!Array.isArray(list) || list.length > 200) throw Error('Invalid quotas');
  const seen = new Set();
  const rows = list.map(v => {
    if (!v || typeof v.subject !== 'string' || v.subject.length > 80 ||
        !Number.isSafeInteger(v.count) || v.count < 1) throw Error('Invalid quota');
    let subject = v.subject.normalize('NFKC').trim().replace(/\s+/gu,' ');
    if (!subject || subject.length > 80 || /[\x00-\x1f\x7f]/u.test(subject)) throw Error('Invalid subject');
    if (['数学','算数','数学・算数','算数・数学'].includes(subject)) subject='数学・算数';
    if (seen.has(subject)) throw Error('Duplicate subject');
    seen.add(subject);
    return [subject,v.count];
  });
  return JSON.stringify(rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0));
}
// undefined means not a placement mutation; false means result is unconfirmed.
export function placementMutationResult(d,q) {
  const a=q.action;
  if (a==='publishPlacementCandidate') return false;
  if (a==='placementPublishCandidate') return !!d&&d.protocolVersion===2&&d.status==='PLACEMENT_PUBLISHED'&&
    d.ok===true&&d.published===true&&typeof q.courseId==='string'&&q.courseId.length>0&&d.courseId===q.courseId&&
    typeof q.requestId==='string'&&/^[\w-]{1,80}$/.test(q.requestId)&&d.requestId===q.requestId&&
    hex(q.previewId)&&d.previewId===q.previewId&&nat(q.expectedSourceRevision)&&nat(q.expectedDraftRevision)&&
    q.expectedDraftRevision>0&&nat(d.sourceRevision)&&d.sourceRevision===q.expectedSourceRevision+1&&
    nat(d.draftRevision)&&d.draftRevision===q.expectedDraftRevision+1&&
    typeof q.acceptCapacityOverride==='boolean'&&typeof q.acceptPartialPlacement==='boolean'&&
    nat(d.count)&&d.count>0&&nat(d.exceptionCount);
  if (['placementResubmissionGrantCandidate','placementResubmissionRevokeCandidate'].includes(a)) {
    const grant=a==='placementResubmissionGrantCandidate';
    return d?.ok===true&&d.status==='OFFLINE_CAMPUS_PREFERENCE'&&d.published===false&&
      d.courseId===q.courseId&&d.studentId===q.studentId&&nat(q.expectedSourceRevision)&&
      d.sourceRevision===q.expectedSourceRevision+1&&nat(q.expectedPreferenceRevision)&&
      d.preference?.revision===q.expectedPreferenceRevision&&nat(q.expectedSubjectRevision)&&
      d.subjectRevision===q.expectedSubjectRevision&&!Object.hasOwn(d,'draftRevision')&&d.resubmission?.allowed===grant&&
      (grant?d.resubmission.expiresAtMs===q.expiresAtMs:!Object.hasOwn(d.resubmission,'expiresAtMs'));
  }
  if (a==='placementPreferenceSaveCandidate') {
    try {
      const p=d?.preference;
      const draftCorrection=Object.hasOwn(q,'expectedDraftRevision')||Object.hasOwn(q,'confirmDraftCorrection');
      const draftMatches=draftCorrection
        ? nat(q.expectedDraftRevision)&&q.expectedDraftRevision>0&&q.confirmDraftCorrection===true&&
          d?.draftRevision===q.expectedDraftRevision+1&&d.resubmission?.allowed===false&&d.resubmissionEligible===false&&
          !!d.draftSummary&&typeof d.draftSummary==='object'&&!Array.isArray(d.draftSummary)
        : !!d&&!Object.hasOwn(d,'draftRevision')&&!Object.hasOwn(d,'draftSummary');
      return draftMatches&&d?.ok===true&&d.status==='OFFLINE_CAMPUS_PREFERENCE'&&d.published===false&&
        d.courseId===q.courseId&&d.studentId===q.studentId&&
        nat(q.expectedSourceRevision)&&d.sourceRevision===q.expectedSourceRevision+1&&
        nat(q.expectedPreferenceRevision)&&p?.revision===q.expectedPreferenceRevision+1&&
        nat(q.expectedSubjectRevision)&&d.subjectRevision===q.expectedSubjectRevision+1&&
        p.status===q.status&&p.desiredCount===q.desiredCount&&p.remarks===q.remarks.trim()&&
        Array.isArray(p.candidateSlotIds)&&Array.isArray(q.candidateSlotIds)&&
        JSON.stringify([...p.candidateSlotIds].sort())===JSON.stringify([...q.candidateSlotIds].sort())&&
        quotaKey(d.subjectCounts)===quotaKey(q.subjectCounts);
    } catch { return false; }
  }
  if (a==='placementSubjectsSaveCandidate') {
    try {
      return d?.ok===true && d.courseId===q.courseId && d.studentId===q.studentId &&
        nat(q.expectedRevision) && d.revision===q.expectedRevision+1 &&
        d.preferenceRevision===q.expectedPreferenceRevision && nat(d.unknownCount) &&
        quotaKey(d.subjectCounts)===quotaKey(q.subjectCounts);
    } catch { return false; }
  }
  if (a!=='placementCompareCandidate' && !drafts.has(a)) return undefined;
  if (!d || d.published!==false || !nat(q.expectedSourceRevision) ||
      !nat(d.sourceRevision) || d.sourceRevision!==q.expectedSourceRevision+1 ||
      !nat(q.expectedDraftRevision)) return false;
  if (a==='placementCompareCandidate') {
    return q.expectedDraftRevision===0 && d.status==='OFFLINE_COMPARISON_STAGED' &&
      d.replacedComparisonId===q.replaceComparisonId && (!Object.hasOwn(q,'replaceComparisonId')||hex(q.replaceComparisonId)) &&
      hex(d.comparisonId) && Array.isArray(d.plans) && d.plans.length>0 && d.plans.length<=5 &&
      d.plans.every(p=>hex(p?.planId)) && new Set(d.plans.map(p=>p.planId)).size===d.plans.length;
  }
  const expected=q.expectedDraftRevision+1;
  if (a==='placementAdoptProvisionalCandidate')
    return q.expectedDraftRevision===0 && hex(q.expectedProvisionalId) &&
      d.status==='OFFLINE_DRAFT_STAGED' && d.courseId===q.courseId && d.draftRevision===expected &&
      d.adoptedProvisionalId===q.expectedProvisionalId;
  if (a==='placementRebindCandidate')
    return d.status==='OFFLINE_DRAFT_REBOUND' && d.courseId===q.courseId && d.draftRevision===expected;
  return d.status==='OFFLINE_DRAFT_STAGED' && nat(d.draftRevision) &&
    (d.draftRevision===expected ||
      (a==='placementReoptimizeCandidate' && d.draftRevision===q.expectedDraftRevision));
}
// UI must use a trusted environment selection, not a query parameter or stored flag.
export function placementWorkspaceAvailable({isQa,capabilities,role}) {
  return isQa===true && ['admin','owner'].includes(role) &&
    capabilities?.protocolVersion===2 && capabilities?.placementApiEnabled===true;
}

export function placementPublicationAvailable(access) {
  return !!access&&placementWorkspaceAvailable(access)&&access.capabilities?.placementPublicationEnabled===true;
}
