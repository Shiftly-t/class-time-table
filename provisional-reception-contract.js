export const provisionalReceptionView = 'provisionalReceptionViewCandidate';
export const provisionalReceptionSlot = 'provisionalReceptionSlotCandidate';
export const provisionalReceptionPolicy = 'provisionalReceptionPolicyCandidate';

const natural = (value) => Number.isSafeInteger(value) && value >= 0;
const states = new Set(['current', 'waiting', 'running', 'stale', 'failed', 'formal', 'inactive']);
const reasons = new Set([null, 'available', 'closed', 'capacity', 'balance']);
const validSlotId = (value, courseId) => typeof value === 'string' && typeof courseId === 'string' && courseId.length > 0 &&
  value.startsWith(courseId + '__') && /^\d{4}-\d{2}-\d{2}__(?:[0-9]|1[01])$/.test(value.slice(courseId.length + 2));
export const validReceptionOverride = (value) => value === null || value === 'open' || value === 'closed';
export const validReceptionThreshold = (value) => value === null || (natural(value) && value >= 50 && value <= 100);

export function provisionalReceptionAvailable({ isQa, role, capabilities }) {
  return isQa === true && ['owner', 'admin'].includes(role) &&
    capabilities?.protocolVersion === 2 && capabilities.provisionalReceptionEnabled === true;
}

function validProvisionalMetrics(value) {
  const { summary, score, workload } = value || {};
  return natural(value?.computedAtMs) && value.computedAtMs > 0 && value.computedAtMs <= 8.64e15 &&
    natural(summary?.desired) && natural(summary?.assigned) && natural(summary?.missing) &&
    summary.desired === summary.assigned + summary.missing &&
    natural(score?.regularMatches) && natural(score?.regularEvaluated) &&
    score.regularMatches <= score.regularEvaluated && score.regularEvaluated <= summary.assigned &&
    natural(workload?.newTeacherDays) && natural(workload?.extraSpanMinutes) &&
    Number.isSafeInteger(workload?.netGapPeriods);
}

export function validProvisionalReceptionView(value, courseId) {
  if (typeof courseId !== 'string' || !courseId || value?.protocolVersion !== 2 || value.courseId !== courseId ||
      !natural(value.sourceRevision) || !validReceptionThreshold(value.threshold) ||
      typeof value.dynamicDemandControl !== 'boolean' || typeof value.editable !== 'boolean' ||
      !states.has(value.provisionalState) || !Array.isArray(value.slots) || value.slots.length > 6000) return false;
  const current = value.provisionalState === 'current';
  return (current ? validProvisionalMetrics(value.provisional) : value.provisional === null) &&
    new Set(value.slots.map((slot) => slot?.id)).size === value.slots.length &&
    value.slots.every((slot) => slot && validSlotId(slot.id, courseId) &&
      validReceptionOverride(slot.override) && typeof slot.disabled === 'boolean' &&
      (current ? slot.assigned === null || natural(slot.assigned) : slot.assigned === null) &&
      reasons.has(slot.reason));
}

export function provisionalReceptionMutationResult(value, request) {
  const slot = request.action === provisionalReceptionSlot;
  if (!slot && request.action !== provisionalReceptionPolicy) return undefined;
  if (value?.status !== 'PROVISIONAL_RECEPTION_UPDATED' || value.protocolVersion !== 2 ||
      value.ok !== true || value.action !== request.action || value.courseId !== request.courseId ||
      typeof request.requestId !== 'string' || value.requestId !== request.requestId ||
      !natural(request.expectedSourceRevision) || !natural(value.sourceRevision) ||
      value.sourceRevision !== request.expectedSourceRevision + 1) return false;
  return slot
    ? validSlotId(value.slotId, request.courseId) && value.slotId === request.slotId &&
      validReceptionOverride(request.override) && value.override === request.override
    : validReceptionThreshold(request.threshold) && value.threshold === request.threshold;
}
