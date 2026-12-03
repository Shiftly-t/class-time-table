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
export function mountPlacementPreview(doc,{course,courseId,rows,roster,teachers,slots,preferences,blocked=false,editing=null}){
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
  const keyOf=r=>JSON.stringify([r.studentId,r.slotId,r.teacherUid,r.subject]);
  const fixed=new Set((editing?.fixed||[]).map(keyOf)),locks=new Set((editing?.manualLocks||[]).map(keyOf));
  let selected=null, adding=null, drag=null, suppressClick=false;
  const locked=r=>fixed.has(keyOf(r))||locks.has(keyOf(r));
  let editStatus=null, removeBtn=null,lockBtn=null;
  function updateSelection(){
    if(!editing)return;
    editStatus.textContent=selected?(locked(selected)?'固定中の授業を選択しています':'移動先のマスをタップ、またはドラッグしてください'):
      adding?'追加先のマスを選択してください':'授業を選択して移動・固定・削除できます。';
    removeBtn.disabled=blocked||!selected||locked(selected);
    lockBtn.disabled=blocked||!selected||fixed.has(keyOf(selected));
    lockBtn.textContent=selected&&locks.has(keyOf(selected))?'固定解除':'授業を固定';
    wrap.querySelectorAll('[data-placement-row]').forEach(card=>{
      const on=!!selected&&card.dataset.placementRow===keyOf(selected);card.classList.toggle('selected',on);card.setAttribute('aria-pressed',String(on));
    });
  }
  function choose(row){if(blocked)return;selected=row;adding=null;updateSelection();}
  function target(cell){
    if(!editing||blocked||!cell||cell.dataset.target!=='yes')return;
    const src=selected||adding;if(!src||selected&&locked(selected))return;
    const uid=cell.dataset.teacher||src.teacherUid;if(!uid)return;
    const next={studentId:src.studentId,teacherUid:uid,subject:src.subject,slotId:cell.dataset.slotId};
    if(selected&&keyOf(selected)===keyOf(next))return;
    const st=editing.students.find(x=>x.studentId===src.studentId);
    if(!st?.candidateSlotIds.includes(next.slotId)) {editStatus.textContent='生徒の希望日時に含まれていません。';return;}
    const old=selected;
    if(!old){editing.add(next);return;}
    editing.move(old,next);
  }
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
  host.append(el(doc,'p','muted',editing?'下書き編集・灰色：勤務希望なし／情報なし、赤色：受付不可。定員超過は警告付きで保存できます。':'閲覧専用・この案の配置人数を表示します。灰色：勤務希望なし／情報なし、赤色：受付不可。'));
  if(editing){
    editStatus=el(doc,'p','placement-edit-status');editStatus.setAttribute('role','status');host.append(editStatus);
    const bar=el(doc,'div','placement-preview-toolbar');
    removeBtn=btn('授業を削除',()=>{if(selected&&!locked(selected)&&doc.defaultView.confirm('選択した授業を下書きから削除しますか？'))editing.remove(selected);});
    lockBtn=btn('授業を固定',()=>{if(selected&&!fixed.has(keyOf(selected)))editing.lock(selected,!locks.has(keyOf(selected)));});
    const cancel=btn('選択解除',()=>{selected=null;adding=null;updateSelection();});bar.append(lockBtn,removeBtn,cancel);
    const addBox=el(doc,'details');addBox.append(el(doc,'summary','','授業を追加'));
    const stSelect=el(doc,'select'),subjectSelect=el(doc,'select');stSelect.setAttribute('aria-label','生徒');subjectSelect.setAttribute('aria-label','科目');
    stSelect.disabled=subjectSelect.disabled=blocked;
    const opt=(value,label)=>{const o=el(doc,'option','',label);o.value=value;return o;};
    stSelect.append(opt('','生徒を選択'));
    for(const s of editing.students)stSelect.append(opt(s.studentId,students.get(s.studentId)?.name||s.studentId));
    function subjects(){subjectSelect.replaceChildren(opt('','科目を選択'));const st=editing.students.find(x=>x.studentId===stSelect.value);
      for(const q of st?.subjectCounts||[])subjectSelect.append(opt(q.subject,q.subject));}
    stSelect.addEventListener('change',subjects);subjects();
    const addBtn=btn('追加先を選択',()=>{if(!stSelect.value||!subjectSelect.value)return;
      if(state.mode!=='day'){state.mode='day';draw();}
      selected=null;adding={studentId:stSelect.value,subject:subjectSelect.value};updateSelection();});
    addBox.append(stSelect,subjectSelect,addBtn);host.append(bar,addBox);
  }
  const wrap=el(doc,'div','editor-grid-wrap');wrap.tabIndex=0;wrap.setAttribute('role','region');wrap.setAttribute('aria-label','配置案の時間割');host.append(wrap);
  if(editing)host.classList.add('placement-editable');
  wrap.addEventListener('scroll',()=>{state.scrollLeft=wrap.scrollLeft;state.scrollTop=wrap.scrollTop;});
  function move(n){const v=shiftDate(state.date,n*(state.mode==='day'?1:7));state.date=v<course.startDate?course.startDate:v>course.endDate?course.endDate:v;draw();}
  function draw(){
    date.value=state.date;day.setAttribute('aria-pressed',String(state.mode==='day'));week.setAttribute('aria-pressed',String(state.mode==='week'));
    prev.disabled=blocked||state.date<=course.startDate;next.disabled=blocked||state.date>=course.endDate;
    const isDay=state.mode==='day', cols=isDay?[...staff.values()]:weekDates(state.date);
    const left=state.scrollLeft||0,top=state.scrollTop||0;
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
        if(editing&&!closed&&!unavailable&&slot){cell.dataset.target='yes';cell.dataset.slotId=slot.id;if(isDay)cell.dataset.teacher=col.id;cell.addEventListener('click',()=>target(cell));}
        const note=outside?'期間外':slot?.disabled===true?'受付不可':!slot?'枠情報なし':unavailable?'勤務希望なし／不明':'この案 '+contained.length+'人';
        cell.append(el(doc,'div','editor-slot-note',note));
        const bag=el(doc,'div','editor-slot-bag');
        for(const r of contained){const st=students.get(r.studentId),card=el(doc,editing?'button':'div','editor-lesson');
          if(editing){
            card.type='button';card.disabled=blocked;card.dataset.placementRow=keyOf(r);
            if(locked(r)){card.classList.add('placement-locked');card.append(el(doc,'small','',fixed.has(keyOf(r))?'変更不可・固定':'固定済み'));}
            card.addEventListener('click',event=>{event.stopPropagation();if(suppressClick){suppressClick=false;return;}choose(r);});
            if(!locked(r)&&!blocked){
              card.addEventListener('pointerdown',e=>{if(e.button!==0)return;suppressClick=false;drag={id:e.pointerId,x:e.clientX,y:e.clientY,moved:false,cell:null};try{card.setPointerCapture(e.pointerId);}catch{}});
              card.addEventListener('pointermove',e=>{if(drag?.id!==e.pointerId)return;
                if(!drag.moved&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<9)return;
                drag.moved=true;card.classList.add('dragging');
                drag.cell?.classList.remove('is-target');
                const cell=doc.elementFromPoint(e.clientX,e.clientY)?.closest('td[data-target="yes"]');
                drag.cell=cell&&wrap.contains(cell)?cell:null;drag.cell?.classList.add('is-target');
              });
              card.addEventListener('pointerup',e=>{if(drag?.id!==e.pointerId)return;const d=drag;drag=null;d.cell?.classList.remove('is-target');card.classList.remove('dragging');
                if(d.moved){suppressClick=true;choose(r);if(d.cell)target(d.cell);}
                else if(e.pointerType==='touch'){e.preventDefault();choose(r);}
              });
              card.addEventListener('pointercancel',()=>{drag?.cell?.classList.remove('is-target');drag=null;card.classList.remove('dragging');});
            }
          }
          card.append(el(doc,'strong','',[st?.grade,st?.name||r.studentId].filter(Boolean).join(' ')),
            el(doc,'small','',r.subject+' / '+(staff.get(r.teacherUid)?.name||r.teacherUid)));bag.append(card);}
        cell.append(bag);if(!contained.length&&!closed&&!unavailable&&slot)cell.append(el(doc,'div','editor-slot-empty','—'));
        if(editing&&cell.dataset.target==='yes'){const dest=btn('このマスへ',e=>target(cell));dest.classList.add('placement-destination');dest.addEventListener('click',e=>e.stopPropagation());cell.append(dest);}tr.append(cell);
      }body.append(tr);
    });table.append(body);wrap.replaceChildren(table);wrap.scrollLeft=left;wrap.scrollTop=top;updateSelection();
  }
  draw();return host;
}
