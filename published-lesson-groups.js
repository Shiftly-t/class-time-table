// Group consecutive period indices on the same date, not merely the same day.
const clock=s=>typeof s==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);
export function groupPublishedLessons(entries,courseId,periods,slots=[]){
  const invalid=()=>{throw Error('公開された授業の時間を確認できません。教室へお問い合わせください。');};
  if(!Array.isArray(entries)||!Array.isArray(periods)||!Array.isArray(slots))invalid();
  const prefix=courseId+'__',byId=new Map(slots.map(s=>[s.id,s])),seen=new Set();
  const sorted=entries.map(e=>{
    if(typeof e?.slotId!=='string'||!e.slotId.startsWith(prefix)||seen.has(e.slotId)||typeof e.subject!=='string'||!e.subject.trim())invalid();
    seen.add(e.slotId);
    const m=/^(\d{4}-\d{2}-\d{2})__(0|[1-9]|1[01])$/.exec(e.slotId.slice(prefix.length));
    if(!m)invalid();
    const date=m[1],index=Number(m[2]),day=new Date(date+'T00:00:00Z');
    if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==date||!periods[index])invalid();
    // Published lessons remain visible when a slot disappears from new reception.
    const slot=byId.get(e.slotId);
    if(slot&&slot.date!==date)invalid();
    const {start,end}=slot||periods[index];
    if(!clock(start)||!clock(end)||start>=end)invalid();
    return {date,index,start,end,subject:e.subject};
  }).sort((a,b)=>a.date.localeCompare(b.date)||a.index-b.index);
  const days=[];
  for(const lesson of sorted){
    let day=days.at(-1);
    if(!day||day.date!==lesson.date){day={date:lesson.date,count:0,groups:[]};days.push(day);}
    let group=day.groups.at(-1),last=group?.lessons.at(-1);
    if(!last||last.index+1!==lesson.index){group={count:0,lessons:[]};day.groups.push(group);}
    else if(last.end>lesson.start)invalid();
    group.lessons.push({index:lesson.index,start:lesson.start,end:lesson.end,subject:lesson.subject});
    group.count++;day.count++;
  }
  return days;
}
