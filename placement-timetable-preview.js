// Read-only candidate timetable: same day/teacher and week/day axes as course editor.
const dayOk=s=>typeof s==='string' && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(Date.parse(s+'T00:00:00Z')) && new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
export function shiftDate(s,n) {
  if(!dayOk(s)||!Number.isInteger(n)) throw Error('Invalid date');
  const d=new Date(s+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);
}
export function weekDates(s) {
  if(!dayOk(s)) throw Error('Invalid date');
  const w=new Date(s+'T00:00:00Z').getUTCDay();
  const first=shiftDate(s,-((w+6)%7));return Array.from({length:7},(_,i)=>shiftDate(first,i));
}
export function previewRows(rows,courseId) {
  const result=new Map();
  for(const r of rows){
    const prefix=courseId+'__';
    if(typeof r.slotId!=='string'||!r.slotId.startsWith(prefix))throw Error('Invalid slot');
    const m=/^(\d{4}-\d{2}-\d{2})__(0|[1-9]|1[01])$/.exec(r.slotId.slice(prefix.length));
    if(!m||!dayOk(m[1]))throw Error('Invalid slot');
    const key=m[1]+'__'+m[2];if(!result.has(key))result.set(key,[]);result.get(key).push(r);
  }
  return result;
}
const el=(d,t,c,s)=>{const x=d.createElement(t);if(c)x.className=c;if(s!==undefined)x.textContent=String(s);return x;};
const dateLabel=s=>{const d=new Date(s+'T00:00:00Z');return (d.getUTCMonth()+1)+'/'+d.getUTCDate()+'（'+'日月火水木金土'[d.getUTCDay()]+'）';};
export function mountPlacementPreview(doc,{course,courseId,rows,roster,teachers,slots,preferences,blocked=false}){
  const host=el(doc,'div','placement-preview');
  if(!course||!dayOk(course.startDate)||!dayOk(course.endDate)||course.startDate>course.endDate||
     !Array.isArray(course.periods)||!course.periods.length||course.periods.length>12){
    host.append(el(doc,'p','muted','講習期間・時間帯を確認できません。再読み込みしてください。'));return host;
  }
  const indexed=previewRows(rows,courseId),students=new Map(roster.map(x=>[x.id,x]));
  const staff=new Map(teachers.filter(t=>t.role!=='owner').map(t=>[t.id,t]));
  for(const r of rows)if(!staff.has(r.teacherUid))staff.set(r.teacherUid,{id:r.teacherUid,name:r.teacherUid});
  const slotMap=new Map(slots.map(x=>[x.id,x]));
  const state=preferences||{date:course.startDate,mode:'day'};
  if(!dayOk(state.date)||state.date<course.startDate||state.date>course.endDate)state.date=course.startDate;
  if(!['day','week'].includes(state.mode))state.mode='day';
  const tools=el(doc,'div','placement-preview-toolbar');
  const mode=el(doc,'div','placement-preview-modes');mode.setAttribute('role','group');mode.setAttribute('aria-label','表示切替');
  function btn(label,fn){const b=el(doc,'button','secondary',label);b.type='button';b.disabled=blocked;b.addEventListener('click',fn);return b;}
  const day=btn('日別・講師列',()=>{state.mode='day';draw();});
  const week=btn('週別・曜日列',()=>{state.mode='week';draw();});
  mode.append(day,week);
  const pager=el(doc,'div','placement-preview-pager');
  const prev=btn('‹',()=>move(-1)),next=btn('›',()=>move(1));
  prev.setAttribute('aria-label','前の表示期間');next.setAttribute('aria-label','次の表示期間');
  const date=el(doc,'input');date.type='date';date.min=course.startDate;date.max=course.endDate;date.disabled=blocked;date.setAttribute('aria-label','表示日');
  date.addEventListener('change',()=>{if(dayOk(date.value)&&date.value>=course.startDate&&date.value<=course.endDate)state.date=date.value;draw();});
  pager.append(prev,date,next);tools.append(mode,pager);host.append(tools);
  host.append(el(doc,'p','muted','閲覧専用・この案の配置人数を表示します。灰色：勤務希望なし／情報なし、赤色：受付不可。'));
  const wrap=el(doc,'div','editor-grid-wrap');wrap.tabIndex=0;wrap.setAttribute('role','region');wrap.setAttribute('aria-label','配置案の時間割');host.append(wrap);
  function move(n){const v=shiftDate(state.date,n*(state.mode==='day'?1:7));state.date=v<course.startDate?course.startDate:v>course.endDate?course.endDate:v;draw();}
  function draw(){
    date.value=state.date;day.setAttribute('aria-pressed',String(state.mode==='day'));week.setAttribute('aria-pressed',String(state.mode==='week'));
    prev.disabled=blocked||state.date<=course.startDate;next.disabled=blocked||state.date>=course.endDate;
    const isDay=state.mode==='day', cols=isDay?[...staff.values()]:weekDates(state.date);
    const table=el(doc,'table','editor-grid');table.style.minWidth=Math.max(790,125+150*cols.length)+'px';
    const head=el(doc,'thead'),hr=el(doc,'tr');
    const title=el(doc,'th','editor-period-heading',isDay?dateLabel(state.date):'授業時間');title.scope='col';hr.append(title);
    for(const c of cols){const th=el(doc,'th','',isDay?(c.name||c.id):dateLabel(c));th.scope='col';hr.append(th);}head.append(hr);table.append(head);
    const body=el(doc,'tbody');
    course.periods.forEach((p,i)=>{
      const tr=el(doc,'tr'),th=el(doc,'th','editor-period-heading',i+1+'限');th.scope='row';th.append(el(doc,'div','',p.start+'〜'+p.end));tr.append(th);
      for(const col of cols){
        const d=isDay?state.date:col,key=d+'__'+i,slot=slotMap.get(courseId+'__'+key),cell=el(doc,'td','editor-slot');
        const contained=(indexed.get(key)||[]).filter(r=>!isDay||r.teacherUid===col.id);
        const outside=d<course.startDate||d>course.endDate;
        const unavailable=isDay&&(!Array.isArray(col.slots)||!col.slots.includes(d+'_'+i));
        const closed=outside||slot?.disabled===true;
        if(closed)cell.classList.add('is-closed');else if(unavailable||!slot)cell.classList.add('is-unavailable');
        const note=outside?'期間外':slot?.disabled===true?'受付不可':!slot?'枠情報なし':unavailable?'勤務希望なし／不明':'この案 '+contained.length+'人';
        cell.append(el(doc,'div','editor-slot-note',note));
        const bag=el(doc,'div','editor-slot-bag');
        for(const r of contained){const st=students.get(r.studentId),card=el(doc,'div','editor-lesson');
          card.append(el(doc,'strong','',[st?.grade,st?.name||r.studentId].filter(Boolean).join(' ')),
            el(doc,'small','',r.subject+' / '+(staff.get(r.teacherUid)?.name||r.teacherUid)));bag.append(card);}
        cell.append(bag);if(!contained.length&&!closed&&!unavailable&&slot)cell.append(el(doc,'div','editor-slot-empty','—'));tr.append(cell);
      }body.append(tr);
    });table.append(body);wrap.replaceChildren(table);
  }
  draw();return host;
}
