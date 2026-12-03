const assert = require('node:assert/strict');
const { test } = require('node:test');
const load = () => import('../provisional-reception-contract.js');

const courseId = 'course-a';
const slotId = courseId + '__2026-12-03__11';
const view = {
  protocolVersion: 2,
  courseId,
  sourceRevision: 42,
  threshold: null,
  dynamicDemandControl: true,
  editable: true,
  provisionalState: 'current',
  provisional: {
    computedAtMs: Date.UTC(2026, 11, 3),
    summary: { desired: 4, assigned: 3, missing: 1 },
    score: { regularMatches: 1, regularEvaluated: 2 },
    workload: { newTeacherDays: 1, extraSpanMinutes: 55, netGapPeriods: -1 },
  },
  slots: [{ id: slotId, override: null, assigned: 3, reason: 'balance', disabled: false }],
};

test('access requires the explicit protocol and QA management role', async () => {
  const { provisionalReceptionAvailable: allowed } = await load();
  const access = { isQa: true, role: 'admin', capabilities: { protocolVersion: 2, provisionalReceptionEnabled: true } };
  assert.equal(allowed(access), true);
  assert.equal(allowed({ ...access, role: 'owner' }), true);
  assert.equal(allowed({ ...access, role: 'employee' }), false);
  assert.equal(allowed({ ...access, isQa: false }), false);
  assert.equal(allowed({ ...access, capabilities: { ...access.capabilities, provisionalReceptionEnabled: false } }), false);
  assert.equal(allowed({ ...access, capabilities: { ...access.capabilities, protocolVersion: 1 } }), false);
});

test('view rejects mismatched courses, malformed metrics and stale counts', async () => {
  const { validProvisionalReceptionView: valid } = await load();
  assert.equal(valid(view, courseId), true);
  assert.equal(valid(view, 'course-b'), false);
  assert.equal(valid({ ...view, editable: 'true' }, courseId), false);
  assert.equal(valid({ ...view, slots: [...view.slots, view.slots[0]] }, courseId), false);
  assert.equal(valid({ ...view, slots: [{ ...view.slots[0], id: 'course-b__2026-12-03__11' }] }, courseId), false);
  assert.equal(valid({ ...view, provisional: { ...view.provisional, summary: { desired: 3, assigned: 3, missing: 1 } } }, courseId), false);
  assert.equal(valid({ ...view, provisionalState: 'stale' }, courseId), false);
  const stale = { ...view, provisionalState: 'stale', provisional: null };
  assert.equal(valid(stale, courseId), false);
  assert.equal(valid({ ...stale, slots: [{ ...view.slots[0], assigned: null, reason: null }] }, courseId), true);
});

test('a mutation receipt binds the action, course, slot, state, request and revision', async () => {
  const { provisionalReceptionMutationResult: valid, provisionalReceptionSlot, provisionalReceptionPolicy } = await load();
  const request = { action: provisionalReceptionSlot, courseId, slotId, override: 'closed', expectedSourceRevision: 42, requestId: 'request-a' };
  const base = { protocolVersion: 2, status: 'PROVISIONAL_RECEPTION_UPDATED', ok: true, sourceRevision: 43 };
  const receipt = { ...request, ...base };
  assert.equal(valid(receipt, request), true);
  for (const mismatch of [{ sourceRevision: 42 }, { courseId: 'course-b' }, { requestId: 'request-b' },
    { action: provisionalReceptionPolicy }, { slotId: 'course-a__2026-12-03__10' }, { override: 'open' }]) {
    assert.equal(valid({ ...receipt, ...mismatch }, request), false);
  }
  const reset = { action: provisionalReceptionPolicy, courseId, threshold: null, expectedSourceRevision: 42, requestId: 'request-b' };
  assert.equal(valid({ ...reset, ...base }, reset), true);
  assert.equal(valid({ ...reset, ...base, threshold: 85 }, reset), false);
});

test('transport does not add request IDs to reads and preserves ambiguous mutations for lookup', async () => {
  const { provisionalReceptionPolicy, provisionalReceptionView } = await load();
  const { createBookingTransport } = await import('../booking-transport.js');
  const calls = [];
  const transport = createBookingTransport({
    getSession: () => 'staff',
    newRequestId: () => 'request-a',
    call: async (request) => {
      calls.push(request);
      if (request.action === provisionalReceptionView) return { data: view };
      if (request.action === 'requestStatus') return { data: { protocolVersion: 2, committed: true } };
      return { data: { ok: true } };
    },
  });
  const read = { action: provisionalReceptionView, courseId };
  await transport.call(read);
  assert.deepEqual(calls[0], read);
  const write = { action: provisionalReceptionPolicy, courseId, threshold: 90, expectedSourceRevision: 42 };
  await assert.rejects(transport.call(write));
  assert.deepEqual(calls[1], { ...write, requestId: 'request-a' });
  await assert.rejects(transport.call(write));
  assert.equal(calls.length, 2);
  await transport.confirmPending();
  assert.deepEqual(calls[2], { action: 'requestStatus', courseId, targetRequestId: 'request-a' });
  assert.equal(transport.hasPending(), false);
});
