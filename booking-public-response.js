const BOOKING_PHASES = new Set(['before', 'open', 'closed']);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string';
const isBoolean = (value) => typeof value === 'boolean';
const isDateKey = (value) => isText(value) && /^\d{4}-\d{2}-\d{2}$/.test(value);
const isDateTime = (value) =>
  value === '' ||
  ((isText(value) || typeof value === 'number') && Number.isFinite(new Date(value).getTime()));
const isConfirmedCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isOptional = (value, validate) => value == null || validate(value);
const isListOf = (value, validate) => Array.isArray(value) && value.every(validate);

function isPeriod(value) {
  return isRecord(value) && isText(value.start) && isText(value.end);
}

function isCourse(value) {
  return (
    isRecord(value) &&
    isOptional(value.name, isText) &&
    isDateKey(value.startDate) &&
    isDateKey(value.endDate) &&
    isOptional(value.periods, (periods) => isListOf(periods, isPeriod))
  );
}

function isSlot(value, phase) {
  return (
    isPeriod(value) &&
    (phase === 'before' ? isOptional(value.id, isText) : isText(value.id)) &&
    isDateKey(value.date) &&
    isOptional(value.disabled, isBoolean) &&
    // An omitted capacity is unavailable for new requests, as in the original calendar.
    isOptional(value.remaining, Number.isSafeInteger)
  );
}

function isPublished(value) {
  return isRecord(value) && isText(value.slotId) && isOptional(value.subject, isText);
}

function isChange(value) {
  return (
    isRecord(value) &&
    isText(value.id) &&
    isText(value.from) &&
    isText(value.to) &&
    isOptional(value.ack, isBoolean)
  );
}

function isBooking(value, phase) {
  if (!isRecord(value) || !isOptional(value.status, isText) || !isOptional(value.remarks, isText)) {
    return false;
  }
  // The submitted view needs all counts and lists. Other phases may omit them.
  const submitted = phase !== 'before' && value.status === 'submitted';
  const validate = (field, check) => (submitted ? check(field) : isOptional(field, check));
  return (
    validate(value.confirmedCount, isConfirmedCount) &&
    validate(value.wishes, (wishes) => isListOf(wishes, isText)) &&
    validate(value.published, (published) => isListOf(published, isPublished)) &&
    validate(value.changes, (changes) => isListOf(changes, isChange))
  );
}

export function readPublicBookingView(response) {
  if (
    !isRecord(response) ||
    !BOOKING_PHASES.has(response.phase) ||
    !isCourse(response.course) ||
    !isBooking(response.booking, response.phase) ||
    !isOptional(response.openingAt, isDateTime) ||
    !isOptional(response.slots, (slots) => isListOf(slots, (slot) => isSlot(slot, response.phase)))
  ) {
    throw new Error(
      '予約情報を確認できませんでした。再読み込みしても解決しない場合は教室へお問い合わせください。',
    );
  }
  return { ...response, slots: response.slots ?? [] };
}

export function readPublicPreference(response, courseId) {
  const p = response?.preference;
  const validId = (id) => typeof id === 'string' && id.startsWith(courseId + '__') &&
    /^\d{4}-\d{2}-\d{2}__(?:[0-9]|1[01])$/.test(id.slice(courseId.length + 2));
  if (
    response?.mode !== 'flexible' || !isRecord(p) ||
    !['unanswered', 'submitted', 'declined'].includes(p.status) ||
    !Number.isSafeInteger(p.revision) || p.revision < 0 ||
    !isListOf(p.candidateSlotIds, validId) || p.candidateSlotIds.length > 200 ||
    new Set(p.candidateSlotIds).size !== p.candidateSlotIds.length ||
    !Number.isSafeInteger(p.desiredCount) || p.desiredCount < 0 ||
    !isText(p.remarks) || p.remarks.length > 1000 ||
    (p.status === 'submitted' ?
      p.revision < 1 || p.desiredCount < 1 || p.desiredCount > p.candidateSlotIds.length :
      p.desiredCount !== 0 || p.candidateSlotIds.length !== 0 ||
      (p.status === 'unanswered' ? p.revision !== 0 : p.revision < 1))
  ) {
    throw new Error('申し込み情報を確認できません。教室へお問い合わせください。');
  }
  return { status: p.status, revision: p.revision, candidateSlotIds: [...p.candidateSlotIds],
    desiredCount: p.desiredCount, remarks: p.remarks };
}

