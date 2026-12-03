const test=require('node:test');const assert=require('node:assert/strict');
const load=()=>import('../placement-timetable-preview.js');
test('week uses Monday and crosses month boundaries',async()=>{const {weekDates}=await load();assert.deepEqual(weekDates('2026-12-01'),['2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05','2026-12-06']);});
test('date navigation uses calendar days',async()=>{const {shiftDate}=await load();assert.equal(shiftDate('2026-12-31',1),'2027-01-01');assert.throws(()=>shiftDate('2026-02-30',1));});
test('groups all assignments by date and period without dropping overload rows',async()=>{const {previewRows}=await load();const rows=[1,2,3].map(studentId=>({studentId,slotId:'c__2026-12-21__0'}));assert.deepEqual(previewRows(rows,'c').get('2026-12-21__0'),rows);});
test('rejects foreign and invalid slots',async()=>{const {previewRows}=await load();for(const slotId of ['other__2026-12-21__0','c__2026-02-30__0','c__2026-12-21__12'])assert.throws(()=>previewRows([{slotId}],'c'));});