// Flexible public view contract: only a trusted server snapshot may declare publication.
// The existing two-call reception flow is kept until the combined server adapter is wired.
export function readFlexiblePublication(view,courseId) {
  if (view?.bookingMode!=='flexible') return null;
  const invalid=()=>{throw Error('講習の確定情報を確認できません。教室へお問い合わせください。');};
  const b=view.booking;
  const combined=Object.hasOwn(view,'flexiblePublication');
  const cancellations=b?.cancellations===undefined?[]:b.cancellations;
  if(!Array.isArray(cancellations)||cancellations.length>200)invalid();
  if(!combined){
    if((b?.published?.length||0)>0 || (b?.confirmedCount||0)>0 || (b?.wishes?.length||0)>0 || (b?.changes?.length||0)>0 || cancellations.length>0) invalid();
    return null;
  }
  const snap=view.flexiblePublication;
  if(!isRecord(snap)||!['pending','published'].includes(snap.state)||snap.courseId!==courseId||
     view.course?.id!==courseId||!Array.isArray(view.course.periods))invalid();
  const preference=readPublicPreference({mode:'flexible',preference:snap.preference},courseId);
  const published=b?.published, changes=b?.changes;
  if(!Array.isArray(published)||!Array.isArray(changes)||!isConfirmedCount(b?.confirmedCount))invalid();
  const validSlot=id=>{
    if(typeof id!=='string'||!id.startsWith(courseId+'__'))return false;
    const m=/^(\d{4}-\d{2}-\d{2})__(0|[1-9]|1[01])$/.exec(id.slice(courseId.length+2));
    if(!m)return false;
    const time=Date.parse(m[1]+'T00:00:00Z');
    return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===m[1]&&
      !!view.course.periods[Number(m[2])];
  };
  if(published.some(x=>!isRecord(x)||!validSlot(x.slotId)||typeof x.subject!=='string'||!x.subject.trim()||x.subject.length>80)||
     new Set(published.map(x=>x.slotId)).size!==published.length||
     changes.some(x=>!isRecord(x)||typeof x.id!=='string'||!x.id||!validSlot(x.from)||!validSlot(x.to)||typeof x.ack!=='boolean')||
     new Set(changes.map(x=>x.id)).size!==changes.length||
     b.confirmedCount!==published.length||published.length>preference.desiredCount||
     (published.length>0&&(b.status!=='submitted'||preference.status!=='submitted'))||
     cancellations.some(x=>!isRecord(x)||!validSlot(x.slotId)||typeof x.subject!=='string'||!x.subject.trim()||x.subject.length>80)||
     published.length+cancellations.length>preference.desiredCount||
     (cancellations.length>0&&preference.status!=='submitted')||
     (snap.state==='pending'&&(published.length>0||changes.length>0||cancellations.length>0)))invalid();
  const resubmission=readResubmission(snap.resubmission);
  if(resubmission.allowed&&(snap.state!=='pending'||view.phase!=='open'||preference.status==='unanswered'))invalid();
  return {state:snap.state,preference,...(snap.resubmission===undefined?{}:{resubmission}),published:published.map(x=>({slotId:x.slotId,subject:x.subject})),
    changes:changes.map(x=>({id:x.id,from:x.from,to:x.to,ack:x.ack})),
    ...(cancellations.length?{cancellations:cancellations.map(x=>({slotId:x.slotId,subject:x.subject}))}:{})};
}
export function readResubmission(value){
  if(value===undefined)return {allowed:false};
  if(!isRecord(value)||typeof value.allowed!=='boolean'||
    (value.allowed&&!Number.isSafeInteger(value.expiresAtMs))||
    (value.allowed&&(value.expiresAtMs<=0||value.expiresAtMs>8640000000000000))||
    (!value.allowed&&Object.hasOwn(value,'expiresAtMs')))throw Error('再提出の許可情報を確認できません。');
  return value.allowed?{allowed:true,expiresAtMs:value.expiresAtMs}:{allowed:false};
}
export function flexibleCanChange(phase,publication,preference,now=Date.now()){
  if(phase!=='open'||publication?.state==='published'||!preference)return false;
  if(preference.status==='unanswered'&&preference.revision===0)return true;
  const grant=publication?.resubmission;
  return publication?.state==='pending'&&['submitted','declined'].includes(preference.status)&&
    preference.revision>0&&publication.preference?.revision===preference.revision&&
    publication.preference?.status===preference.status&&grant?.allowed===true&&
    Number.isSafeInteger(grant.expiresAtMs)&&now<=grant.expiresAtMs;
}
export function flexibleResponseAction(preference,decline=false){
  if(decline){if(preference?.status==='declined')throw Error('既に不参加で回答済みです。');return 'preferenceDecline';}
  if(preference?.status==='submitted')return 'preferenceChange';
  if(['unanswered','declined'].includes(preference?.status))return 'preferenceSubmit';
  throw Error('申し込み状態を確認してください。');
}
export function flexibleSlotLabel(slot,checked=false){
  if(checked)return '✓ 選択中';
  if(slot?.disabled)return '休講';
  return Number.isSafeInteger(slot?.remaining)&&slot.remaining>0?'選択可能':'空きなし';
}

export function flexiblePublicationCounts(publication) {
  if(publication?.state!=='published')throw Error('公開済み情報がありません。');
  const desired=publication.preference.desiredCount,published=publication.published.length,cancelled=(publication.cancellations||[]).length;
  if(![desired,published,cancelled].every(isConfirmedCount)||published+cancelled>desired)throw Error('講習の確定情報を確認できません。');
  return {desired,published,cancelled,missing:desired-published-cancelled};
}
