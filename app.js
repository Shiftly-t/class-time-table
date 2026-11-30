import { installWorkspaceDashboard } from './workspace-dashboard.js';
import { createWorkspaceSubscriptions } from './workspace-subscriptions.js';
import { emptySessionRecords, emptyTeacherWorkRecords, emptyWorkspaceRecords } from './workspace-state.js';
import { installWorkspaceMessages } from './workspace-messages.js';
import { installWorkspaceScroll, revealActiveWorkspaceTab } from './workspace-scroll.js';
import { sameCourseStructure, assertCourseStructureEditable } from './course-structure.js';
import { installHelpGuide } from './help-guide.js?v=20261126-tutorial-modal';
import { createAuthorityCommands } from './authority-commands.js';
import { isWithdrawn, canReceiveLesson } from './student-enrollment.js';
import { gradeInfo, academicYearJST, displayStudentGrade } from './student-grade.js';
import {
  dateKey,
  datePlus,
  japanDateKey as todayKey,
  localDateFromKey,
  prettyDate,
  shiftMonth,
  startOfWeek,
  WEEKDAYS,
} from './calendar-date.js';
import { automaticClosure, schoolClosureForDate } from './school-calendar.js';
import {
  CLASS_PERIODS,
  courseDisplayName,
  courseForDate,
  coursesOverlapOnDate,
  everySlot,
  formatRegular,
  resolveLessonById,
  resolveLessonsOnDate,
  slotDescription,
  splitLessonForDisplay,
  upcomingVisits,
} from './timetable.js';
import {
  canConfirmPlacementReset,
  createSeasonalAuthorityClient,
  describeSeasonalOperationFailure,
} from './seasonal-authority-client.js?v=prod-ranking-20261126-a';
import { createBookingTransport } from './booking-transport.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  query,
  where,
  setDoc,
  deleteDoc,
  updateDoc,
  onSnapshot,
  serverTimestamp,
  writeBatch,
  runTransaction,
  increment,
  arrayUnion,
  Timestamp,
  orderBy,
  limit,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import * as config from './config.js';
import { firebaseTargetForPage, resolveRankingCallableNames } from './firebase-target.js';
import { bookingAppCheckSiteKey } from './booking-config.js';
import { createNormalAuthorityClient } from './normal-authority-client.js?v=qa-errorui-20261119-01';
import { installNormalEditor } from './normal-editor.js?v=prod-ui-20261124-schedule-first';
import { installTeacherWorkPage } from './teacher-work.js?v=prod-ui-20261126-date-browsing';
import { installSharedDatePicker } from './shared-date-picker.js?v=20261126-ux3';
import { installMenuScrollHint } from './menu-scroll-hint.js?v=20261126-static';
import { installWorkspaceDialogs } from './workspace-dialogs.js';
import { readDisplayPreferences, writeDisplayPreferences } from './workspace-ux.js?v=20261126-ux2';
import {
  getFunctions,
  httpsCallable,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js';
import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app-check.js';

// Firebase initialization and API clients
const { firebaseConfig, teacherWorkFeatureEnabled, normalAuthorityApiEnabled } = config;
const { databaseId, functionsRegion, callableNames } = firebaseTargetForPage(config, bookingAppCheckSiteKey);
const fbApp = initializeApp(firebaseConfig);
if (bookingAppCheckSiteKey && !bookingAppCheckSiteKey.startsWith('REPLACE_')) {
  initializeAppCheck(fbApp, {
    provider: new ReCaptchaEnterpriseProvider(bookingAppCheckSiteKey),
    isTokenAutoRefreshEnabled: true,
  });
}
const functions = getFunctions(fbApp, functionsRegion);
const bookingAdminCallable = httpsCallable(functions, callableNames.bookingAdmin);
const bookingEditorTransport = createBookingTransport({
  call: bookingAdminCallable,
  getSession: () => state.user?.uid,
});
const bookingEditorCall = (fields) => bookingEditorTransport.call(fields);
const teacherSubjectTransport = createBookingTransport({
  call: bookingAdminCallable,
  getSession: () => state.user?.uid,
});
const normalAuthorityCall = httpsCallable(functions, callableNames.normalAuthority);
const normalAuthority = createNormalAuthorityClient({
  enabled: normalAuthorityApiEnabled,
  call: normalAuthorityCall,
  getSession: () => state.user?.uid,
});
const seasonalAuthority = createSeasonalAuthorityClient({
  enabled: normalAuthorityApiEnabled,
  call: httpsCallable(functions, callableNames.seasonalAuthority),
  getSession: () => state.user?.uid,
});
const commands = createAuthorityCommands({ normal: normalAuthority, seasonal: seasonalAuthority });
const normalEditorCommands = { ...normalAuthority, saveDay: commands.saveDay, saveWork: commands.saveWork };
const auth = getAuth(fbApp);
const db = databaseId ? getFirestore(fbApp, databaseId) : getFirestore(fbApp);
const $ = (id) => document.getElementById(id);
// 既存HTMLのrequired属性を解除（教科は文字列として空欄保存する）。
for (const id of ['lessonSubject', 'editorNewSubject']) {
  const el = $(id);
  if (el) {
    el.required = false;
    el.placeholder = '未入力でも保存できます';
    const label = el.closest('label');
    if (label?.firstChild?.nodeType === Node.TEXT_NODE) label.firstChild.textContent = '教科（任意）';
  }
}
const isOwner = () => state.profile?.role === 'owner';
const isManagementRole = (role) => role === 'owner' || role === 'admin';
// 管理権限とは別に、担当講師として割り当て可能なロールを限定する。
const isAssignableTeacher = (role) => role === 'employee' || role === 'admin';
const isAdmin = () => isManagementRole(state.profile?.role);
// Application state
const dashboardReady = { students: false, people: false };
const maintenanceState = {
  loaded: false,
  readError: false,
  enabled: false,
  message: '',
  version: '',
  updatedAt: null,
  startedAt: null,
  unsub: null,
  dataStarted: false,
  history: [],
  busy: false,
};
const state = {
  user: null,
  profile: null,
  date: todayKey(),
  scheduleView: 'day',
  page: '',
  activeLesson: null,
  ...emptyWorkspaceRecords(),
  ...emptyTeacherWorkRecords(teacherWorkFeatureEnabled),
  ...emptySessionRecords(),
};
installHelpGuide({ getRole: () => state.profile?.role, getUser: () => state.user?.uid });
// Derive sticky offsets from the actual bars, including role/device-specific wrapping.
{
  const header = $('stickySiteHeader'),
    menu = document.querySelector('#appPanel > .welcome-line');
  const syncBars = () => {
    const root = document.documentElement;
    root.style.setProperty(
      '--shiftly-header-height',
      Math.ceil(header.getBoundingClientRect().height) + 'px',
    );
    root.style.setProperty('--shiftly-menu-height', Math.ceil(menu.getBoundingClientRect().height) + 'px');
  };
  const syncConnectionWarning = () => {
    $('connectionWarning').hidden = navigator.onLine !== false;
    syncBars();
  };
  window.addEventListener('online', syncConnectionWarning);
  window.addEventListener('offline', syncConnectionWarning);
  syncConnectionWarning();
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(syncBars);
    observer.observe(header);
    observer.observe(menu);
  }
  window.addEventListener('resize', syncBars, { passive: true });
}
let regularEditor = null;
let teacherWorkPage = null;
const closureCalendarView = { month: todayKey().slice(0, 7), selected: todayKey() };
const collator = new Intl.Collator('ja-JP', { numeric: true, sensitivity: 'base' });
function displayLessonGrade(lesson) {
  const student = state.students.find((s) => s.id === lesson.studentId);
  return student ? displayStudentGrade(student, lesson.date) : lesson.grade || '';
}

function sortedStudents(students, search, level, sort) {
  const term = (search || '').trim().toLocaleLowerCase('ja');
  const list = students.filter((s) => {
    if (isWithdrawn(s) && !$('includeWithdrawn')?.checked) return false;
    if (level !== 'all' && gradeInfo(displayStudentGrade(s)).level !== level) return false;
    return [s.name, displayStudentGrade(s), s.grade, s.school, s.textbook, s.remarks, s.regular].some((v) =>
      String(v || '')
        .toLocaleLowerCase('ja')
        .includes(term),
    );
  });
  const name = (a, b) => collator.compare(a.name || '', b.name || '');
  list.sort((a, b) => {
    const ag = gradeInfo(displayStudentGrade(a)),
      bg = gradeInfo(displayStudentGrade(b));
    if (sort === 'nameAsc') return name(a, b);
    if (sort === 'nameDesc') return name(b, a);
    if (sort === 'schoolAsc') return collator.compare(a.school || '', b.school || '') || name(a, b);
    if (sort === 'lessonCountDesc') return everySlot(b).length - everySlot(a).length || name(a, b);
    const gradeOrder =
      ag.rank - bg.rank ||
      ag.year - bg.year ||
      collator.compare(displayStudentGrade(a), displayStudentGrade(b)) ||
      name(a, b);
    return sort === 'gradeDesc' ? -gradeOrder : gradeOrder;
  });
  return list;
}
function regularDescription(student) {
  const slots = everySlot(student);
  if (!slots.length) return student.regular || '―';
  return slots
    .sort((a, b) => Number(a.weekday) - Number(b.weekday) || a.start.localeCompare(b.start))
    .map((slot) => {
      const teacher = state.people.find((p) => p.id === slot.teacherUid);
      return `${slotDescription(slot)}　${slot.subject || ''} / ${teacher?.name || '担当未登録'}`;
    })
    .join('\n');
}

function teacherWorkDataReady() {
  return (
    !teacherWorkFeatureEnabled ||
    (state.teacherWeeklyWorkStatus === 'ready' && state.teacherDateWorkStatus === 'ready')
  );
}
function isTeacherAbsentForLesson(entry) {
  if (entry?.courseId || entry?.status === 'cancelled' || !entry?.date || !entry?.teacherUid) return false;
  const record = state.teacherAbsences?.[`${entry.date}_${entry.teacherUid}`];
  const periods = CLASS_PERIODS.filter((p) => entry.start < p.end && entry.end > p.start);
  return (
    periods.some(
      (p) =>
        record?.absentPeriods?.includes(p.number) === true ||
        (teacherWorkDataReady() && teacherWorkPage?.works(entry.teacherUid, entry.date, p.number) === false),
    ) ||
    (!periods.length &&
      teacherWorkDataReady() &&
      teacherWorkPage?.works(entry.teacherUid, entry.date, 0) === false)
  );
}
const courseFor = (date) => courseForDate(state.courses, date);
const hasCourseConflict = (date) => coursesOverlapOnDate(state.courses, date);
const lessonsOnDate = (date) => resolveLessonsOnDate(state, date, todayKey());
const lessonById = (id) => resolveLessonById(state, id, todayKey());
const closureFor = (date) => schoolClosureForDate(state, date);
const explicitClosureFor = (date) => state.closures[date] || null;
const openDayFor = (date) => state.openDays[date] || null;
const examFor = (date) => state.examEvents[date] || null;

const {
  showMessage,
  trapError,
  reset: resetWorkspaceMessages,
} = installWorkspaceMessages({
  messageHost: $('message'),
  seasonalAuthority,
  bookingTransport: bookingEditorTransport,
  normalAuthority,
});
function resetAuthorityClients() {
  seasonalAuthority.reset();
  bookingEditorTransport.reset();
  normalAuthority.reset();
  resetWorkspaceMessages();
}

function make(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
function cell(row, value, className = '') {
  const td = make('td', className, value);
  row.append(td);
  return td;
}
const { showDialog, closeDialog, closeAllDialogs, hasOpenDialogDraft, enableOneTapSave, captureOpening } =
  installWorkspaceDialogs(document, window);

['studentForm', 'lessonForm', 'memoForm', 'closureForm', 'courseForm', 'courseDeadlineForm'].forEach(
  enableOneTapSave,
);

// ────────────────────────────────────────────────────────────────────────────
// Owner audit and safe recovery. Every event stores the previous and new record
// so accidental deletes can be reversed. Records are written atomically with
// application changes wherever possible; Firebase Console edits are NOT traced.
// ────────────────────────────────────────────────────────────────────────────
const OWNER_ROOT_COLLECTIONS = [
  'schoolStudents',
  'timetableEntries',
  'monthlyTargets',
  'specialCourses',
  'schoolClosures',
  'schoolOpenDays',
  'schoolEvents',
  'teacherDayAbsences',
  'teacherWeeklyWork',
  'teacherDateWork',
];
const auditState = { logs: [], archives: [], busy: false, loaded: false, snapshotListError: '' };
let authGeneration = 0;
const sessionGuard = () => {
  const epoch = authGeneration,
    uid = state.user?.uid;
  return () => Boolean(uid && epoch === authGeneration && state.user?.uid === uid);
};
function dialogOperationGuard(...ids) {
  const sameSession = sessionGuard();
  const openings = ids.map(captureOpening);
  return () => sameSession() && openings.every((isCurrent) => isCurrent());
}
const businessSubscriptions = createWorkspaceSubscriptions(onSnapshot, sessionGuard);
const availabilitySubscriptions = createWorkspaceSubscriptions(onSnapshot, sessionGuard);
function archivedValue(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return { __shiftlyType: 'timestamp', value: value.toISOString() };
  if (typeof value?.toDate === 'function')
    return { __shiftlyType: 'timestamp', value: value.toDate().toISOString() };
  if (value?._methodName === 'serverTimestamp') return { __shiftlyType: 'serverNow' };
  if (Array.isArray(value)) return value.map(archivedValue);
  if (typeof value === 'object') {
    const obj = {};
    for (const [key, val] of Object.entries(value)) if (val !== undefined) obj[key] = archivedValue(val);
    return obj;
  }
  return value;
}
function unarchiveValue(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(unarchiveValue);
  if (value.__shiftlyType === 'timestamp') return Timestamp.fromDate(new Date(value.value));
  if (value.__shiftlyType === 'serverNow') return serverTimestamp();
  return Object.fromEntries(Object.entries(value).map(([key, val]) => [key, unarchiveValue(val)]));
}
const auditJson = (value) => JSON.stringify(value == null ? null : archivedValue(value));
function recordFingerprint(value) {
  const normalize = (v) =>
    Array.isArray(v)
      ? v.map(normalize)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, normalize(v[k])]),
          )
        : v;
  return JSON.stringify(normalize(archivedValue(value)));
}
function cleanRecord(data) {
  if (data == null) return null;
  const clone = { ...data };
  for (const k of ['id', 'virtual', 'displayPeriod', 'splitTotal', 'splitIndex']) delete clone[k];
  return clone;
}
function validOwnerDocPath(path) {
  const seg = String(path || '').split('/');
  if (seg.length === 2)
    return OWNER_ROOT_COLLECTIONS.includes(seg[0]) && Boolean(seg[1]) && !seg[1].includes('..');
  return (
    seg.length === 4 &&
    seg[0] === 'specialCourses' &&
    seg[1] &&
    (seg[2] === 'teacherAvailability' || seg[2] === 'scheduleMeta') &&
    seg[3] &&
    !seg.some((x) => x === '..')
  );
}
function auditChange(writer, path, before, after, action, summary, groupId = '') {
  if (!state.user || !validOwnerDocPath(path)) throw Error('変更履歴の対象が不正です');
  const beforeJson = auditJson(cleanRecord(before)),
    afterJson = auditJson(cleanRecord(after));
  if (beforeJson.length > 300000 || afterJson.length > 300000)
    throw Error('変更履歴が大きすぎるため、保存できません。運営に確認してください。');
  writer.set(doc(collection(db, 'auditLogs')), {
    path,
    action,
    summary: String(summary || path).slice(0, 150),
    actorUid: state.user.uid,
    actorName: (state.profile?.name || '担当者').slice(0, 90),
    beforeJson,
    afterJson,
    groupId: String(groupId || '').slice(0, 100),
    courseId: path.includes('/teacherAvailability/') ? path.split('/')[1] : '',
    createdAt: serverTimestamp(),
  });
}
function stampedRestoreData(path, data) {
  const restored = unarchiveValue(data);
  if (restored == null) return null;
  if (
    /^(teacherDayAbsences\/[^/]+|teacherWeeklyWork\/[^/]+|teacherDateWork\/[^/]+|specialCourses\/[^/]+|schoolClosures\/[^/]+|schoolOpenDays\/[^/]+|schoolEvents\/[^/]+|specialCourses\/[^/]+\/teacherAvailability\/[^/]+|specialCourses\/[^/]+\/scheduleMeta\/[^/]+)$/.test(
      path,
    )
  ) {
    restored.updatedAt = serverTimestamp();
    restored.updatedBy = state.user.uid;
  }
  return restored;
}
function ownerOperationBusy(busy, text = '') {
  auditState.busy = busy;
  for (const id of ['ownerCreateBackup', 'ownerRefresh', 'ownerDownloadBackup', 'ownerRestoreBackup'])
    if ($(id)) $(id).disabled = busy;
  if (text) $('ownerAuditMessage').textContent = text;
}
function doubleConfirmRecovery(message) {
  if (
    !confirm(
      `【復元確認 1/2】\n${message}\n\n現在のデータが上書き・削除される可能性があります。続行しますか？`,
    )
  )
    return false;
  return (
    prompt(`【復元確認 2/2】\n${message}\n\n実行する場合は「復元する」と入力してください。`) === '復元する'
  );
}
function formatAuditDate(value) {
  return value?.toDate?.()?.toLocaleString('ja-JP') || '日時不明';
}
async function gatherOwnerRecords() {
  if (!isOwner()) throw Error('運営アカウント専用です');
  const records = [];
  if (teacherWorkFeatureEnabled && !teacherWorkDataReady())
    throw Error('勤務設定の読込が完了していないため、完全なバックアップを作成できません。');
  for (const name of OWNER_ROOT_COLLECTIONS.filter(
    (name) =>
      teacherWorkFeatureEnabled ||
      normalAuthority.enabled() ||
      !['teacherWeeklyWork', 'teacherDateWork'].includes(name),
  )) {
    const docs = await getDocs(collection(db, name));
    for (const item of docs.docs) records.push({ path: item.ref.path, data: archivedValue(item.data()) });
    if (records.length > 10000) throw Error('バックアップ対象が多すぎます。分割バックアップが必要です。');
    if (name === 'specialCourses') {
      for (const course of docs.docs) {
        for (const nested of ['teacherAvailability', 'scheduleMeta']) {
          const children = await getDocs(collection(db, 'specialCourses', course.id, nested));
          for (const child of children.docs)
            records.push({ path: child.ref.path, data: archivedValue(child.data()) });
        }
      }
    }
  }
  return records;
}
function splitOwnerArchive(records) {
  const chunks = [];
  let chunk = [],
    size = 2;
  for (const record of records) {
    const estimated = JSON.stringify(record).length + 4;
    if (estimated > 70000) throw Error('1件のデータが大きすぎてバックアップできません。');
    if (chunk.length && (chunk.length >= 45 || size + estimated > 75000)) {
      chunks.push(chunk);
      chunk = [];
      size = 2;
    }
    chunk.push(record);
    size += estimated;
  }
  if (chunk.length) chunks.push(chunk);
  return chunks;
}
async function createOwnerArchive(label = '手動バックアップ') {
  if (!isOwner()) throw Error('運営アカウント専用です');
  if (seasonalAuthority.enabled()) {
    const out = await seasonalAuthority.createSnapshot(label);
    return { id: out.archiveId, recordCount: out.count, formatVersion: out.formatVersion ?? 2 };
  }
  const records = await gatherOwnerRecords();
  const parts = splitOwnerArchive(records);
  const archiveRef = doc(collection(db, 'backupArchives'));
  if (parts.length > 500) throw Error('バックアップの分割数が上限を超えています。');
  // Write all parts first, and publish the metadata ONLY when all succeed.
  for (let i = 0; i < parts.length; i += 20) {
    const batch = writeBatch(db);
    for (let j = i; j < Math.min(parts.length, i + 20); j++)
      batch.set(doc(db, 'backupArchives', archiveRef.id, 'parts', String(j).padStart(5, '0')), {
        json: JSON.stringify(parts[j]),
      });
    await batch.commit();
  }
  await setDoc(archiveRef, {
    label: String(label).slice(0, 100),
    createdBy: state.user.uid,
    createdAt: serverTimestamp(),
    partCount: parts.length,
    recordCount: records.length,
    formatVersion: 1,
  });
  return { id: archiveRef.id, recordCount: records.length, partCount: parts.length };
}
async function readOwnerArchive(id) {
  if (!isOwner()) throw Error('運営アカウント専用です');
  const meta = await getDoc(doc(db, 'backupArchives', id));
  if (
    !meta.exists() ||
    meta.data().formatVersion !== 1 ||
    !Number.isInteger(meta.data().partCount) ||
    meta.data().partCount < 0 ||
    meta.data().partCount > 500 ||
    !Number.isInteger(meta.data().recordCount) ||
    meta.data().recordCount < 0 ||
    meta.data().recordCount > 10000
  )
    throw Error('復元可能なバックアップではありません。');
  const parts = [];
  for (let i = 0; i < meta.data().partCount; i++) {
    const part = await getDoc(doc(db, 'backupArchives', id, 'parts', String(i).padStart(5, '0')));
    if (!part.exists()) throw Error('バックアップの一部がありません。復元は中止しました。');
    const data = JSON.parse(part.data().json);
    if (!Array.isArray(data)) throw Error('バックアップ形式が不正です');
    parts.push(...data);
  }
  if (
    parts.length !== meta.data().recordCount ||
    parts.some(
      (item) =>
        !item ||
        !validOwnerDocPath(item.path) ||
        !item.data ||
        typeof item.data !== 'object' ||
        Array.isArray(item.data),
    ) ||
    new Set(parts.map((item) => item.path)).size !== parts.length
  )
    throw Error('バックアップの整合性が確認できません');
  return { meta: meta.data(), records: parts };
}
function downloadOwnerJson(name, object) {
  const blob = new Blob([JSON.stringify(object, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function reloadOwnerTools() {
  if (!isOwner()) return;
  const current = sessionGuard();
  const [logs, archives] = await Promise.all([
    getDocs(query(collection(db, 'auditLogs'), orderBy('createdAt', 'desc'), limit(150))),
    getDocs(query(collection(db, 'backupArchives'), orderBy('createdAt', 'desc'), limit(80))),
  ]);
  if (!current() || !isOwner()) return;
  const nextLogs = logs.docs.map((d) => ({ ...d.data(), id: d.id }));
  let nextArchives = archives.docs.map((d) => ({ ...d.data(), id: d.id }));
  let cursor = null,
    totalBackupCount = null,
    snapshotListError = '';
  if (seasonalAuthority.enabled()) {
    try {
      const snapshots = await seasonalAuthority.listSnapshots();
      cursor = snapshots.nextCursor;
      totalBackupCount = Number.isSafeInteger(snapshots.totalBackupCount) ? snapshots.totalBackupCount : null;
      nextArchives = [
        ...snapshots.archives.map((a) => ({
          ...a,
          label: a.label || '予約台帳を含む完全バックアップ（QR再発行必須）',
        })),
        ...nextArchives,
      ];
    } catch (error) {
      snapshotListError = describeSeasonalOperationFailure(
        error,
        '新形式バックアップの一覧を取得できませんでした。',
      );
    }
  }
  if (!current() || !isOwner()) return;
  auditState.archiveCursor = cursor;
  auditState.totalBackupCount = totalBackupCount;
  auditState.snapshotListError = snapshotListError;
  auditState.logs = nextLogs;
  auditState.archives = nextArchives.sort((a, b) => {
    const time = (x) => (x.createdAtIso ? Date.parse(x.createdAtIso) || 0 : x.createdAt?.toMillis?.() || 0);
    return time(b) - time(a);
  });
  auditState.loaded = true;
  renderOwnerTools();
  return !snapshotListError;
}
async function loadOwnerTools() {
  if (!isOwner()) return;
  const current = sessionGuard();
  $('ownerAuditMessage').textContent = '変更履歴とバックアップを確認しています…';
  try {
    await reloadOwnerTools();
    if (!current() || !isOwner()) return;
    $('ownerAuditMessage').textContent = '最近の変更履歴を最大150件表示しています。';
  } catch (error) {
    if (!current() || !isOwner()) return;
    trapError(error, '変更履歴を取得できませんでした');
    $('ownerAuditMessage').textContent = '読み込みに失敗しました。Firebaseルールを確認してください。';
  }
}
function renderOwnerTools() {
  const logHost = $('ownerAuditList'),
    archiveHost = $('ownerArchiveList');
  logHost.replaceChildren();
  archiveHost.replaceChildren();
  if (!isOwner()) return;
  if (seasonalAuthority.enabled()) {
    const check = make('button', 'ghost', '台帳・授業の整合性を確認');
    check.id = 'ownerVerifyIntegrity';
    check.type = 'button';
    check.disabled = auditState.busy;
    check.addEventListener('click', async () => {
      if (!isOwner() || auditState.busy) return;
      const actorUid = state.user?.uid;
      ownerOperationBusy(true);
      try {
        const r = await seasonalAuthority.verifyIntegrity();
        if (state.user?.uid === actorUid)
          showMessage.success(
            `台帳・参照・人数を確認しました。生徒${r.counts.students}、授業${r.counts.lessons}、予約${r.counts.reservations}件。勤務設定の「要振替」表示は別途確認してください。`,
          );
      } catch (e) {
        trapError(e, '整合性を確認できません。業務を再開せず内容を確認してください');
      } finally {
        ownerOperationBusy(false);
        if (isOwner()) renderOwnerTools();
      }
    });
    archiveHost.append(check);
  }
  if (!auditState.logs.length)
    logHost.append(
      make('p', 'empty', 'まだ記録された変更履歴がありません。新版の適用後の操作から記録されます。'),
    );
  for (const log of auditState.logs) {
    const card = make('article', 'owner-audit-card'),
      head = make('div', 'owner-audit-head');
    head.append(
      make('strong', '', log.summary || 'データの変更'),
      make('span', 'owner-audit-time', formatAuditDate(log.createdAt)),
    );
    card.append(
      head,
      make(
        'p',
        'owner-audit-meta',
        `${log.actorName || '不明'} ・ ${log.action || '変更'} ・ ${log.path || ''}`,
      ),
    );
    logHost.append(card);
  }
  if (Number.isSafeInteger(auditState.totalBackupCount)) {
    const n = auditState.totalBackupCount;
    const warning = n >= 100;
    const message = warning
      ? '⚠️ 完全バックアップが' + n + '件あります。保存状況を確認してください（自動削除なし）。'
      : '保存済み完全バックアップ：' + n + '件（運営専用）';
    const p = make('p', warning ? 'owner-backup-warning' : '', message);
    if (warning) {
      p.setAttribute('role', 'alert');
      p.style.cssText = 'padding:12px;border:1px solid currentColor;border-radius:8px;font-weight:600;';
    }
    archiveHost.append(p);
  }
  if (auditState.snapshotListError) {
    const warning = make(
      'p',
      'owner-backup-warning',
      `${auditState.snapshotListError} 旧形式の復元適用は停止しています。`,
    );
    warning.setAttribute('role', 'status');
    archiveHost.append(warning);
  }
  if (auditState.loaded && !auditState.snapshotListError && !auditState.archives.length)
    archiveHost.append(make('p', 'empty', 'クラウドバックアップはまだありません。'));
  for (const archive of auditState.archives) {
    const row = make('div', 'owner-archive-row');
    const info = make('div', 'owner-archive-info');
    info.append(
      make('strong', '', archive.label || 'バックアップ'),
      make(
        'small',
        '',
        `${archive.createdAtIso ? new Date(archive.createdAtIso).toLocaleString('ja-JP') : formatAuditDate(archive.createdAt)} ・ ${Number.isInteger(archive.recordCount) ? archive.recordCount + '件' : '件数は復元計画で確認'}`,
      ),
    );
    row.append(info);
    const dl = make('button', 'ghost', 'JSON保存');
    dl.type = 'button';
    dl.disabled = auditState.busy || ![1, 2, 3].includes(archive.formatVersion);
    dl.addEventListener('click', () => downloadOwnerArchive(archive.id));
    const rollback = make('button', 'danger-soft', '全体復元');
    rollback.type = 'button';
    rollback.addEventListener('click', () => restoreOwnerArchive(archive));
    row.append(dl, rollback);
    archiveHost.append(row);
  }
  if (auditState.archiveCursor) {
    const more = make('button', 'ghost wide', 'さらに読み込む');
    more.type = 'button';
    more.disabled = auditState.busy;
    more.addEventListener('click', async () => {
      if (!isOwner() || auditState.busy) return;
      const current = sessionGuard(),
        cursor = auditState.archiveCursor,
        before = auditState.archives;
      ownerOperationBusy(true);
      more.disabled = true;
      try {
        const r = await seasonalAuthority.listSnapshots(cursor);
        if (!current() || !isOwner() || auditState.archives !== before) return;
        const seen = new Set(before.map((a) => a.id));
        auditState.archives = [...before, ...r.archives.filter((a) => !seen.has(a.id))].sort(
          (a, b) =>
            (Date.parse(b.createdAtIso) || b.createdAt?.toMillis?.() || 0) -
            (Date.parse(a.createdAtIso) || a.createdAt?.toMillis?.() || 0),
        );
        auditState.archiveCursor = r.nextCursor;
      } catch (e) {
        if (current()) trapError(e, '追加のバックアップを取得できませんでした');
      } finally {
        if (current()) {
          ownerOperationBusy(false);
          renderOwnerTools();
        }
      }
    });
    archiveHost.append(more);
  }
}
async function downloadOwnerArchive(id) {
  if (!isOwner() || auditState.busy) return;
  const archive = auditState.archives.find((a) => a.id === id),
    current = sessionGuard();
  if (!archive || ![1, 2, 3].includes(archive.formatVersion)) return;
  if (!confirm('個人情報を含むバックアップです。安全な保存先で管理してください。JSON保存を開始しますか？'))
    return;
  ownerOperationBusy(true, 'JSONファイルを作成中…');
  try {
    const data =
      archive.formatVersion === 1
        ? { format: 'Shiftly-T-operational-backup-v1', ...(await readOwnerArchive(id)) }
        : await seasonalAuthority.exportSnapshot(id);
    if (!current() || !isOwner()) return;
    downloadOwnerJson(`Shiftly-T-backup-${id}.json`, { ...data, exportedAt: new Date().toISOString() });
    showMessage.success('JSONファイルのダウンロードを開始しました。');
  } catch (e) {
    if (current()) trapError(e, 'バックアップの保存に失敗しました');
  } finally {
    if (current()) {
      ownerOperationBusy(false, 'バックアップ一覧');
      renderOwnerTools();
    }
  }
}

async function restoreOwnerHistory() {
  showMessage('変更履歴は閲覧専用です。修正は各編集画面から行ってください。');
}
async function restoreOwnerArchive(archive) {
  if (![1, 2, 3].includes(archive.formatVersion)) {
    showMessage('未対応のバックアップ形式です。');
    return;
  }
  if ([2, 3].includes(archive.formatVersion)) {
    if (!seasonalAuthority.enabled()) {
      showMessage('復元APIが無効です。');
      return;
    }
    if (!isOwner() || auditState.busy) return;
    if (!maintenanceState.loaded || !maintenanceState.enabled) {
      showMessage('完全復元はメンテナンス開始後だけ実行できます。');
      return;
    }
    const actorUid = state.user?.uid;
    ownerOperationBusy(true, '完全復元計画を検証しています…');
    const epoch = authGeneration,
      current = () => epoch === authGeneration && state.user?.uid === actorUid;
    try {
      if (seasonalAuthority.hasPending()) throw Error('前回の送信結果が未確認です。');
      const plan = await seasonalAuthority.planBatchedRestore(archive.id);
      if (!current()) return;
      if (
        !doubleConfirmRecovery(
          `バックアップ ${plan.count}件を対象に、${plan.operationCount}操作・${plan.batchCount}分割で復元します。全QRの再発行が必要です。`,
        )
      )
        return;
      const job = await seasonalAuthority.startBatchedRestore(archive.id, plan);
      if (!current()) return;
      if (!/^job_[a-f0-9]{32}$/.test(job.jobId) || !job.safetyArchiveId)
        throw Error('復元開始結果を確認できません。');
      restoreGate.active = true;
      resetSubscriptions();
      clearAvailabilitySubscriptions();
      applyMaintenanceState();
      $('restoreJobStatus').textContent =
        '安全バックアップを保存しました。復元を再開するボタンで処理を開始してください。';
      await runRestoreUi(false);
    } catch (e) {
      if (current()) trapError(e, '復元開始結果を確認してください。再送せず再読み込みしてください');
    } finally {
      if (current()) {
        ownerOperationBusy(false);
        if (!restoreBlocked()) renderOwnerTools();
      }
    }
    return;
  }
  if (normalAuthority.enabled()) {
    if (!isOwner() || auditState.busy) return;
    ownerOperationBusy(true, '復元計画を確認しています（書き込みは行いません）…');
    try {
      const plan = await normalAuthority.planRestore(archive.id);
      showMessage(
        `復元の適用は未実装です。${plan.recordCount}件の形式検査のみ完了しました。予約台帳・QR・完全なスナップショットが不足するため復元しません。`,
      );
    } catch (e) {
      trapError(e, '復元計画を確認できませんでした。業務データは変更していません');
    } finally {
      ownerOperationBusy(false);
      renderOwnerTools();
    }
    return;
  }
  if (!isOwner() || auditState.busy) return;
  if (!maintenanceState.loaded || !maintenanceState.enabled) {
    showMessage('全体復元は、システム管理でメンテナンスを開始してから実行してください。');
    return;
  }
  if (
    !doubleConfirmRecovery(
      `「${archive.label}」（${archive.recordCount}件）に業務データ全体を戻します。\n現在の登録内容のうちバックアップにないものは削除されます。`,
    )
  )
    return;
  ownerOperationBusy(true, '復元データを検証しています…');
  try {
    const { records } = await readOwnerArchive(archive.id),
      existing = await gatherOwnerRecords();
    const blocker =
      clientRestoreBlocker(records) ||
      (existing.some((r) => /^timetableEntries\/b_/.test(r.path)) ? BOOKING_WRITE_MESSAGE : '');
    if (blocker) {
      showMessage(blocker);
      return;
    }
    const entries = [...records, ...existing]
      .filter((r) => r.path.startsWith('timetableEntries/'))
      .map((r) => ({ ...r.data, id: r.path.split('/')[1] }));
    if (!(await canDirectlyWriteLessons(entries))) return;
    // Safety copy of the current live data is committed BEFORE the first restore write.
    const safety = await createOwnerArchive(`[自動] 全体復元前 ${archive.label}`);
    $('ownerAuditMessage').textContent =
      `復元前の安全バックアップ（${safety.id}）を保存しました。データを順番に復元しています…`;
    const wanted = new Map(records.map((r) => [r.path, r]));
    const preserveWorkSettings = !records.some((r) => /^(teacherWeeklyWork|teacherDateWork)\//.test(r.path));
    const obsolete = existing.filter(
      (item) =>
        !wanted.has(item.path) &&
        !(preserveWorkSettings && /^(teacherWeeklyWork|teacherDateWork)\//.test(item.path)),
    );
    const groups = [
      records.filter(
        (r) =>
          r.path.startsWith('schoolStudents/') ||
          (r.path.startsWith('specialCourses/') && r.path.split('/').length === 2),
      ),
      records.filter((r) =>
        [
          'schoolClosures',
          'schoolOpenDays',
          'schoolEvents',
          'monthlyTargets',
          'teacherDayAbsences',
          'teacherWeeklyWork',
          'teacherDateWork',
        ].includes(r.path.split('/')[0]),
      ),
      records.filter((r) => r.path.split('/').length === 4),
      records.filter((r) => r.path.startsWith('timetableEntries/')),
    ];
    // All writes are chunked because the Firestore SDK has a batch write limit.
    // A failed phase leaves the PRE-RESTORE backup available for recovery.
    let processed = 0;
    for (const group of groups) {
      for (let offset = 0; offset < group.length; offset += 180) {
        const batch = writeBatch(db);
        for (const record of group.slice(offset, offset + 180))
          batch.set(doc(db, record.path), stampedRestoreData(record.path, record.data));
        await batch.commit();
        processed += Math.min(180, group.length - offset);
        $('ownerAuditMessage').textContent = `復元中 ${processed}/${records.length}件…`;
      }
    }
    const deletedOrder = obsolete.sort((a, b) => {
      const priority = (p) =>
        p.startsWith('timetableEntries/')
          ? 0
          : p.split('/').length === 4
            ? 1
            : p.startsWith('schoolStudents/')
              ? 3
              : p.startsWith('specialCourses/')
                ? 4
                : 2;
      return priority(a.path) - priority(b.path);
    });
    for (let offset = 0; offset < deletedOrder.length; offset += 180) {
      const batch = writeBatch(db);
      for (const record of deletedOrder.slice(offset, offset + 180)) batch.delete(doc(db, record.path));
      await batch.commit();
    }
    const batch = writeBatch(db);
    auditChange(
      batch,
      `schoolStudents/${archive.id}`,
      null,
      null,
      '全体復元',
      `全体バックアップを復元：${archive.label}`,
    );
    await batch.commit();
    await reloadOwnerTools();
    showMessage.success(
      '全体復元が完了しました。復元前の安全バックアップも保存してあります。' +
        (preserveWorkSettings ? '勤務設定を含まないバックアップのため、現在の勤務設定は維持しました。' : ''),
    );
  } catch (error) {
    trapError(error, '全体復元が中断しました。復元前の自動バックアップから復旧できるよう保全しています');
  } finally {
    ownerOperationBusy(false, '処理が終了しました。必要に応じて画面を再読み込みしてください。');
    renderOwnerTools();
  }
}
$('ownerCreateBackup').addEventListener('click', async () => {
  if (!isOwner() || auditState.busy) return;
  const current = sessionGuard();
  const label = ($('ownerBackupLabel').value || '手動バックアップ').trim().slice(0, 100);
  ownerOperationBusy(true, 'Firebase上にバックアップを作成しています…');
  let archive;
  try {
    archive = await createOwnerArchive(label);
    if (!current() || !isOwner()) return;
    const listUpdated = await reloadOwnerTools();
    if (!current() || !isOwner()) return;
    if (listUpdated) showMessage.success(`${archive.recordCount}件のバックアップをFirebaseに保存しました。`);
    else
      showMessage('バックアップは作成済みです。一覧を更新できませんでした。一覧のみ再読み込みしてください。');
  } catch (error) {
    if (!current() || !isOwner()) return;
    if (archive)
      showMessage('バックアップは作成済みです。一覧を更新できませんでした。一覧のみ再読み込みしてください。');
    else if (seasonalAuthority.enabled())
      showMessage.error(
        describeSeasonalOperationFailure(error, 'バックアップの作成結果を確認できませんでした。'),
      );
    else trapError(error, 'バックアップを作成できませんでした');
  } finally {
    if (current() && isOwner()) {
      ownerOperationBusy(false, 'バックアップ処理が終了しました。');
      renderOwnerTools();
    }
  }
});
$('ownerRefresh').addEventListener('click', loadOwnerTools);

function resetSubscriptions() {
  dashboardReady.students = dashboardReady.people = false;
  businessSubscriptions.clear();
  maintenanceState.dataStarted = false;
}

// Readable by registered users even when ordinary data access is blocked.
const MAINTENANCE_REF = doc(db, 'systemConfig', 'maintenance');
const restoreGate = { unsub: null, known: false, active: false };
function resetRestoreGate() {
  restoreGate.busy = false;
  $('restoreJobProgress').value = 0;
  $('restoreJobCount').textContent = '確認中';
  $('restoreJobResume').disabled = true;
  $('restoreJobRefresh').disabled = false;
  restoreGate.unsub?.();
  restoreGate.unsub = null;
  restoreGate.known = false;
  restoreGate.active = false;
  $('restoreJobPanel').hidden = true;
}
function paintRestoreJob(j) {
  const button = $('restoreJobRollback');
  button.hidden = true;
  button.disabled = true;
  if (!j.active) {
    $('restoreJobStatus').textContent = '進行中の復元はありません。';
    return;
  }
  if (
    !Number.isSafeInteger(j.total) ||
    j.total < 1 ||
    !Number.isSafeInteger(j.processed) ||
    j.processed < 0 ||
    j.processed > j.total ||
    j.maintenance !== true ||
    !/^job_[a-f0-9]{32}$/.test(j.jobId) ||
    !Number.isSafeInteger(j.batchCount) ||
    j.batchCount < 1 ||
    j.batchCount > 100 ||
    !Number.isSafeInteger(j.nextBatch) ||
    j.nextBatch < 0 ||
    j.nextBatch > j.batchCount ||
    !['applying', 'verifying'].includes(j.state) ||
    !['restore', 'rollback'].includes(j.mode)
  )
    throw Error('Invalid restore state');
  const mode = j.mode === 'rollback' ? '巻き戻し' : '復元';
  $('restoreJobProgress').value = Math.floor((j.processed / j.total) * 100);
  $('restoreJobCount').textContent = `${j.processed} / ${j.total} 操作完了`;
  $('restoreJobStatus').textContent =
    mode + (j.state === 'verifying' ? 'の整合性検証待ち' : 'の進捗を確認しました。');
  $('restoreJobResume').textContent = mode + 'を再開する';
  button.hidden = j.canRollback !== true || j.mode === 'rollback';
}
async function runRestoreUi(resume = false) {
  if (!isOwner() || restoreGate.busy) return;
  const epoch = authGeneration,
    uid = state.user?.uid,
    current = () => authGeneration === epoch && state.user?.uid === uid;
  let ready = false,
    jobId = null;
  restoreGate.busy = true;
  for (const id of ['restoreJobResume', 'restoreJobRefresh', 'restoreJobRollback']) $(id).disabled = true;
  try {
    if (seasonalAuthority.hasPending()) await seasonalAuthority.confirmPending();
    if (!current()) return;
    for (let i = 0; i <= 100; i++) {
      const j = await seasonalAuthority.inspectRestoreJob();
      if (!current()) return;
      paintRestoreJob(j);
      if (!j.active) return;
      if (jobId && jobId !== j.jobId) throw Error('Restore job changed');
      jobId = j.jobId;
      if (resume === 'rollback') {
        if (j.canRollback !== true || j.mode !== 'restore') throw Error('Rollback unavailable');
        if (!doubleConfirmRecovery('現在の復元を中止し、復元前の状態に戻します。古いQRは復活しません。')) {
          ready = true;
          return;
        }
        const r = await seasonalAuthority.startRollback(jobId);
        if (!current()) return;
        if (r.mode !== 'rollback' || !/^job_[a-f0-9]{32}$/.test(r.jobId)) throw Error('Rollback unconfirmed');
        jobId = r.jobId;
        resume = false;
        continue;
      }
      if (!resume) {
        ready = true;
        return;
      }
      if (j.state === 'applying') {
        if (i === 100 || j.nextBatch >= j.batchCount) throw Error('Invalid batch cursor');
        await seasonalAuthority.applyRestoreBatch(jobId, j.nextBatch);
        if (!current()) return;
        continue;
      }
      const r = await seasonalAuthority.finishBatchedRestore(jobId);
      if (!current()) return;
      if (r.state !== 'completed') throw Error('Completion unconfirmed');
      showMessage.success(
        (j.mode === 'rollback' ? '巻き戻し' : '復元') +
          'が完了しました。整合性を確認し、QRを再発行してください。',
      );
      return;
    }
  } catch (e) {
    if (current()) $('restoreJobStatus').textContent = '処理を確認できません。復元状況を再確認してください。';
  } finally {
    if (current()) {
      restoreGate.busy = false;
      $('restoreJobRefresh').disabled = false;
      const allow = ready && restoreGate.known && restoreGate.active && !seasonalAuthority.hasPending();
      $('restoreJobResume').disabled = !allow;
      $('restoreJobRollback').disabled = !allow || $('restoreJobRollback').hidden;
    }
  }
}
$('restoreJobRefresh').addEventListener('click', () => runRestoreUi(false));
$('restoreJobResume').addEventListener('click', () => runRestoreUi(true));
$('restoreJobRollback').addEventListener('click', () => runRestoreUi('rollback'));
function restoreBlocked() {
  return isOwner() && seasonalAuthority.enabled() && (!restoreGate.known || restoreGate.active);
}
// The header shows the existing saved maintenance version, not an unsaved input.
function renderBrandVersion(version) {
  const el = $('brandVersion');
  const value = String(version ?? '').trim();
  const label = value ? 'ver ' + value.replace(/^(?:ver\.?\s*|v\s*)(?=\d)/i, '') : '';
  el.textContent = label;
  el.title = label;
  el.hidden = !label;
}
// Maintenance and access state
function applyMaintenanceState() {
  const wasHidden = $('appPanel').hidden;
  const restoring = restoreBlocked();
  const blocked = maintenanceState.enabled && !isOwner();
  const willHide = restoring || blocked || !maintenanceState.loaded;
  if (willHide && !wasHidden && workspaceScroll.page) workspaceScroll.remember();
  $('restoreJobPanel').hidden = !restoring;
  if (restoring) {
    if ($('bookingFrameHost').firstElementChild) resetBookingFrame();
    $('appPanel').hidden = true;
    $('maintenancePanel').hidden = true;
    $('notificationButton').hidden = true;
    return;
  }

  if ((blocked || !maintenanceState.loaded) && $('bookingFrameHost').firstElementChild) resetBookingFrame();
  else if (!blocked && maintenanceState.loaded && state.page === 'bookingManagement' && isAdmin()) {
    $('bookingManagementPage').hidden = false;
    openBookingFrame();
  }
  $('maintenancePanel').hidden = !blocked && !maintenanceState.readError;
  $('appPanel').hidden = blocked || !maintenanceState.loaded;
  $('notificationButton').hidden = blocked || !maintenanceState.loaded;
  if (maintenanceState.readError) {
    $('maintenanceStatus').textContent = '利用状況を確認できません';
    $('maintenanceMessage').textContent = 'Firebaseルールの公開状況を運営に確認してください。';
    $('maintenanceVersion').textContent = '';
  } else {
    $('maintenanceMessage').textContent =
      maintenanceState.message || '現在、機能の更新と動作確認を行っています。';
    $('maintenanceVersion').textContent = maintenanceState.version
      ? `対象バージョン：${maintenanceState.version}`
      : '';
    $('maintenanceStatus').textContent = maintenanceState.loaded
      ? 'ただいまメンテナンス中です'
      : '利用状況を確認しています…';
  }
  if (!blocked && maintenanceState.loaded && state.user) {
    $('notificationButton').hidden = false;
  }
  if (isOwner()) renderMaintenanceOwner();
  if (wasHidden && !$('appPanel').hidden && state.page && workspaceScroll.page === state.page)
    workspaceScroll.restore(state.page);
  if (state.page === 'dashboard' && !$('appPanel').hidden) renderDashboard();
}
function renderMaintenanceOwner() {
  if (!isOwner() || !$('maintenanceOwnerPage')) return;
  $('maintenanceModeLabel').textContent = maintenanceState.enabled ? 'メンテナンス中' : '通常運用中';
  $('maintenanceModeLabel').className = 'maintenance-badge' + (maintenanceState.enabled ? ' is-active' : '');
  $('maintenanceOwnerCurrent').textContent = maintenanceState.enabled
    ? '現在、管理者・講師の業務データアクセスを停止しています。運営のみ操作できます。'
    : '管理者・講師が通常利用できる状態です。';
  $('maintenanceStart').hidden = maintenanceState.enabled;
  $('maintenanceEnd').hidden = !maintenanceState.enabled;
  $('maintenanceStart').disabled = maintenanceState.busy;
  $('maintenanceEnd').disabled = maintenanceState.busy;
  $('maintenanceRecord').disabled = maintenanceState.busy;
  const host = $('maintenanceHistoryList');
  host.replaceChildren();
  if (!maintenanceState.history.length) {
    host.append(make('p', 'empty', 'メンテナンス履歴はまだありません。'));
    return;
  }
  for (const item of maintenanceState.history) {
    const row = make('article', 'maintenance-history-item');
    const kind =
      item.type === 'start'
        ? 'メンテナンス開始'
        : item.type === 'end'
          ? 'メンテナンス終了'
          : '更新内容の記録';
    row.append(make('strong', '', kind), make('small', '', formatAuditDate(item.createdAt)));
    row.append(make('p', '', item.message || '記録なし'));
    row.append(
      make(
        'small',
        '',
        `記録者：${item.actorName || '運営'}${item.version ? ' ／ ' + item.version : ''}${item.backupId ? ' ／ 開始前バックアップあり' : ''}`,
      ),
    );
    host.append(row);
  }
}
async function loadMaintenanceHistory() {
  if (!isOwner()) return;
  const current = sessionGuard();
  try {
    const rows = await getDocs(
      query(collection(db, 'maintenanceEvents'), orderBy('createdAt', 'desc'), limit(50)),
    );
    if (!current() || !isOwner()) return;
    maintenanceState.history = rows.docs.map((row) => ({ id: row.id, ...row.data() }));
    renderMaintenanceOwner();
  } catch (error) {
    if (!current() || !isOwner()) return;
    trapError(error, 'メンテナンス履歴を取得できませんでした');
  }
}
async function changeMaintenance(type) {
  if (!isOwner() || maintenanceState.busy || !maintenanceState.loaded) return;
  const enabled = type === 'start' ? true : type === 'end' ? false : maintenanceState.enabled;
  if ((type === 'start' && maintenanceState.enabled) || (type === 'end' && !maintenanceState.enabled)) return;
  const message = $('maintenanceNoticeInput').value.trim().slice(0, 300);
  const version = $('maintenanceVersionInput').value.trim().slice(0, 50);
  if (
    type === 'start' &&
    !confirm(
      'メンテナンスモードを開始します。管理者・講師はサイト内の業務データへアクセスできなくなります。開始しますか？',
    )
  )
    return;
  if (
    type === 'end' &&
    !confirm('動作確認は完了しましたか？メンテナンスモードを終了して管理者・講師の利用を再開しますか？')
  )
    return;
  if (type === 'update' && !message) {
    showMessage('更新内容を入力してください。');
    return;
  }
  const current = sessionGuard();
  maintenanceState.busy = true;
  renderMaintenanceOwner();
  try {
    if (seasonalAuthority.enabled()) {
      await seasonalAuthority.setMaintenance({
        before: maintenanceState,
        value: { enabled, message, version },
      });
      if (!current() || !isOwner()) return;
      $('maintenanceProgress').textContent = enabled
        ? 'APIの業務書き込みを停止しました。完全バックアップは停止後に別途作成してください。'
        : 'APIの停止設定を更新しました。';
      await loadMaintenanceHistory();
      return;
    }
    let backupId = '';
    if (type === 'start') {
      $('maintenanceProgress').textContent = '停止前のバックアップを作成しています…';
      const backup = await createOwnerArchive('メンテナンス開始前 ' + new Date().toLocaleString('ja-JP'));
      if (!current() || !isOwner()) return;
      backupId = backup.id;
    }
    const eventRef = doc(collection(db, 'maintenanceEvents'));
    const record = {
      type,
      toEnabled: enabled,
      message,
      version,
      actorUid: state.user.uid,
      actorName: (state.profile?.name || '運営').slice(0, 90),
      backupId,
      createdAt: serverTimestamp(),
    };
    const config = {
      enabled,
      message,
      version,
      updatedBy: state.user.uid,
      updatedAt: serverTimestamp(),
      lastEventId: eventRef.id,
      startedAt: enabled
        ? maintenanceState.enabled
          ? maintenanceState.startedAt || serverTimestamp()
          : serverTimestamp()
        : null,
    };
    const batch = writeBatch(db);
    batch.set(eventRef, record);
    batch.set(MAINTENANCE_REF, config);
    await batch.commit();
    if (!current() || !isOwner()) return;
    $('maintenanceProgress').textContent =
      type === 'start'
        ? 'メンテナンスを開始しました。'
        : type === 'end'
          ? 'メンテナンスを終了しました。'
          : '更新内容を履歴に記録しました。';
    await loadMaintenanceHistory();
  } catch (error) {
    if (!current() || !isOwner()) return;
    if (seasonalAuthority.enabled()) {
      showMessage.error(
        describeSeasonalOperationFailure(error, 'メンテナンス設定の保存結果を確認できませんでした。'),
      );
      $('maintenanceProgress').textContent = seasonalAuthority.hasPending()
        ? '送信結果が未確認です。再送せず、結果を確認してください。'
        : '操作が完了しませんでした。停止状態を確認してください。';
    } else {
      trapError(error, 'メンテナンス設定を保存できませんでした');
      $('maintenanceProgress').textContent = '設定を変更できませんでした。停止状態を確認してください。';
    }
  } finally {
    if (current() && isOwner()) {
      maintenanceState.busy = false;
      renderMaintenanceOwner();
    }
  }
}
$('maintenanceStart').addEventListener('click', () => changeMaintenance('start'));
$('maintenanceEnd').addEventListener('click', () => changeMaintenance('end'));
$('maintenanceRecord').addEventListener('click', () => changeMaintenance('update'));
$('maintenanceHistoryRefresh').addEventListener('click', loadMaintenanceHistory);

function resetBookingFrame() {
  $('bookingFrameHost').replaceChildren();
  $('bookingManagementPage').hidden = true;
}
function openBookingFrame() {
  const host = $('bookingFrameHost');
  if (host.firstElementChild) return;
  const frame = document.createElement('iframe');
  frame.title = '講習予約管理';
  frame.src = './course-booking-admin.html?embedded=1&v=prod-ui-20261124-qr-editor-v2';
  host.append(frame);
}
function canLeaveBookingFrame() {
  const frame = $('bookingFrameHost').firstElementChild;
  if (!frame) return true;
  try {
    const status = frame.contentWindow?.shiftlyBookingNavigationStatus?.();
    if (status?.busy) {
      showMessage('講習予約管理の処理・結果確認を完了してから移動してください。');
      return false;
    }
    if (status?.draft && !confirm('講習予約管理の未保存の入力または印刷準備を破棄して移動しますか？'))
      return false;
    return true;
  } catch (e) {
    showMessage('講習予約管理の状態を確認できません。処理完了後に再読み込みしてください。');
    return false;
  }
}
const workspaceScroll = installWorkspaceScroll($('appPanel'));
const workspaceMenu = document.querySelector('#appPanel > .welcome-line .nav-tabs');
const menuScrollHint = installMenuScrollHint({
  menu: workspaceMenu,
  hint: $('menuScrollHintText'),
  gate: $('appPanel'),
});

function nav(page) {
  if ((page === 'dashboard' || page === 'bookingManagement') && !isAdmin()) return;
  if (page !== state.page && state.page === 'courseEditor' && courseEditor?.busy) {
    showMessage('講習配置の保存中です。完了してから移動してください。');
    return;
  }
  if (page !== state.page && state.page === 'availability' && availabilityEditor?.busy) {
    showMessage('勤務希望の保存中です。完了してから移動してください。');
    return;
  }
  if (
    page !== state.page &&
    state.page === 'courseEditor' &&
    courseEditorChanges().length &&
    !confirm('未反映の講習配置があります。画面を移動しますか？（再度開く際に変更が失われる場合があります）')
  )
    return;
  if (
    page !== state.page &&
    state.page === 'availability' &&
    availabilityEditor.sourceKey !== availabilitySetKey(availabilityEditor.draft) &&
    !confirm('未保存の勤務希望があります。画面を移動しますか？（再度開く際に変更が失われる場合があります）')
  )
    return;
  if (state.page === 'bookingManagement' && page !== 'bookingManagement' && !canLeaveBookingFrame()) return;
  if (regularEditor?.isBusy()) {
    showMessage('保存中です。完了してから画面を移動してください。');
    return;
  }
  if (state.page === 'adminLessons' && page !== 'adminLessons' && regularEditor?.hasChanges()) {
    if (!confirm('未確定の講師欠席・担当振替があります。破棄して画面を移動しますか？')) return;
    regularEditor.reset();
  }
  if (teacherWorkPage?.isBusy()) {
    showMessage('講師設定の処理が完了するまで画面を移動できません。');
    return;
  }
  if (
    state.page === 'teacherManagement' &&
    page !== 'teacherManagement' &&
    teacherWorkPage?.hasChanges() &&
    !confirm('未保存の講師設定を破棄して移動しますか？（送信結果未確認の操作は保持されます）')
  )
    return;
  const scrollChanged = workspaceScroll.page !== page;
  if (scrollChanged) workspaceScroll.remember();
  if (state.page === 'teacherManagement' && page !== 'teacherManagement') teacherWorkPage?.discard();
  if (state.page === 'bookingManagement' && page !== 'bookingManagement') resetBookingFrame();
  state.page = page;
  $('dashboardPage').hidden = page !== 'dashboard';
  $('navDashboard').classList.toggle('active', page === 'dashboard');
  $('navDashboard').setAttribute('aria-pressed', String(page === 'dashboard'));
  $('bookingManagementPage').hidden = page !== 'bookingManagement';
  $('navBookingManagement')?.classList.toggle('active', page === 'bookingManagement');
  $('navBookingManagement')?.setAttribute('aria-pressed', String(page === 'bookingManagement'));
  $('teacherManagementPage').hidden = page !== 'teacherManagement';
  $('adminCountPage').hidden = page !== 'count';
  $('teacherStudentsPage').hidden = page !== 'students';
  $('closuresPage').hidden = page !== 'closures';
  $('closurePageTitle').textContent = isAdmin() ? '休校日管理' : '休校日カレンダー';
  $('closurePageDescription').textContent = isAdmin()
    ? '日曜・祝日の休校を日付ごとに解除できます。通常授業・講習の両方に適用されます。'
    : '休校日・特別開校日・模試の予定を閲覧できます（編集は管理者のみ）。';
  $('coursesPage').hidden = page !== 'courses';
  $('normalEditorPage').hidden = page !== 'adminLessons';
  $('courseEditorPage').hidden = page !== 'courseEditor';
  $('availabilityPage').hidden = page !== 'availability';
  $('ownerHistoryPage').hidden = page !== 'ownerHistory';
  $('maintenanceOwnerPage').hidden = page !== 'maintenanceOwner';
  $('openNormalEditor').hidden = !isAdmin() || page !== 'adminSchedule';
  $('lessonsPage').hidden =
    page === 'dashboard' ||
    page === 'count' ||
    page === 'students' ||
    page === 'closures' ||
    page === 'courses' ||
    page === 'courseEditor' ||
    page === 'availability' ||
    page === 'ownerHistory' ||
    page === 'maintenanceOwner' ||
    page === 'adminLessons' ||
    page === 'teacherManagement' ||
    page === 'bookingManagement';
  for (const [id, p] of [
    ['navCount', 'count'],
    ['navAdminLessons', 'adminLessons'],
    ['navTeacherManagement', 'teacherManagement'],
    ['navClosures', 'closures'],
    ['navCourses', 'courses'],
    ['navAvailability', 'availability'],
    ['navTeacherLessons', 'teacherLessons'],
    ['navTeacherStudents', 'students'],
    ['navOwnerHistory', 'ownerHistory'],
    ['navMaintenanceOwner', 'maintenanceOwner'],
  ])
    $('' + id).classList.toggle(
      'active',
      page === p ||
        (id === 'navCourses' && isAdmin() && (page === 'availability' || page === 'courseEditor')) ||
        (id === 'navAdminLessons' && page === 'adminSchedule'),
    );
  if (page === 'dashboard') renderDashboard();
  else if (page === 'count') renderCount();
  else if (page === 'teacherManagement') teacherWorkPage?.open();
  else if (page === 'students') renderTeacherStudents();
  else if (page === 'closures') renderClosures();
  else if (page === 'courses') renderCourses();
  else if (page === 'adminLessons') regularEditor?.open(state.date);
  else if (page === 'courseEditor') renderCourseEditor();
  else if (page === 'availability') renderAvailabilityPage();
  else if (page === 'ownerHistory') loadOwnerTools();
  else if (page === 'maintenanceOwner') {
    renderMaintenanceOwner();
    loadMaintenanceHistory();
  } else if (page === 'bookingManagement') openBookingFrame();
  else {
    $('scheduleHeading').textContent = '時間割';
    $('scheduleDescription').textContent = isAdmin()
      ? '全教師の授業を確認・変更できます。'
      : '全教師の時間割と伝達事項を閲覧できます。';
    renderLessons();
  }

  if (scrollChanged) workspaceScroll.restore(page);
  revealActiveWorkspaceTab(workspaceMenu);
}
$('navDashboard').addEventListener('click', () => nav('dashboard'));
$('navCount').addEventListener('click', () => nav('count'));
$('navAdminLessons').addEventListener('click', () => nav('adminSchedule'));
$('openNormalEditor').addEventListener('click', () => {
  if (isAdmin()) nav('adminLessons');
});
$('navClosures').addEventListener('click', () => nav('closures'));
$('navCourses').addEventListener('click', () => {
  if (isAdmin()) nav('courses');
});
$('navAvailability').addEventListener('click', () => nav('availability'));
function preferredCourse() {
  const visible = state.courses.filter((course) => course.archived !== true);
  return visible.find((course) => course.endDate >= todayKey()) || visible.at(-1) || null;
}
$('coursesOpenAvailability').addEventListener('click', () => {
  if (!isAdmin()) return;
  const course = preferredCourse();
  if (course) openAvailabilityForCourse(course.id);
  else nav('availability');
});
$('coursesOpenEditor').addEventListener('click', () => {
  if (!isAdmin()) return;
  const course = preferredCourse();
  if (!course) {
    showMessage('先に講習期間を登録してください。');
    return;
  }
  if (openCourseEditor(course.id)) nav('courseEditor');
});
$('editorBackToCourses').addEventListener('click', () => {
  if (isAdmin()) nav('courses');
});
$('availabilityBackToCourses').addEventListener('click', () => {
  if (isAdmin()) nav('courses');
});
$('navTeacherLessons').addEventListener('click', () => nav('teacherLessons'));
$('navTeacherStudents').addEventListener('click', () => nav('students'));
$('navOwnerHistory').addEventListener('click', () => {
  if (isOwner()) nav('ownerHistory');
});
$('navMaintenanceOwner').addEventListener('click', () => {
  if (isOwner()) nav('maintenanceOwner');
});
$('teacherFilter').addEventListener('change', renderLessons);
$('teacherStudentSearch').addEventListener('input', renderTeacherStudents);
$('teacherStudentLevel').addEventListener('change', renderTeacherStudents);
$('teacherStudentSort').addEventListener('change', renderTeacherStudents);
// Day / week / month select both the displayed range and arrow navigation step.
function moveSchedule(direction) {
  state.date =
    state.scheduleView === 'month'
      ? shiftMonth(state.date, direction)
      : datePlus(state.date, direction * (state.scheduleView === 'week' ? 7 : 1));
  renderLessons();
}
function selectScheduleView(view) {
  if (!['day', 'week', 'month'].includes(view)) return;
  state.scheduleView = view;
  saveDisplaySettings();
  document.querySelectorAll('[data-schedule-view]').forEach((button) => {
    const active = button.dataset.scheduleView === view;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  renderLessons();
}
document.querySelectorAll('[data-schedule-view]').forEach((button) =>
  button.addEventListener('click', () => {
    if (!$('scheduleDateDialog').open) return;
    schedulePickerView = button.dataset.scheduleView;
    syncSchedulePickerView();
  }),
);
$('prevDay').addEventListener('click', () => moveSchedule(-1));
$('nextDay').addEventListener('click', () => moveSchedule(1));
$('today').addEventListener('click', () => {
  state.date = todayKey();
  renderLessons();
});
// Calendar date picker: choosing a day keeps the active day/week/month view.
let schedulePickerMonth = '',
  schedulePickerView = 'day';
function syncSchedulePickerView() {
  document.querySelectorAll('#scheduleDateDialog [data-schedule-view]').forEach((button) => {
    const active = button.dataset.scheduleView === schedulePickerView;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}
function chooseScheduleDate(date) {
  if (!state.user || $('appPanel').hidden) return;
  state.date = date;
  closeDialog('scheduleDateDialog');
  selectScheduleView(schedulePickerView);
}
function renderSchedulePicker() {
  const [year, month] = schedulePickerMonth.split('-').map(Number);
  $('scheduleDateMonth').textContent = year + '年' + month + '月';
  const grid = $('scheduleDateGrid');
  grid.replaceChildren();
  for (const day of ['月', '火', '水', '木', '金', '土', '日'])
    grid.append(make('span', 'schedule-picker-weekday', day));
  const first = new Date(year, month - 1, 1),
    leading = (first.getDay() + 6) % 7;
  for (let i = 0; i < leading; i++) grid.append(make('span', 'schedule-picker-empty'));
  const days = new Date(year, month, 0).getDate(),
    today = todayKey();
  for (let n = 1; n <= days; n++) {
    const date = dateKey(new Date(year, month - 1, n));
    const button = make(
      'button',
      'schedule-picker-day' +
        (date === today ? ' is-today' : '') +
        (date === state.date ? ' is-selected' : ''),
      n,
    );
    button.type = 'button';
    button.setAttribute('aria-label', year + '年' + prettyDate(date));
    button.setAttribute('aria-pressed', String(date === state.date));
    if (date === today) button.setAttribute('aria-current', 'date');
    button.addEventListener('click', () => chooseScheduleDate(date));
    grid.append(button);
  }
}
$('scheduleDateOpen').addEventListener('click', () => {
  schedulePickerMonth = state.date.slice(0, 7);
  schedulePickerView = state.scheduleView;
  syncSchedulePickerView();
  renderSchedulePicker();
  showDialog('scheduleDateDialog');
});
function moveSchedulePicker(delta) {
  const [year, month] = schedulePickerMonth.split('-').map(Number);
  schedulePickerMonth = dateKey(new Date(year, month - 1 + delta, 1)).slice(0, 7);
  renderSchedulePicker();
}
$('scheduleDatePrev').addEventListener('click', () => moveSchedulePicker(-1));
$('scheduleDateNext').addEventListener('click', () => moveSchedulePicker(1));
$('scheduleDateToday').addEventListener('click', () => chooseScheduleDate(todayKey()));
$('scheduleDateApply').addEventListener('click', () => chooseScheduleDate(state.date));
$('studentLevel').addEventListener('change', renderCount);
$('studentSort').addEventListener('change', renderCount);
$('studentSearch').addEventListener('input', renderCount);
$('includeWithdrawn').addEventListener('change', renderCount);
let renderedAcademicYear = academicYearJST();
function refreshAcademicYear() {
  const nowYear = academicYearJST();
  if (nowYear === renderedAcademicYear) return;
  renderedAcademicYear = nowYear;
  if (!state.user) return;
  renderAll();
}
// Schedule the rollover close to 00:00 JST on April 1, even if the app stays open.
function scheduleAcademicYearRefresh() {
  const [year, month] = todayKey().split('-').map(Number);
  const nextApril = month < 4 ? year : year + 1;
  const boundary = Date.UTC(nextApril, 2, 31, 15, 0, 0); // Japan midnight
  const delay = Math.min(12 * 60 * 60 * 1000, Math.max(1000, boundary - Date.now() + 250));
  setTimeout(() => {
    refreshAcademicYear();
    scheduleAcademicYearRefresh();
  }, delay);
}
scheduleAcademicYearRefresh();

function renderAll() {
  if (!state.user) return;
  renderLessons();
  if (isAdmin()) {
    renderCount();
    renderCourses();
    if (state.page === 'dashboard') renderDashboard();
    if (state.page === 'courseEditor') renderCourseEditor();
  } else renderTeacherStudents();
  renderClosures();
  if (state.page === 'availability') renderAvailabilityPage();
  renderNoticeButton();
  if ($('notificationDialog').open) renderNotifications();
  regularEditor?.onData();
  if (state.page === 'teacherManagement') teacherWorkPage?.render();
}
function visibleLessonsOnDate(date) {
  if (closureFor(date)) return [];
  return lessonsOnDate(date)
    .filter((e) => isAdmin() || $('teacherFilter').value === 'all' || e.teacherUid === state.user.uid)
    .flatMap((entry) => splitLessonForDisplay(entry, state.courses))
    .map((e) => ({ ...e, teacherAbsent: isTeacherAbsentForLesson(e) }))
    .sort(
      (a, b) =>
        a.start.localeCompare(b.start) ||
        a.teacherName.localeCompare(b.teacherName) ||
        a.studentName.localeCompare(b.studentName),
    );
}
function openScheduleDay(date) {
  state.date = date;
  selectScheduleView('day');
}
function fullLessonCard(item) {
  const time = `${item.displayPeriod ? item.displayPeriod + '限　' : ''}${item.start} – ${item.end}`;
  const card = make(
    'button',
    (item.status === 'cancelled' ? 'lesson-card is-absent' : 'lesson-card') +
      (item.teacherAbsent ? ' is-teacher-absent' : ''),
  );
  card.type = 'button';
  const headline = make('div', 'lesson-topline');
  headline.append(make('span', 'lesson-time', time));
  if (item.splitTotal > 1)
    headline.append(
      make('span', 'split-tag', `連続${item.splitTotal}コマ · ${item.splitIndex}/${item.splitTotal}`),
    );
  const st = item.status === 'done' ? '実施済' : item.status === 'cancelled' ? '欠席' : '予定';
  headline.append(make('span', item.status === 'cancelled' ? 'state-tag absent-tag' : 'state-tag', st));
  if (item.teacherAbsent) headline.append(make('span', 'normal-teacher-alert', '⚠ 担当調整中・要振替'));
  headline.append(
    make('span', 'origin-tag', item.courseId ? '講習授業' : item.regularId ? '通常授業' : '個別登録'),
  );
  card.append(headline);
  card.append(
    make('div', 'lesson-student', `${displayLessonGrade(item)} ${item.studentName || '生徒名未登録'}`),
  );
  card.append(
    make('div', 'lesson-meta', `${item.subject || '教科未登録'}　/　${item.teacherName || '担当教師未登録'}`),
  );
  if (item.memo?.trim())
    card.append(
      make('div', 'memo-preview', item.memo.length > 170 ? item.memo.slice(0, 170) + '…' : item.memo),
    );
  else card.append(make('div', 'lesson-meta', '伝達事項なし'));
  card.addEventListener('click', () => openLessonDetail(item.id));
  return card;
}
function closureCard(date, compact = false) {
  const closure = closureFor(date);
  const card = make('div', compact ? 'closure-card compact' : 'closure-card');
  card.append(make('strong', 'closure-title', '休校'));
  if (closure?.note) card.append(make('div', 'closure-note', closure.note));
  else card.append(make('div', 'closure-note', 'この日は塾がお休みです。'));
  const exam = examFor(date);
  if (exam) card.append(examCard(exam));
  return card;
}
function examCard(exam) {
  const card = make('div', 'exam-event-card');
  card.append(make('strong', 'exam-event-title', `📝 ${exam.title || '模試・テスト'}`));
  const time = exam.start && exam.end ? `${exam.start}〜${exam.end}` : '時間未設定';
  card.append(make('span', 'exam-event-time', time));
  if (exam.note) card.append(make('span', 'exam-event-note', exam.note));
  return card;
}
function courseBanner(date, compact = false) {
  const course = courseFor(date);
  if (!course) return null;
  const banner = make('div', compact ? 'course-banner compact' : 'course-banner');
  banner.append(make('strong', '', `${courseDisplayName(course)}期間`));
  if (!compact)
    banner.append(
      make(
        'span',
        '',
        `${prettyDate(course.startDate)}〜${prettyDate(course.endDate)}　通常授業は表示せず、講習専用の授業だけを表示しています。`,
      ),
    );
  if (hasCourseConflict(date))
    banner.append(
      make('span', 'course-overlap-warning', '講習期間が重複しています。管理者に確認してください。'),
    );
  return banner;
}
// Highlight by Japan time and the displayed lesson's actual start/end.
const scheduleTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Tokyo',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
function markScheduleTime(node, date, start, end) {
  node.dataset.scheduleDate = date;
  node.dataset.scheduleStart = start;
  node.dataset.scheduleEnd = end;
}
function refreshScheduleTimeHighlight() {
  if (!state.user || $('lessonsPage').hidden || $('appPanel').hidden) return;
  const now = new Date(),
    date = todayKey(),
    time = scheduleTimeFormatter.format(now);
  for (const el of $('lessonList').querySelectorAll('[data-schedule-date]')) {
    const active =
      el.dataset.scheduleDate === date && el.dataset.scheduleStart <= time && time < el.dataset.scheduleEnd;
    el.classList.toggle('is-current-period', active);
    if (el.classList.contains('time-group-title')) {
      let badge = el.querySelector('.current-period-label');
      if (active && !badge) {
        badge = make('span', 'current-period-label', '授業時間中');
        el.append(badge);
      } else if (!active && badge) badge.remove();
    }
  }
}
setInterval(refreshScheduleTimeHighlight, 15000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshScheduleTimeHighlight();
});
function renderDaySchedule(parent) {
  parent.className = 'lesson-list';
  const banner = courseBanner(state.date);
  if (banner) parent.append(banner);
  if (closureFor(state.date)) {
    parent.append(closureCard(state.date));
    return;
  }
  const exam = examFor(state.date);
  if (exam) parent.append(examCard(exam));
  const rows = visibleLessonsOnDate(state.date);
  if (!rows.length) {
    parent.append(make('div', 'empty', 'この日の授業はありません。'));
    return;
  }
  let lastTime = '';
  for (const item of rows) {
    const time = `${item.displayPeriod ? item.displayPeriod + '限　' : ''}${item.start} – ${item.end}`;
    if (time !== lastTime) {
      const heading = make('div', 'time-group-title', time);
      markScheduleTime(heading, state.date, item.start, item.end);
      parent.append(heading);
      lastTime = time;
    }
    const card = fullLessonCard(item);
    markScheduleTime(card, state.date, item.start, item.end);
    parent.append(card);
  }
}
function renderWeekSchedule(parent) {
  parent.className = 'lesson-list week-calendar';
  const monday = startOfWeek(state.date);
  for (let day = 0; day < 7; day++) {
    const date = datePlus(monday, day);
    const closure = closureFor(date);
    const rows = visibleLessonsOnDate(date);
    const section = make(
      'section',
      'week-day' + (date === todayKey() ? ' is-today' : '') + (closure ? ' is-closed' : ''),
    );
    const head = make('div', 'week-day-head');
    const jump = make('button', 'week-day-button', prettyDate(date));
    jump.type = 'button';
    jump.title = 'この日の授業を詳しく見る';
    jump.addEventListener('click', () => openScheduleDay(date));
    head.append(jump, make('span', 'week-day-count', closure ? '休校' : `${rows.length}コマ`));
    section.append(head);
    const banner = courseBanner(date, true);
    if (banner) section.append(banner);
    if (closure) {
      section.append(closureCard(date, true));
      parent.append(section);
      continue;
    }
    if (examFor(date)) section.append(examCard(examFor(date)));
    if (!rows.length) {
      section.append(make('p', 'week-day-empty', '授業なし'));
      parent.append(section);
      continue;
    }
    for (const item of rows) {
      const lesson = make('button', item.status === 'cancelled' ? 'week-lesson is-absent' : 'week-lesson');
      lesson.type = 'button';
      const topline = make('div', 'week-lesson-top');
      topline.append(
        make(
          'span',
          'week-lesson-time',
          `${item.displayPeriod ? item.displayPeriod + '限　' : ''}${item.start}–${item.end}`,
        ),
      );
      if (item.status === 'cancelled') topline.append(make('strong', 'week-absence', '欠席'));
      if (item.teacherAbsent) topline.append(make('strong', 'week-absence', '⚠ 要振替'));
      else if (item.status === 'done') topline.append(make('span', 'week-done', '実施済'));
      markScheduleTime(lesson, date, item.start, item.end);
      lesson.append(topline);
      lesson.append(
        make('strong', 'week-student', `${displayLessonGrade(item)} ${item.studentName || '生徒名未登録'}`),
      );
      lesson.append(
        make(
          'span',
          'week-meta',
          `${item.subject || '教科未登録'} / ${item.teacherName || '担当教師未登録'}`,
        ),
      );
      if (item.splitTotal > 1)
        lesson.append(
          make(
            'span',
            'week-split-tag',
            `連続${item.splitTotal}コマ · ${item.splitIndex}/${item.splitTotal}`,
          ),
        );
      if (item.memo?.trim())
        lesson.append(
          make('span', 'week-memo', `伝達：${item.memo.slice(0, 90)}${item.memo.length > 90 ? '…' : ''}`),
        );
      lesson.addEventListener('click', () => openLessonDetail(item.id));
      section.append(lesson);
    }
    parent.append(section);
  }
}
function renderMonthSchedule(parent) {
  parent.className = 'lesson-list month-calendar-wrap';
  const current = localDateFromKey(state.date);
  const year = current.getFullYear(),
    month = current.getMonth();
  const days = new Date(year, month + 1, 0).getDate();
  const leading = (new Date(year, month, 1).getDay() + 6) % 7;
  const cells = Math.ceil((leading + days) / 7) * 7;
  const calendar = make('div', 'month-calendar');
  const monthStart = dateKey(new Date(year, month, 1)),
    monthEnd = dateKey(new Date(year, month + 1, 0));
  const relevantCourses = state.courses.filter((c) => c.startDate <= monthEnd && c.endDate >= monthStart);
  if (relevantCourses.length) {
    const summary = make('div', 'month-course-summary');
    summary.append(make('strong', '', '講習期間'));
    for (const c of relevantCourses)
      summary.append(
        make(
          'span',
          '',
          `${courseDisplayName(c)}：${c.startDate.slice(0, 4)}年${prettyDate(c.startDate)} 〜 ${c.endDate.slice(0, 4)}年${prettyDate(c.endDate)}`,
        ),
      );
    parent.append(summary);
  }
  for (const dayName of ['月', '火', '水', '木', '金', '土', '日'])
    calendar.append(make('div', 'month-weekday', dayName));
  for (let index = 0; index < cells; index++) {
    const day = index - leading + 1;
    const inMonth = day >= 1 && day <= days;
    const date = dateKey(new Date(year, month, day));
    const cell = make(
      'div',
      'month-day' + (!inMonth ? ' is-outside' : '') + (date === todayKey() ? ' is-today' : ''),
    );
    if (!inMonth) {
      calendar.append(cell);
      continue;
    }
    const closure = closureFor(date);
    if (closure) cell.classList.add('is-closed');
    const rows = visibleLessonsOnDate(date);
    const header = make('button', 'month-day-head');
    header.type = 'button';
    header.title = closure ? '休校日の詳細を見る' : 'この日の時間割を見る';
    header.setAttribute(
      'aria-label',
      closure ? `${prettyDate(date)}は休校` : `${prettyDate(date)}の時間割 ${rows.length}コマ`,
    );
    header.append(make('span', 'month-day-number', String(day)));
    const course = courseFor(date);
    if (course) {
      cell.classList.add('is-course-period');
      header.append(
        make(
          'span',
          'month-course-label',
          date === course.startDate
            ? '講習開始'
            : date === course.endDate
              ? '講習終了'
              : `${courseDisplayName(course)}期間`,
        ),
      );
    }
    if (closure) header.append(make('span', 'month-closed-label', '休校'));
    if (openDayFor(date)) header.append(make('span', 'month-open-label', '開校'));
    else if (rows.length) header.append(make('span', 'month-day-count', `${rows.length}コマ`));
    header.addEventListener('click', () => openScheduleDay(date));
    cell.append(header);
    if (closure) {
      cell.append(make('div', 'month-closed-note', closure.note || '塾はお休みです'));
      if (examFor(date)) cell.append(make('div', 'month-exam-tag', `📝 ${examFor(date).title}`));
      calendar.append(cell);
      continue;
    }
    if (examFor(date)) cell.append(make('div', 'month-exam-tag', `📝 ${examFor(date).title}`));
    for (const item of rows.slice(0, 3)) {
      const mini = make('button', item.status === 'cancelled' ? 'month-event is-absent' : 'month-event');
      mini.type = 'button';
      mini.textContent = `${item.displayPeriod ? item.displayPeriod + '限 ' : ''}${item.start} ${item.studentName || '生徒名未登録'}${item.status === 'cancelled' ? '（欠席）' : ''}${item.teacherAbsent ? ' ⚠要振替' : ''}${item.memo?.trim() ? ' 📝' : ''}`;
      mini.title = `${item.start}〜${item.end} ${item.studentName || '生徒名未登録'} ${item.subject || ''} ${item.teacherName || ''}${item.splitTotal > 1 ? ' / 連続' + item.splitTotal + 'コマ（' + item.splitIndex + '/' + item.splitTotal + '）' : ''}${item.status === 'cancelled' ? ' 欠席' : ''}${item.memo?.trim() ? ' / 伝達事項あり' : ''}`;
      mini.addEventListener('click', () => openLessonDetail(item.id));
      cell.append(mini);
    }
    if (rows.length > 3) {
      const more = make('button', 'month-day-more', `ほか${rows.length - 3}コマ`);
      more.type = 'button';
      more.addEventListener('click', () => openScheduleDay(date));
      cell.append(more);
    }
    calendar.append(cell);
  }
  parent.append(calendar);
  parent.append(
    make(
      'p',
      'month-help',
      '日付をタップすると1日表示に切り替わります。授業名をタップすると詳細を開けます。',
    ),
  );
}
function renderLessons() {
  if (!state.user) return;
  const view = state.scheduleView;
  const heading = $('displayDate');
  if (view === 'month') {
    const d = localDateFromKey(state.date);
    heading.textContent = `${d.getFullYear()}年${d.getMonth() + 1}月`;
  } else if (view === 'week') {
    const start = startOfWeek(state.date),
      end = datePlus(start, 6);
    heading.textContent = `${start.slice(0, 4)}年${prettyDate(start)} 〜 ${start.slice(0, 4) === end.slice(0, 4) ? '' : end.slice(0, 4) + '年'}${prettyDate(end)}`;
  } else
    heading.textContent = `${state.date.slice(0, 4)}年${prettyDate(state.date)}${courseFor(state.date) ? ' · ' + courseFor(state.date).name + '期間' : ''}`;
  $('prevDay').setAttribute('aria-label', `前の${view === 'day' ? '日' : view === 'week' ? '週' : '月'}`);
  $('nextDay').setAttribute('aria-label', `次の${view === 'day' ? '日' : view === 'week' ? '週' : '月'}`);
  const parent = $('lessonList');
  parent.replaceChildren();
  if (isAdmin()) $('addLesson').disabled = state.coursesStatus !== 'ready' || state.entriesStatus !== 'ready';
  if (
    state.closuresStatus !== 'ready' ||
    state.openDaysStatus !== 'ready' ||
    state.examStatus !== 'ready' ||
    state.coursesStatus !== 'ready'
  ) {
    parent.className = 'lesson-list';
    parent.append(
      make(
        'div',
        'closure-load-warning',
        state.closuresStatus === 'error' ||
          state.openDaysStatus === 'error' ||
          state.examStatus === 'error' ||
          state.coursesStatus === 'error'
          ? '休校日または講習期間を読み込めません。Firebaseのルールを確認してください。'
          : '休校日・講習期間情報を読み込んでいます…',
      ),
    );
    return;
  }
  if (!teacherWorkDataReady())
    parent.append(
      make(
        'p',
        'closure-load-warning',
        '勤務設定を確認できません。新規の通常授業配置を停止しています。既存の時間割は表示します。',
      ),
    );
  if (view === 'week') renderWeekSchedule(parent);
  else if (view === 'month') renderMonthSchedule(parent);
  else renderDaySchedule(parent);
  refreshScheduleTimeHighlight();
}
// The admin and teacher directories use the exact same table-rendering path.
// Teacher rows never have an edit/action column or write handlers.
function renderStudentTable({ searchId, levelId, sortId, resultsId, rowsId, canEdit }) {
  const search = $(searchId).value;
  const sort = $(sortId).value;
  const students = sortedStudents(state.students, search, $(levelId).value, sort);
  $(resultsId).textContent = `${students.length}名を表示 / 全${state.students.length}名`;
  const tbody = $(rowsId);
  tbody.replaceChildren();
  const columns = canEdit ? 7 : 6;
  if (!students.length) {
    const tr = make('tr');
    const td = cell(tr, '条件に合う生徒がいません');
    td.colSpan = columns;
    tbody.append(tr);
    return;
  }
  const labels = { elementary: '小学生', middle: '中学生', high: '高校生', other: 'その他・未分類' };
  let lastGroup = '';
  for (const student of students) {
    const group = gradeInfo(displayStudentGrade(student)).level;
    if (['gradeAsc', 'gradeDesc'].includes(sort) && group !== lastGroup) {
      const groupRow = make('tr', 'group-row');
      const td = cell(groupRow, labels[group]);
      td.colSpan = columns;
      tbody.append(groupRow);
      lastGroup = group;
    }
    const tr = make('tr');
    cell(tr, student.name || '―', 'student-name-cell');
    cell(tr, displayStudentGrade(student) || '―');
    cell(tr, student.school || '―');
    cell(tr, regularDescription(student), 'regular-cell');
    cell(tr, student.textbook || '―');
    cell(tr, student.remarks || '―', 'remarks-cell');
    if (canEdit) {
      const action = cell(tr, '');
      const edit = make('button', 'mini-button', '編集');
      edit.type = 'button';
      edit.addEventListener('click', () => openStudent(student.id));
      action.append(edit);
    }
    tbody.append(tr);
  }
}
// Date-specific exception for classes held on Sundays / public holidays.
// The old schoolClosures document is retained, so reverting is safe.
const openDayAction = document.createElement('button');
openDayAction.type = 'button';
openDayAction.id = 'closureSelectedOpenAction';
openDayAction.className = 'primary closure-selected-action';
openDayAction.hidden = true;
$('closureSelectedAction').after(openDayAction);
const openDayDialog = document.createElement('dialog');
openDayDialog.id = 'openDayDialog';
openDayDialog.className = 'modal';
openDayDialog.innerHTML = `<form id="openDayForm" class="modal-content">
<div class="modal-head"><h2>特別開校日の登録</h2><button id="closeOpenDayDialog" class="close-modal" type="button" aria-label="閉じる">×</button></div>
<input id="openDayDate" type="hidden">
<p class="muted" id="openDaySummary"></p>
<label class="full">開校日の備考（任意・講師にも表示）<textarea id="openDayNote" rows="3" maxlength="500" placeholder="例：祝日ですが通常通り授業を実施"></textarea></label>
<p class="muted">講習期間中は、保存後に「講習予約管理」で予約枠を同期し、勤務希望も確認してください。既存の休校設定は削除されません。</p>
<div class="modal-actions"><button id="cancelOpenDay" class="ghost" type="button">キャンセル</button><button class="primary" type="submit">この日を開校にする</button></div>
</form>`;
document.body.append(openDayDialog);
enableOneTapSave('openDayForm');
$('closeOpenDayDialog').addEventListener('click', () => closeDialog('openDayDialog'));
$('cancelOpenDay').addEventListener('click', () => closeDialog('openDayDialog'));
const openDayStyle = document.createElement('style');
openDayStyle.textContent =
  '.closure-calendar-day.is-open-override{background:#effaf3;border-color:#a1d7b4;color:#17633b}.closure-calendar-open{font-size:10px;line-height:1.3;font-weight:850;border-radius:5px;padding:3px 5px;background:#d9f4e3;color:#17633b}.closure-open-day-note{font-size:12px;color:#17633b}.month-open-label{font-size:10px;font-weight:800;border-radius:5px;padding:3px 5px;background:#d9f4e3;color:#17633b}';
document.head.append(openDayStyle);
function openDayWarning(date) {
  if (seasonalAuthority.enabled() && courseFor(date))
    return '予約枠も同時に更新します。既存予約は保持するため、必要に応じて日時を調整してください。';
  return courseFor(date)
    ? '講習期間のため、開校指定の変更後は「講習予約管理」で「予約枠を同期」し、講師の勤務希望を確認してください。'
    : '通常授業の時間割にも即時反映されます。';
}
openDayAction.addEventListener('click', async () => {
  if (!isAdmin() || state.openDaysStatus !== 'ready' || state.closuresStatus !== 'ready') return;
  const date = closureCalendarView.selected,
    existing = openDayFor(date);
  if (!existing) {
    if (!closureFor(date)) {
      showMessage('この日はすでに開校日です。');
      return;
    }
    $('openDayDate').value = date;
    $('openDayNote').value = '';
    $('openDaySummary').textContent =
      `${prettyDate(date)}の休校を解除し、この日を開校にします。${openDayWarning(date)}`;
    showDialog('openDayDialog');
    return;
  }
  if (
    !confirm(
      `${prettyDate(date)}の特別開校指定を解除しますか？日曜・祝日または手動休校の設定が再び適用されます。${openDayWarning(date)}`,
    )
  )
    return;
  openDayAction.disabled = true;
  try {
    if (seasonalAuthority.enabled())
      await commands.saveCalendar({ collection: 'schoolOpenDays', date, before: existing, remove: true });
    else {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'schoolOpenDays', date));
      auditChange(
        batch,
        `schoolOpenDays/${date}`,
        existing,
        null,
        '削除',
        `${prettyDate(date)}の特別開校解除`,
      );
      await batch.commit();
    }
    showMessage.success(`${prettyDate(date)}の開校指定を解除しました。${openDayWarning(date)}`);
  } catch (e) {
    trapError(e, '開校指定の解除に失敗しました');
  } finally {
    openDayAction.disabled = false;
  }
});
$('openDayForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!isAdmin() || state.openDaysStatus !== 'ready') return;
  const date = $('openDayDate').value,
    note = $('openDayNote').value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || note.length > 500 || openDayFor(date) || !closureFor(date)) {
    showMessage('日付と開校指定の状態を確認してください。');
    return;
  }
  const button = event.submitter || $('openDayForm').querySelector('button[type=submit]');
  const current = dialogOperationGuard('openDayDialog');
  button.disabled = true;
  try {
    const after = { date, note, updatedBy: state.user.uid, updatedAt: serverTimestamp() };
    if (seasonalAuthority.enabled())
      await commands.saveCalendar({ collection: 'schoolOpenDays', date, before: null, value: { note } });
    else {
      const batch = writeBatch(db);
      batch.set(doc(db, 'schoolOpenDays', date), after);
      auditChange(batch, `schoolOpenDays/${date}`, null, after, '追加', `${prettyDate(date)}の特別開校`);
      await batch.commit();
    }
    if (!current()) return;
    closeDialog('openDayDialog');
    showMessage.success(`${prettyDate(date)}を開校日に変更しました。${openDayWarning(date)}`);
  } catch (e) {
    if (current()) trapError(e, '特別開校日の保存に失敗しました');
  } finally {
    button.disabled = false;
  }
});
// Full-school closure management: only administrators may mutate this collection.
// Stored lesson data remains untouched and becomes visible again if closure is removed.
// School calendar management
function renderClosures() {
  if (!state.user) return;
  const host = $('closureList'),
    grid = $('closureCalendarGrid');
  host.replaceChildren();
  grid.replaceChildren();
  const admin = isAdmin();
  $('addClosure').hidden = !admin;
  openDayAction.hidden = !admin;
  $('closureSelectedAction').hidden = !admin;
  $('closureSelectedExamAction').hidden = !admin;
  $('closureSelectedHint').textContent = admin
    ? '日曜・祝日は原則休校ですが、該当日だけ開校指定にできます。講習は予約枠の同期も必要です。'
    : '閲覧専用です。休校・開校指定や模試の変更は管理者が行います。';
  const [year, month] = closureCalendarView.month.split('-').map(Number);
  $('closureMonthTitle').textContent = `${year}年${month}月`;
  if (state.closuresStatus !== 'ready' || state.openDaysStatus !== 'ready' || state.examStatus !== 'ready') {
    const err =
      state.closuresStatus === 'error' || state.openDaysStatus === 'error' || state.examStatus === 'error';
    const text = err
      ? '休校日または模試予定を読み込めません。Firebaseルールを確認してください。'
      : '休校日・模試予定を読み込んでいます…';
    grid.append(make('p', 'closure-calendar-loading', text));
    host.append(make('div', 'empty', text));
    $('closureMonthCount').textContent = '';
    $('closureSelectedTitle').textContent = prettyDate(closureCalendarView.selected);
    $('closureSelectedStatus').textContent = '読み込み中';
    $('closureSelectedStatus').className = 'closure-selected-status';
    $('closureSelectedCourse').hidden = true;
    $('closureSelectedNote').textContent = text;
    $('closureSelectedExamInfo').textContent = '';
    $('closureSelectedAction').disabled = true;
    openDayAction.hidden = true;
    $('closureSelectedExamAction').disabled = true;
    return;
  }
  $('closureSelectedAction').disabled = false;
  $('closureSelectedExamAction').disabled = false;
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const countDays = new Date(year, month, 0).getDate();
  let closedCount = 0;
  for (let day = 1; day <= countDays; day++) if (closureFor(datePlus(start, day - 1))) closedCount++;
  $('closureMonthCount').textContent =
    `この月の休校日 ${closedCount}日 / 模試 ${Object.values(state.examEvents).filter((e) => e.date.startsWith(closureCalendarView.month)).length}件`;
  const firstWeekday = localDateFromKey(start).getDay();
  const fragment = document.createDocumentFragment();
  for (const weekday of WEEKDAYS) fragment.append(make('span', 'closure-weekday', weekday));
  for (let i = 0; i < 42; i++) {
    const date = datePlus(start, i - firstWeekday),
      record = closureFor(date),
      exam = examFor(date),
      opened = openDayFor(date);
    const outside = !date.startsWith(closureCalendarView.month),
      selected = date === closureCalendarView.selected;
    const course = state.coursesStatus === 'ready' ? courseFor(date) : null;
    const cell = make(
      'button',
      `closure-calendar-day${outside ? ' is-outside' : ''}${record ? ' is-closed' : ''}${record?.automatic ? ' is-automatic' : ''}${opened ? ' is-open-override' : ''}${exam ? ' has-exam' : ''}${course ? ' is-course-period' : ''}${date === todayKey() ? ' is-today' : ''}${selected ? ' is-selected' : ''}`,
    );
    cell.type = 'button';
    cell.setAttribute('aria-pressed', String(selected));
    cell.setAttribute(
      'aria-label',
      `${prettyDate(date)}${record ? '、休校' : ''}${opened ? '、特別開校日' : ''}${record?.note ? '、' + record.note : ''}${exam ? '、' + exam.title + '実施' : ''}${course ? '、' + courseDisplayName(course) + '期間' : ''}`,
    );
    cell.append(make('span', 'closure-calendar-number', String(Number(date.slice(-2)))));
    if (record) cell.append(make('span', 'closure-calendar-closed', '休校'));
    if (opened) cell.append(make('span', 'closure-calendar-open', '開校'));
    if (course) {
      const flag = date === course.startDate ? '開始' : date === course.endDate ? '終了' : '';
      const pill = make('span', 'closure-calendar-course', flag ? `講習${flag}` : '講習');
      pill.title = `${courseDisplayName(course)}：${prettyDate(course.startDate)} 〜 ${prettyDate(course.endDate)}`;
      cell.append(pill);
    }
    if (exam) cell.append(make('span', 'closure-calendar-exam', '模試'));
    if (record?.note) cell.append(make('span', 'closure-calendar-day-note', record.note));
    cell.addEventListener('click', () => {
      closureCalendarView.selected = date;
      closureCalendarView.month = date.slice(0, 7);
      renderClosures();
    });
    fragment.append(cell);
  }
  grid.append(fragment);
  const selected = closureCalendarView.selected,
    record = closureFor(selected),
    explicit = explicitClosureFor(selected),
    exam = examFor(selected),
    opened = openDayFor(selected);
  openDayAction.hidden = !admin || (!opened && !record);
  openDayAction.textContent = opened ? '特別開校指定を解除' : 'この日を開校にする';
  $('addClosure').hidden = !admin || !!opened;
  $('closureSelectedAction').hidden = !admin || !!opened;
  $('closureSelectedTitle').textContent = prettyDate(selected);
  $('closureSelectedStatus').textContent = opened
    ? '特別開校日'
    : exam
      ? '模試実施日'
      : record
        ? '休校'
        : '通常営業日';
  $('closureSelectedStatus').className = 'closure-selected-status' + (record ? ' is-closed' : '');
  const selectedCourse = state.coursesStatus === 'ready' ? courseFor(selected) : null;
  $('closureSelectedCourse').hidden = !selectedCourse;
  $('closureSelectedCourse').textContent = selectedCourse
    ? `${courseDisplayName(selectedCourse)}：${selectedCourse.startDate.slice(0, 4)}年${prettyDate(selectedCourse.startDate)} 〜 ${selectedCourse.endDate.slice(0, 4)}年${prettyDate(selectedCourse.endDate)}${selected === selectedCourse.startDate ? '（講習開始日）' : selected === selectedCourse.endDate ? '（講習最終日）' : ''}`
    : '';
  $('closureSelectedNote').textContent = opened
    ? '休校指定を解除して開校しています。' + (opened.note ? ' ' + opened.note : '')
    : exam
      ? '模試・テストを実施するため、休校扱いを解除しています。'
      : record
        ? record.note || '備考の登録はありません。'
        : 'この日は休校登録されていません。';
  $('closureSelectedExamInfo').textContent = exam
    ? `📝 ${exam.title}｜${exam.start}〜${exam.end}${exam.note ? '｜' + exam.note : ''}`
    : '模試・テストの予定はありません。';
  $('closureSelectedAction').textContent = explicit
    ? '休校内容を編集・登録解除'
    : record?.automatic
      ? '休校日の備考を追加'
      : 'この日を休校にする';
  $('closureSelectedExamAction').textContent = exam ? '模試・テストを編集／削除' : '＋ 模試・テストを登録';
  const records = Object.values(state.closures).sort((a, b) => a.date.localeCompare(b.date));
  for (const record of records) {
    const item = make('div', 'closure-list-item'),
      info = make('div', 'closure-list-info');
    info.append(make('strong', '', prettyDate(record.date)));
    info.append(make('span', 'closure-list-note', record.note || '備考なし'));
    const edit = make('button', 'mini-button', 'カレンダーで見る');
    edit.type = 'button';
    edit.addEventListener('click', () => {
      closureCalendarView.selected = record.date;
      closureCalendarView.month = record.date.slice(0, 7);
      renderClosures();
      $('closureCalendarGrid').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    item.append(info, edit);
    host.append(item);
  }
  for (const opened of Object.values(state.openDays).sort((a, b) => a.date.localeCompare(b.date))) {
    const item = make('div', 'closure-list-item'),
      info = make('div', 'closure-list-info');
    info.append(make('strong', 'closure-open-day-note', `${prettyDate(opened.date)}　特別開校日`));
    info.append(make('span', 'closure-list-note', opened.note || '日曜・祝日などの休校を解除'));
    const view = make('button', 'mini-button', 'カレンダーで見る');
    view.type = 'button';
    view.addEventListener('click', () => {
      closureCalendarView.selected = opened.date;
      closureCalendarView.month = opened.date.slice(0, 7);
      renderClosures();
      $('closureCalendarGrid').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    item.append(info, view);
    host.append(item);
  }
  if (!records.length && !Object.keys(state.openDays).length)
    host.append(
      make('div', 'empty', '手動の休校・特別開校は登録されていません（日曜・祝日は原則休校です）。'),
    );
}
let closureEditBefore = null,
  examEditBefore = null;
function openClosureForm(date = '') {
  if (!isAdmin()) return;
  $('closureForm').reset();
  const closure = explicitClosureFor(date);
  closureEditBefore = closure ? { ...closure } : null;
  $('closureEditingDate').value = closure?.date || '';
  $('closureDate').value = closure?.date || date || state.date;
  $('closureDate').disabled = Boolean(closure);
  $('closureNote').value = closure?.note || '';
  $('closureDialogTitle').textContent = closure
    ? '休校日を編集'
    : automaticClosure(date)
      ? '休校日の備考を追加'
      : '休校日を登録';
  $('deleteClosure').hidden = !closure;
  showDialog('closureDialog');
}
$('closurePrevMonth').addEventListener('click', () => {
  closureCalendarView.month = shiftMonth(closureCalendarView.month + '-01', -1).slice(0, 7);
  closureCalendarView.selected = closureCalendarView.month + '-01';
  renderClosures();
});
$('closureNextMonth').addEventListener('click', () => {
  closureCalendarView.month = shiftMonth(closureCalendarView.month + '-01', 1).slice(0, 7);
  closureCalendarView.selected = closureCalendarView.month + '-01';
  renderClosures();
});
$('closureThisMonth').addEventListener('click', () => {
  closureCalendarView.selected = todayKey();
  closureCalendarView.month = closureCalendarView.selected.slice(0, 7);
  renderClosures();
});
$('closureSelectedAction').addEventListener('click', () => openClosureForm(closureCalendarView.selected));
$('addClosure').addEventListener('click', () => openClosureForm(closureCalendarView.selected));
$('closureForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!isAdmin()) return;
  if (state.closuresStatus !== 'ready') {
    showMessage('休校日情報の読み込み完了後に操作してください。');
    return;
  }
  const date = $('closureDate').value,
    note = $('closureNote').value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || note.length > 500) {
    showMessage('日付と備考を確認してください。');
    return;
  }
  if (explicitClosureFor(date) && !$('closureEditingDate').value) {
    showMessage('この日はすでに休校登録されています。「編集」から変更してください。');
    return;
  }
  const button = event.submitter;
  const current = dialogOperationGuard('closureDialog');
  button.disabled = true;
  try {
    const before = normalAuthority.enabled() ? closureEditBefore : explicitClosureFor(date);
    const after = { date, note, updatedAt: serverTimestamp(), updatedBy: state.user.uid };
    if (seasonalAuthority.enabled())
      await commands.saveCalendar({ collection: 'schoolClosures', date, before, value: { note } });
    else {
      const batch = writeBatch(db);
      batch.set(doc(db, 'schoolClosures', date), after);
      auditChange(
        batch,
        `schoolClosures/${date}`,
        before,
        after,
        before ? '変更' : '追加',
        `${prettyDate(date)}の休校日`,
      );
      await batch.commit();
    }
    if (!current()) return;
    closureCalendarView.selected = date;
    closureCalendarView.month = date.slice(0, 7);
    closeDialog('closureDialog');
    renderClosures();
    showMessage.success(`${prettyDate(date)}の休校設定を保存しました。授業データは削除されません。`);
  } catch (e) {
    if (current()) trapError(e, '休校日の保存に失敗しました');
  } finally {
    button.disabled = false;
  }
});
$('deleteClosure').addEventListener('click', async () => {
  if (!isAdmin()) return;
  const date = $('closureEditingDate').value;
  if (!date || !explicitClosureFor(date)) return;
  const automatic = Boolean(automaticClosure(date));
  if (
    !confirm(
      `${prettyDate(date)}の手動休校設定を解除しますか？${automatic ? '日曜・祝日の休校は引き続き有効です。' : '元の時間割が再び表示されます。'}`,
    )
  )
    return;
  const button = $('deleteClosure');
  const current = dialogOperationGuard('closureDialog');
  button.disabled = true;
  try {
    if (seasonalAuthority.enabled())
      await commands.saveCalendar({
        collection: 'schoolClosures',
        date,
        before: closureEditBefore,
        remove: true,
      });
    else {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'schoolClosures', date));
      auditChange(
        batch,
        `schoolClosures/${date}`,
        explicitClosureFor(date),
        null,
        '削除',
        `${prettyDate(date)}の休校日`,
      );
      await batch.commit();
    }
    if (!current()) return;
    closeDialog('closureDialog');
    renderClosures();
    showMessage.success(
      automatic
        ? '備考を解除しました。日曜・祝日の休校は継続します。'
        : '休校日を解除しました。元の授業予定が再表示されます。',
    );
  } catch (e) {
    if (current()) trapError(e, '休校日の解除に失敗しました');
  } finally {
    button.disabled = false;
  }
});
function openExamForm(date) {
  if (!isAdmin()) return;
  const exam = examFor(date);
  examEditBefore = exam ? { ...exam } : null;
  $('examForm').reset();
  $('examDate').value = date;
  $('examTitle').value = exam?.title || '模試';
  $('examStart').value = exam?.start || '09:00';
  $('examEnd').value = exam?.end || '12:00';
  $('examNote').value = exam?.note || '';
  $('deleteExam').hidden = !exam;
  showDialog('examDialog');
}
$('closureSelectedExamAction').addEventListener('click', () => openExamForm(closureCalendarView.selected));
$('examForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!isAdmin()) return;
  const date = $('examDate').value,
    title = $('examTitle').value.trim(),
    start = $('examStart').value,
    end = $('examEnd').value,
    note = $('examNote').value.trim();
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !title ||
    title.length > 80 ||
    !start ||
    !end ||
    start >= end ||
    note.length > 500
  ) {
    showMessage('模試の日時・名称・備考を確認してください。');
    return;
  }
  const button = event.submitter;
  const current = dialogOperationGuard('examDialog');
  button.disabled = true;
  try {
    const previous = normalAuthority.enabled() ? examEditBefore : examFor(date),
      after = {
        date,
        type: 'exam',
        title,
        start,
        end,
        note,
        updatedBy: state.user.uid,
        updatedAt: serverTimestamp(),
      };
    if (seasonalAuthority.enabled())
      await commands.saveCalendar({
        collection: 'schoolEvents',
        date,
        before: previous,
        value: { title, start, end, note },
      });
    else {
      const batch = writeBatch(db);
      batch.set(doc(db, 'schoolEvents', date), after);
      auditChange(
        batch,
        `schoolEvents/${date}`,
        previous,
        after,
        previous ? '変更' : '追加',
        `${prettyDate(date)}の模試・テスト`,
      );
      await batch.commit();
    }
    if (!current()) return;
    closeDialog('examDialog');
    showMessage.success(`${prettyDate(date)}の模試・テストを登録しました。この日の休校扱いを解除しました。`);
  } catch (error) {
    if (current()) trapError(error, '模試の登録に失敗しました');
  } finally {
    button.disabled = false;
  }
});
$('deleteExam').addEventListener('click', async () => {
  if (!isAdmin()) return;
  const date = $('examDate').value;
  if (!examFor(date)) return;
  if (!confirm(`${prettyDate(date)}の模試・テスト予定を削除しますか？`)) return;
  const button = $('deleteExam');
  const current = dialogOperationGuard('examDialog');
  button.disabled = true;
  try {
    if (seasonalAuthority.enabled())
      await commands.saveCalendar({ collection: 'schoolEvents', date, before: examEditBefore, remove: true });
    else {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'schoolEvents', date));
      auditChange(
        batch,
        `schoolEvents/${date}`,
        examFor(date),
        null,
        '削除',
        `${prettyDate(date)}の模試・テスト`,
      );
      await batch.commit();
    }
    if (!current()) return;
    closeDialog('examDialog');
    showMessage.success('模試・テスト予定を削除しました。日曜・祝日・手動休校の設定が再び適用されます。');
  } catch (error) {
    if (current()) trapError(error, '模試を削除できませんでした');
  } finally {
    button.disabled = false;
  }
});

// Seasonal courses are separate from normal recurring lessons.
// Never delete normal timetable entries when the course becomes active.
const COURSE_NAMES = { spring: '春期講習', summer: '夏期講習', winter: '冬期講習' };
function courseLessons(courseId) {
  return state.entries.filter((e) => e.courseId === courseId);
}
let courseArchiveView = 'active';
async function setCourseArchived(course, archived) {
  if (!isAdmin() || state.coursesStatus !== 'ready') return;
  if (archived && course.endDate >= todayKey()) {
    showMessage('講習期間が終了してから非表示にできます。');
    return;
  }
  const action = archived ? '非表示' : '再表示';
  if (
    !confirm(
      `${courseDisplayName(course)}を${action}にしますか？講習授業・勤務希望・予約データは削除されません。`,
    )
  )
    return;
  try {
    const before = state.courses.find((c) => c.id === course.id);
    const change = { archived, updatedAt: serverTimestamp(), updatedBy: state.user.uid };
    if (seasonalAuthority.enabled()) {
      await commands.patchCourse({ courseId: course.id, before, patch: { archived } });
      showMessage.success(`${courseDisplayName(course)}を${action}にしました。`);
      return;
    }
    const batch = writeBatch(db);
    batch.update(doc(db, 'specialCourses', course.id), change);
    auditChange(
      batch,
      `specialCourses/${course.id}`,
      before,
      { ...before, ...change },
      '変更',
      `${courseDisplayName(course)}の${action}`,
    );
    await batch.commit();
    showMessage.success(`${courseDisplayName(course)}を${action}にしました。`);
  } catch (error) {
    trapError(error, '講習の表示状態を変更できませんでした。Firestoreルールも確認してください。');
  }
}
// Seasonal course management
function renderCourses() {
  if (!isAdmin()) return;
  const host = $('courseList');
  host.replaceChildren();
  if (state.coursesStatus !== 'ready') {
    host.append(
      make(
        'div',
        'empty',
        state.coursesStatus === 'error'
          ? '講習データを読み込めません。Firestoreルールを確認してください。'
          : '講習期間を読み込んでいます…',
      ),
    );
    return;
  }
  const active = state.courses.filter((c) => c.archived !== true);
  const archived = state.courses.filter((c) => c.archived === true);
  const switcher = make('div', 'course-archive-switch');
  for (const [key, label, count] of [
    ['active', '表示中の講習', active.length],
    ['archived', '非表示一覧', archived.length],
  ]) {
    const button = make(
      'button',
      'course-archive-tab' + (courseArchiveView === key ? ' active' : ''),
      `${label}（${count}）`,
    );
    button.type = 'button';
    button.setAttribute('aria-pressed', String(courseArchiveView === key));
    button.addEventListener('click', () => {
      courseArchiveView = key;
      renderCourses();
    });
    switcher.append(button);
  }
  host.append(switcher);
  const courses = [...(courseArchiveView === 'archived' ? archived : active)].sort((x, y) =>
    y.startDate.localeCompare(x.startDate),
  );
  if (!courses.length) {
    host.append(
      make(
        'div',
        'empty',
        courseArchiveView === 'archived'
          ? '非表示にした講習はありません。'
          : '表示中の講習はありません。「＋ 講習期間を登録」から追加できます。',
      ),
    );
    return;
  }
  for (const course of courses) {
    const record = make('div', 'course-list-item');
    const info = make('div', 'course-list-info');
    info.append(make('strong', '', courseDisplayName(course)));
    info.append(
      make(
        'span',
        '',
        `${course.startDate.slice(0, 4)}年${prettyDate(course.startDate)} 〜 ${course.endDate.slice(0, 4)}年${prettyDate(course.endDate)}`,
      ),
    );
    info.append(
      make(
        'span',
        '',
        `${course.periods.length}コマ構成 / 講習授業 ${state.entriesStatus === 'ready' ? courseLessons(course.id).length + '件' : '読込中'}`,
      ),
    );
    info.append(
      make('span', '', course.periods.map((r, i) => `${i + 1}限 ${r.start}〜${r.end}`).join(' · ')),
    );
    info.append(make('span', '', `講師希望締切：${formatDeadline(course)}`));
    const actions = make('div', 'course-list-actions');
    if (course.archived === true) {
      const restore = make('button', 'mini-button course-archive-action', '↩ 再表示する');
      restore.type = 'button';
      restore.addEventListener('click', () => setCourseArchived(course, false));
      actions.append(restore);
      record.classList.add('is-archived');
    } else {
      const edit = make('button', 'mini-button', '編集');
      edit.type = 'button';
      edit.addEventListener('click', () => openCourseForm(course.id));
      const jump = make('button', 'mini-button', '開始日の時間割');
      jump.type = 'button';
      jump.addEventListener('click', () => {
        state.date = course.startDate;
        nav('adminSchedule');
      });
      const grid = make('button', 'mini-button', '表で配置');
      grid.type = 'button';
      grid.addEventListener('click', () => {
        if (openCourseEditor(course.id)) nav('courseEditor');
      });
      const avail = make('button', 'mini-button', '勤務希望・提出状況');
      avail.type = 'button';
      avail.addEventListener('click', () => openAvailabilityForCourse(course.id));
      const hide = make('button', 'mini-button course-archive-action', '非表示にする');
      hide.type = 'button';
      hide.disabled = course.endDate >= todayKey();
      hide.title = hide.disabled ? '講習期間が終了してから操作できます' : '講習を一覧から非表示にします';
      hide.addEventListener('click', () => setCourseArchived(course, true));
      actions.append(edit, avail, jump, grid, hide);
    }
    record.append(info, actions);
    host.append(record);
  }
}
function addCoursePeriodRow(period = {}) {
  const root = $('coursePeriodRows');
  if (root.children.length >= 12) {
    showMessage('講習は最大12コマまで登録できます。');
    return;
  }
  const row = make('div', 'course-period-row');
  const start = make('input');
  start.type = 'time';
  start.required = true;
  start.value = period.start || '';
  start.setAttribute('aria-label', 'コマ開始時刻');
  const end = make('input');
  end.type = 'time';
  end.required = true;
  end.value = period.end || '';
  end.setAttribute('aria-label', 'コマ終了時刻');
  const remove = make('button', 'mini-button', '削除');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    if (root.children.length <= 1) {
      showMessage('最低1コマ必要です。');
      return;
    }
    row.remove();
  });
  row.append(make('span', 'course-period-number', '時間'), start, make('span', '', '〜'), end, remove);
  root.append(row);
}
function openCourseForm(courseId = '') {
  if (!isAdmin()) return;
  const course = state.courses.find((c) => c.id === courseId);
  $('courseForm').reset();
  $('courseId').value = course?.id || '';
  $('courseDialogTitle').textContent = course ? '講習期間を編集' : '講習期間を登録';
  $('courseType').value = course?.type || 'spring';
  $('courseStart').value = course?.startDate || '';
  $('courseEnd').value = course?.endDate || '';
  $('courseDeadline').value = course?.availabilityDeadline?.toDate
    ? localDateTimeInput(course.availabilityDeadline.toDate())
    : '';
  $('coursePeriodRows').replaceChildren();
  (
    course?.periods || [
      { start: '09:00', end: '09:55' },
      { start: '10:00', end: '10:55' },
      { start: '11:00', end: '11:55' },
    ]
  ).forEach(addCoursePeriodRow);
  $('deleteCourse').hidden = !course;
  $('courseDeleteNotice').hidden = true;
  $('courseDeleteNoticeMessage').textContent = '';
  showDialog('courseDialog');
}
function openCourseDeadlineEditor(courseId) {
  if (!isAdmin()) return;
  const course = state.courses.find((c) => c.id === courseId);
  if (!course) {
    showMessage('講習期間が見つかりません。');
    return;
  }
  $('courseDeadlineForm').reset();
  $('deadlineEditCourseId').value = course.id;
  $('deadlineEditCourseLabel').textContent =
    `${courseDisplayName(course)}：${prettyDate(course.startDate)}〜${prettyDate(course.endDate)}`;
  $('deadlineEditValue').value = availabilityDeadlineDate(course)
    ? localDateTimeInput(availabilityDeadlineDate(course))
    : '';
  showDialog('courseDeadlineDialog');
}
$('courseDeadlineForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!isAdmin()) return;
  if (state.coursesStatus !== 'ready') {
    showMessage('講習データの読み込み完了後に変更してください。');
    return;
  }
  const id = $('deadlineEditCourseId').value;
  if (!state.courses.some((course) => course.id === id)) {
    showMessage('講習期間が見つかりません。画面を再読み込みしてください。');
    return;
  }
  const value = $('deadlineEditValue').value,
    date = value ? new Date(value + ':00+09:00') : null;
  if (!date || Number.isNaN(date.getTime())) {
    showMessage('提出締切の日時を入力してください。');
    return;
  }
  const button = event.submitter || $('courseDeadlineForm').querySelector('[type="submit"]');
  const current = dialogOperationGuard('courseDeadlineDialog');
  button.disabled = true;
  try {
    const before = state.courses.find((c) => c.id === id),
      change = { availabilityDeadline: date, updatedBy: state.user.uid, updatedAt: serverTimestamp() };
    if (seasonalAuthority.enabled()) {
      await commands.patchCourse({ courseId: id, before, patch: { availabilityDeadline: date } });
    } else {
      const batch = writeBatch(db);
      batch.update(doc(db, 'specialCourses', id), change);
      auditChange(
        batch,
        `specialCourses/${id}`,
        before,
        { ...before, ...change },
        '変更',
        `${before?.name || '講習'}の勤務希望提出締切`,
      );
      await batch.commit();
    }
    if (!current()) return;
    closeDialog('courseDeadlineDialog');
    showMessage.success('勤務希望の提出締切を変更しました。');
  } catch (e) {
    if (current()) trapError(e, '提出締切の変更に失敗しました');
  } finally {
    button.disabled = false;
  }
});
$('addCourse').addEventListener('click', () => openCourseForm());
$('addCoursePeriod').addEventListener('click', () => addCoursePeriodRow());
$('courseForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!isAdmin()) return;
  if (state.coursesStatus !== 'ready' || state.entriesStatus !== 'ready') {
    showMessage('講習・時間割データの読込完了後に操作してください。');
    return;
  }
  const id = $('courseId').value || doc(collection(db, 'specialCourses')).id;
  const type = $('courseType').value,
    name = COURSE_NAMES[type],
    startDate = $('courseStart').value,
    endDate = $('courseEnd').value;
  const deadlineText = $('courseDeadline').value;
  const deadline = deadlineText ? new Date(deadlineText + ':00+09:00') : null;
  if (deadlineText && (!deadline || Number.isNaN(deadline.getTime()))) {
    showMessage('勤務希望の提出締切を正しく入力してください。');
    return;
  }
  const periods = [...$('coursePeriodRows').children].map((row) => ({
    start: row.querySelectorAll('input')[0].value,
    end: row.querySelectorAll('input')[1].value,
  }));
  if (
    !name ||
    !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(endDate) ||
    startDate > endDate
  ) {
    showMessage('講習の種類と開始日・終了日を確認してください。');
    return;
  }
  if (
    !periods.length ||
    periods.length > 12 ||
    periods.some(
      (p) =>
        !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(p.start) ||
        !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(p.end) ||
        p.start >= p.end,
    )
  ) {
    showMessage('コマの開始・終了時刻を確認してください（最大12コマ）。');
    return;
  }
  periods.sort((a, b) => a.start.localeCompare(b.start));
  if (periods.some((p, i) => i > 0 && p.start < periods[i - 1].end)) {
    showMessage('コマ同士の時間が重複しています。');
    return;
  }
  if (state.courses.some((c) => c.id !== id && startDate <= c.endDate && endDate >= c.startDate)) {
    showMessage('他の講習期間と日付が重複しています。期間を確認してください。');
    return;
  }
  const existing = courseLessons(id);
  if (
    existing.some(
      (e) =>
        e.date < startDate ||
        e.date > endDate ||
        !periods.some((p) => p.start === e.start && p.end === e.end),
    )
  ) {
    showMessage('登録済み講習授業が新しい期間・コマから外れます。先に授業の日付・時間を調整してください。');
    return;
  }
  const button = event.submitter;
  const current = dialogOperationGuard('courseDialog');
  button.disabled = true;
  try {
    const before = state.courses.find((c) => c.id === id),
      after = {
        ...cleanRecord(before),
        type,
        name,
        startDate,
        endDate,
        periods,
        availabilityDeadline: deadline,
        archived: before?.archived === true,
        updatedBy: state.user.uid,
        updatedAt: serverTimestamp(),
      };
    if (before && !sameCourseStructure(before, after)) {
      if (state.availabilityStatus[id] !== 'ready')
        throw Error('勤務希望を確認できないため、講習構成を変更できません。');
      const data = (await bookingEditorCall({ action: 'getSettings', courseId: id })).data;
      if (!current()) return;
      if (!data || !Object.hasOwn(data, 'settings'))
        throw Error('予約設定を確認できないため、講習構成を変更できません。');
      assertCourseStructureEditable({
        before,
        value: after,
        settings: data.settings,
        hasLessons: existing.length > 0,
        hasAvailability: [...state.availability].some(
          ([key, v]) => key.startsWith(id + '/') && (v.slots || []).length > 0,
        ),
      });
    }
    if (seasonalAuthority.enabled()) {
      const value = {
        type,
        name,
        startDate,
        endDate,
        periods,
        availabilityDeadline: deadline,
        archived: before?.archived === true,
      };
      await commands.saveCourse({ courseId: id, before: before || null, value });
    } else {
      const batch = writeBatch(db);
      batch.set(doc(db, 'specialCourses', id), after);
      auditChange(
        batch,
        `specialCourses/${id}`,
        before,
        after,
        before ? '変更' : '追加',
        `${name}期間・コマ設定`,
      );
      await batch.commit();
    }
    if (!current()) return;
    closeDialog('courseDialog');
    showMessage.success(`${name}期間を保存しました。期間内は講習授業だけが表示されます。`);
  } catch (e) {
    if (current()) trapError(e, '講習期間の保存に失敗しました');
  } finally {
    button.disabled = false;
  }
});
$('deleteCourse').addEventListener('click', async () => {
  if (!isAdmin()) return;
  if (state.entriesStatus !== 'ready') {
    showMessage('時間割データの読込完了後に操作してください。');
    return;
  }
  const id = $('courseId').value,
    course = state.courses.find((c) => c.id === id);
  if (!course) return;
  if (courseLessons(id).length) {
    showMessage('講習授業が登録されています。削除前に講習授業をすべて削除してください。');
    return;
  }
  if (
    !confirm(
      `${courseDisplayName(course)}（${prettyDate(course.startDate)}〜${prettyDate(course.endDate)}）を削除しますか？期間内の通常授業が再表示されます。`,
    )
  )
    return;
  const current = dialogOperationGuard('courseDialog');
  const button = $('deleteCourse');
  button.disabled = true;
  $('courseDeleteNotice').hidden = true;
  try {
    if (seasonalAuthority.enabled()) {
      await commands.deleteCourse({ courseId: id, before: course });
      if (!current()) return;
      closeDialog('courseDialog');
      showMessage.success('空の講習期間を削除しました。');
      return;
    }
    const availabilityDocs = await getDocs(collection(db, 'specialCourses', id, 'teacherAvailability'));
    if (!current()) return;
    if (availabilityDocs.size > 170)
      throw Error('勤務希望が多数あるため一度に削除できません。運営に相談してください。');
    const batch = writeBatch(db);
    const group = doc(collection(db, 'auditLogs')).id;
    for (const snapshot of availabilityDocs.docs) {
      batch.delete(snapshot.ref);
      auditChange(
        batch,
        snapshot.ref.path,
        snapshot.data(),
        null,
        '削除',
        `${course.name}の講師勤務希望`,
        group,
      );
    }
    const metaRef = doc(db, 'specialCourses', id, 'scheduleMeta', 'state');
    const meta = await getDoc(metaRef);
    if (!current()) return;
    if (meta.exists()) {
      batch.delete(metaRef);
      auditChange(batch, metaRef.path, meta.data(), null, '削除', `${course.name}の配置管理情報`, group);
    }
    batch.delete(doc(db, 'specialCourses', id));
    auditChange(batch, `specialCourses/${id}`, course, null, '削除', `${course.name}講習期間`, group);
    await batch.commit();
    if (!current()) return;
    closeDialog('courseDialog');
    showMessage.success('講習期間と勤務希望を解除しました。通常授業が再表示されます。');
  } catch (e) {
    if (!current()) return;
    console.error('講習期間削除エラー', e);
    const permission = String(e?.code || '').includes('permission-denied');
    const note = $('courseDeleteNotice');
    $('courseDeleteNoticeTitle').textContent = permission
      ? '予約設定またはアクセス権限により削除できません'
      : '講習期間の解除に失敗しました';
    $('courseDeleteNoticeMessage').textContent = permission
      ? 'この講習に「講習予約の受付設定（bookingSettings）」が存在すると、講習授業が0件でもFirestoreの保護ルールで削除が拒否されます。予約・QR・受付枠などの関連データはサーバー側で安全に整理する必要があります。設定がない場合は管理者権限とFirestoreルールを確認してください。'
      : String(e?.message || 'Firebaseとの通信または関連データの確認に失敗しました。').slice(0, 300);
    note.hidden = false;
    note.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    showMessage(
      permission
        ? '予約設定が残っている可能性があります。下の説明を確認してください。'
        : '講習期間を解除できませんでした。下の説明を確認してください。',
    );
  } finally {
    button.disabled = false;
  }
});

function renderTeacherStudents() {
  if (isAdmin() || !state.user) return;
  renderStudentTable({
    searchId: 'teacherStudentSearch',
    levelId: 'teacherStudentLevel',
    sortId: 'teacherStudentSort',
    resultsId: 'teacherStudentResults',
    rowsId: 'teacherStudentRows',
    canEdit: false,
  });
}
function renderCount() {
  if (!isAdmin()) return;
  renderStudentTable({
    searchId: 'studentSearch',
    levelId: 'studentLevel',
    sortId: 'studentSort',
    resultsId: 'studentResults',
    rowsId: 'countRows',
    canEdit: true,
  });
}
// Notification inbox: every signed-in member can read, mark as read,
// and delete only their OWN items. A teacher's availability announcement is
// generated as a restricted typed event; free-form notices require admin role.
const notificationNewestFirst = (a, b) => {
  const millis = (n) => n.createdAt?.toMillis?.() ?? (n.createdAt?.seconds || 0) * 1000;
  return millis(b) - millis(a) || b.id.localeCompare(a.id);
};
function visibleNotifications() {
  return [...state.notices].sort(notificationNewestFirst).slice(0, 10);
}
// Official announcements are shared, time-limited Firestore documents.
// They are never part of the deletable personal notification inbox.
const announcementMillis = (value) =>
  value?.toMillis?.() ?? (value?.seconds != null ? value.seconds * 1000 : NaN);
const announcedDateTime = (value) => {
  const millis = announcementMillis(value);
  return Number.isFinite(millis)
    ? new Date(millis).toLocaleString('ja-JP', {
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '日時未設定';
};
function visibleOfficialAnnouncements() {
  const now = Date.now();
  return state.officialAnnouncements
    .filter((a) => {
      const start = announcementMillis(a.startAt),
        end = announcementMillis(a.endAt);
      return Number.isFinite(start) && Number.isFinite(end) && start <= now && now < end;
    })
    .sort(
      (a, b) => announcementMillis(b.createdAt) - announcementMillis(a.createdAt) || b.id.localeCompare(a.id),
    );
}
function renderOfficialAnnouncements() {
  const notices = visibleOfficialAnnouncements(),
    section = $('officialNoticesSection'),
    parent = $('officialNoticeList');
  section.hidden = notices.length === 0;
  parent.replaceChildren();
  for (const n of notices) {
    const seen = state.officialSeenReady && state.officialSeenIds.has(n.id);
    const card = make('div', 'notification official-notice' + (seen ? '' : ' unread'));
    card.append(make('strong', 'official-notice-title', '📌 運営からのお知らせ'));
    card.append(make('p', 'official-notice-message', n.message || ''));
    card.append(
      make(
        'small',
        'official-notice-period',
        `掲載期間：${announcedDateTime(n.startAt)} ～ ${announcedDateTime(n.endAt)}`,
      ),
    );
    card.append(
      make('small', 'official-notice-lock', '掲載期間中は削除できません。閲覧すると未読バッジのみ消えます。'),
    );
    parent.append(card);
  }
}
function renderOwnerAnnouncementManagement() {
  const wrap = $('ownerAnnouncementManagement'),
    list = $('ownerAnnouncementList');
  wrap.hidden = !isOwner();
  list.replaceChildren();
  if (!isOwner()) return;
  const sorted = [...state.officialAnnouncements].sort(
    (a, b) => announcementMillis(b.createdAt) - announcementMillis(a.createdAt),
  );
  if (!sorted.length) {
    list.append(make('p', 'muted', '掲載したお知らせはまだありません。'));
    return;
  }
  for (const n of sorted.slice(0, 12)) {
    const now = Date.now(),
      start = announcementMillis(n.startAt),
      end = announcementMillis(n.endAt);
    const status = now < start ? '掲載予約中' : now >= end ? '掲載終了' : '掲載中';
    const node = make('div', 'owner-announcement-row');
    const text = make('div', 'owner-announcement-text');
    text.append(make('strong', '', `${status}｜${(n.message || '').slice(0, 90)}`));
    text.append(make('small', '', `${announcedDateTime(n.startAt)} ～ ${announcedDateTime(n.endAt)}`));
    const button = make('button', 'notification-delete', '掲載を取り消す');
    button.type = 'button';
    button.addEventListener('click', async () => {
      if (!confirm('この運営のお知らせの掲載を取り消しますか？管理者・講師の画面からも消えます。')) return;
      button.disabled = true;
      try {
        await deleteDoc(doc(db, 'officialAnnouncements', n.id));
        showMessage.success('お知らせの掲載を取り消しました。');
      } catch (error) {
        button.disabled = false;
        trapError(error, '掲載を取り消せませんでした');
      }
    });
    node.append(text, button);
    list.append(node);
  }
}
async function markVisibleOfficialRead() {
  if (!state.user || !state.officialSeenReady) return;
  const ids = visibleOfficialAnnouncements()
    .map((n) => n.id)
    .filter((id) => !state.officialSeenIds.has(id));
  if (!ids.length) return;
  try {
    await setDoc(
      doc(db, 'announcementReadStates', state.user.uid),
      { seenIds: arrayUnion(...ids), updatedAt: serverTimestamp() },
      { merge: true },
    );
  } catch (error) {
    trapError(error, '運営のお知らせを既読にできませんでした');
  }
}
function notificationText(n) {
  if (n.kind === 'broadcast') {
    const sender = state.people.find((p) => p.id === n.senderUid);
    const title =
      sender?.role === 'owner'
        ? '運営からのお知らせ'
        : sender?.role === 'admin'
          ? `管理者${sender.name ? '（' + sender.name + '）' : ''}からのお知らせ`
          : 'スタッフからのお知らせ';
    return `【${title}】\n${n.message || ''}`;
  }
  if (n.kind === 'availability') {
    const teacher = state.people.find((p) => p.id === n.senderUid);
    const course = state.courses.find((c) => c.id === n.courseId);
    const name = teacher?.name?.trim() || '講師';
    return `${name}から${course?.name ? course.name + 'の' : ''}勤務希望が提出されました。`;
  }
  return n.message || '授業が変更されました。';
}
let noticeCleanupBusy = false;
async function pruneOldNotices() {
  if (noticeCleanupBusy || !state.user || state.notices.length <= 10) return;
  // Server snapshot only; a pending local notification must not be pruned.
  noticeCleanupBusy = true;
  const uid = state.user.uid;
  try {
    const extras = [...state.notices].sort(notificationNewestFirst).slice(10);
    for (let start = 0; start < extras.length; start += 400) {
      const batch = writeBatch(db);
      for (const n of extras.slice(start, start + 400))
        batch.delete(doc(db, 'notifications', uid, 'items', n.id));
      await batch.commit();
    }
  } catch (error) {
    console.warn('古い通知の整理に失敗しました', error);
  } finally {
    noticeCleanupBusy = false;
  }
}
function renderNoticeButton() {
  const unread =
    visibleNotifications().filter((n) => n.read !== true).length +
    (state.officialSeenReady
      ? visibleOfficialAnnouncements().filter((n) => !state.officialSeenIds.has(n.id)).length
      : 0);
  $('noticeCount').hidden = unread === 0;
  $('noticeCount').textContent = String(unread);
  $('notificationButton').setAttribute('aria-label', unread ? `通知・未読${unread}件` : '通知を表示');
}
let rankingNoticeOpen;
// Notification inbox
function renderNotifications() {
  renderOfficialAnnouncements();
  renderOwnerAnnouncementManagement();
  const parent = $('notificationList');
  parent.replaceChildren();
  const notices = visibleNotifications();
  $('noticeRetention').textContent =
    `通常通知は直近${notices.length}件（最大10件）。本人が削除できます。運営のお知らせは別枠で期間中表示されます。`;
  $('deleteAllNotices').disabled = notices.length === 0;
  if (!notices.length) {
    parent.append(make('div', 'empty', 'その他の通知はありません。'));
    return;
  }
  for (const n of notices) {
    const node = make('div', 'notification' + (n.read === true ? '' : ' unread'));
    const header = make('div', 'notification-row');
    const label = make('button', 'notification-open', notificationText(n));
    label.type = 'button';
    const rankingTarget =
      n.kind === 'rankingAchievement' && ['badges', 'history'].includes(n.target) && rankingNoticeOpen;
    if (rankingTarget) {
      label.title = n.target === 'badges' ? '獲得バッジを表示' : '表彰履歴を表示';
      label.addEventListener('click', () => rankingNoticeOpen(n.target));
    } else if (
      (n.kind === 'availability' && isAdmin()) ||
      (n.kind === 'student' && n.studentId) ||
      (n.date && /^\d{4}-\d{2}-\d{2}$/.test(n.date))
    ) {
      label.title =
        n.kind === 'availability'
          ? 'タップして勤務希望を表示'
          : n.kind === 'student'
            ? 'タップして生徒情報を表示'
            : n.kind === 'lesson'
              ? 'タップして授業の詳細へ移動'
              : 'タップして対象日の時間割へ移動';
      label.addEventListener('click', () => openNotificationTarget(n));
    } else label.disabled = true;
    header.append(label);
    const del = make('button', 'notification-delete', '削除');
    del.type = 'button';
    del.setAttribute('aria-label', 'この通知を削除');
    del.addEventListener('click', async () => {
      del.disabled = true;
      try {
        await deleteDoc(doc(db, 'notifications', state.user.uid, 'items', n.id));
      } catch (error) {
        del.disabled = false;
        trapError(error, '通知を削除できませんでした');
      }
    });
    header.append(del);
    node.append(header);
    const time = n.createdAt?.toDate?.();
    node.append(make('small', '', time ? time.toLocaleString('ja-JP') : '日時情報なし'));
    if (!label.disabled && !rankingTarget)
      node.append(
        make(
          'small',
          'notification-jump-hint',
          n.kind === 'availability'
            ? 'タップすると講師の勤務希望に移動します'
            : n.kind === 'student'
              ? 'タップすると生徒情報に移動します'
              : 'タップすると該当の時間割に移動します',
        ),
      );
    parent.append(node);
  }
}
async function markVisibleNoticesRead() {
  const unread = visibleNotifications().filter((n) => n.read !== true);
  if (!unread.length || !state.user) return;
  try {
    const batch = writeBatch(db),
      uid = state.user.uid;
    for (const n of unread) batch.update(doc(db, 'notifications', uid, 'items', n.id), { read: true });
    await batch.commit();
  } catch (error) {
    trapError(error, '通知を既読にできませんでした');
  }
}
$('notificationButton').addEventListener('click', () => {
  renderNotifications();
  showDialog('notificationDialog');
  // The unread badge clears when its notifications have been viewed.
  markVisibleNoticesRead();
  markVisibleOfficialRead();
});
$('deleteAllNotices').addEventListener('click', async () => {
  const notices = visibleNotifications();
  if (!notices.length || !state.user) return;
  if (!confirm(`表示中の通知${notices.length}件を削除しますか？`)) return;
  const button = $('deleteAllNotices');
  button.disabled = true;
  try {
    const batch = writeBatch(db);
    for (const n of notices) batch.delete(doc(db, 'notifications', state.user.uid, 'items', n.id));
    await batch.commit();
  } catch (error) {
    trapError(error, '通知を削除できませんでした');
  } finally {
    button.disabled = false;
  }
});
$('broadcastForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!isOwner()) return;
  const content = $('broadcastMessage').value.trim();
  const start = new Date($('broadcastStart').value + ':00+09:00'),
    end = new Date($('broadcastEnd').value + ':00+09:00');
  if (!content || content.length > 450) {
    showMessage('運営のお知らせは1〜450文字で入力してください。');
    return;
  }
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    end <= start ||
    end.getTime() <= Date.now()
  ) {
    showMessage('掲載開始・掲載終了の日時を確認してください。終了は開始より後、かつ未来にしてください。');
    return;
  }
  if (
    !confirm(
      `次の期間、管理者・講師に運営のお知らせを掲載しますか？\n${start.toLocaleString('ja-JP')} ～ ${end.toLocaleString('ja-JP')}\n※掲載期間中、受信者は削除できません。`,
    )
  )
    return;
  const button = $('broadcastSend');
  const current = dialogOperationGuard('notificationDialog');
  button.disabled = true;
  try {
    await setDoc(doc(collection(db, 'officialAnnouncements')), {
      message: content,
      startAt: start,
      endAt: end,
      createdBy: state.user.uid,
      createdAt: serverTimestamp(),
    });
    if (!current()) return;
    $('broadcastMessage').value = '';
    showMessage.success('運営のお知らせを登録しました。指定した期間に全スタッフへ表示されます。');
  } catch (error) {
    if (current()) trapError(error, '運営のお知らせを登録できませんでした');
  } finally {
    button.disabled = false;
  }
});
function addRegularRow(slot = {}) {
  const row = make('div', 'regular-row');
  row.regularSource = { ...slot };
  row.dataset.slotId = slot.id || doc(collection(db, 'schoolStudents')).id;
  const fields = [
    ['weekday', '曜日', 'select'],
    ['start', '開始', 'time'],
    ['end', '終了', 'time'],
    ['teacherUid', '担当教師', 'select'],
    ['subject', '教科（任意）', 'text'],
    ['activeFrom', '適用開始', 'date'],
  ];
  for (const [key, label, type] of fields) {
    const wrap = make('label', '', label);
    const el = make(type === 'select' ? 'select' : 'input');
    el.dataset.field = key;
    if (type !== 'select') el.type = type;
    if (key === 'weekday')
      WEEKDAYS.forEach((w, i) => {
        const opt = make('option', '', w + '曜日');
        opt.value = String(i);
        el.append(opt);
      });
    if (key === 'teacherUid')
      state.people
        .filter((p) => isAssignableTeacher(p.role))
        .forEach((p) => {
          const opt = make('option', '', p.name || '教師名未登録');
          opt.value = p.id;
          el.append(opt);
        });
    const defaultValue = {
      weekday: '3',
      start: '17:30',
      end: '18:25',
      teacherUid: state.people.find((p) => isAssignableTeacher(p.role))?.id || '',
      subject: '',
      activeFrom: todayKey(),
    };
    el.value = String(slot[key] ?? defaultValue[key]);
    if (key === 'subject') el.placeholder = '例：数学';
    el.required = key !== 'subject';
    wrap.append(el);
    row.append(wrap);
  }
  const remove = make('button', 'danger-soft', '削除');
  remove.type = 'button';
  remove.addEventListener('click', () => row.remove());
  row.append(remove);
  $('regularRows').append(row);
}
$('addRegularRow').addEventListener('click', () => addRegularRow());
function collectRegularSlots() {
  const slots = {};
  for (const row of $('regularRows').children) {
    const info = { ...row.regularSource, id: row.dataset.slotId };
    for (const field of row.querySelectorAll('[data-field]')) info[field.dataset.field] = field.value.trim();
    info.weekday = Number(info.weekday);
    if (
      !Number.isInteger(info.weekday) ||
      info.weekday < 0 ||
      info.weekday > 6 ||
      !info.teacherUid ||
      !info.activeFrom ||
      !info.start ||
      !info.end ||
      info.start >= info.end ||
      !state.people.some((p) => p.id === info.teacherUid && isAssignableTeacher(p.role))
    ) {
      throw Error('通常授業の曜日・時間・担当講師・適用開始日を確認してください。');
    }
    if (info.activeUntil && info.activeUntil < info.activeFrom)
      throw Error('通常授業の適用終了日より後に開始日を設定できません。');
    if (
      Object.values(slots).some(
        (s) =>
          s.weekday === info.weekday &&
          s.start < info.end &&
          s.end > info.start &&
          (!s.activeUntil || info.activeFrom <= s.activeUntil) &&
          (!info.activeUntil || s.activeFrom <= info.activeUntil),
      )
    )
      throw Error('同じ生徒の通常授業が重複しています。');
    // Do not assign a new weekly lesson on a teacher's regular day off.
    // Historical mismatches may be kept while other student fields are edited.
    const previousStudent = state.students.find((x) => x.id === $('studentId').value);
    const previous = previousStudent?.regularSlots?.[info.id];
    const assignmentChanged =
      !previous ||
      Number(previous.weekday) !== info.weekday ||
      previous.teacherUid !== info.teacherUid ||
      previous.start !== info.start ||
      previous.end !== info.end ||
      (previous.activeFrom || '') !== info.activeFrom ||
      (previous.activeUntil || '') !== (info.activeUntil || '');
    if (assignmentChanged && !teacherWorkDataReady())
      throw Error('勤務設定を確認できないため、通常授業の新規・変更は保存できません。');
    const weekly =
      state.teacherWeeklyWorkStatus === 'ready' ? state.teacherWeeklyWork?.[info.teacherUid] : null;
    const allowedWeeklyPeriods = weekly?.periodsByWeekday?.[info.weekday] || [];
    const requiredPeriods = CLASS_PERIODS.filter((p) => info.start < p.end && p.start < info.end);
    const outsideWeeklyWork =
      weekly &&
      (Object.prototype.hasOwnProperty.call(weekly, 'periodsByWeekday')
        ? !requiredPeriods.length || requiredPeriods.some((p) => !allowedWeeklyPeriods.includes(p.number))
        : !weekly.weekdays?.includes(info.weekday));
    if (assignmentChanged && outsideWeeklyWork) {
      throw Error(
        '担当講師の通常勤務時間外です。講師管理で勤務コマを確認するか、別の担当講師を選んでください。',
      );
    }
    slots[info.id] = info;
  }
  return slots;
}

let studentEditBaseline = null,
  studentEditRecord = null;
// Student editing and enrollment
function openStudent(id) {
  if (!isAdmin()) return;
  const student = state.students.find((s) => s.id === id);
  studentEditRecord = student ? { ...student } : null;
  studentEditBaseline = recordFingerprint(cleanRecord(student));
  $('studentForm').reset();
  $('studentId').value = id || '';
  $('studentDialogTitle').textContent = student ? '生徒情報を編集' : '生徒を登録';
  $('deleteStudent').hidden = true;
  $('withdrawStudent').hidden = !student || isWithdrawn(student);
  $('withdrawStudent').disabled = !seasonalAuthority.enabled();
  $('withdrawStudent').title = seasonalAuthority.enabled() ? '' : '管理用APIの準備が必要です';
  for (const [field, key] of [
    ['studentName', 'name'],
    ['studentGrade', 'grade'],
    ['studentSchool', 'school'],
    ['studentTextbook', 'textbook'],
    ['studentRemarks', 'remarks'],
  ])
    $(field).value =
      field === 'studentGrade' && student ? displayStudentGrade(student) : student?.[key] || '';
  $('regularRows').replaceChildren();
  everySlot(student || {}).forEach((slot) => addRegularRow(slot));
  const note = $('legacyRegularNote');
  note.hidden = !(student?.regular && !everySlot(student).length);
  if (!note.hidden)
    note.textContent = `以前の通常予定：${student.regular}（旧形式のため、自動反映するには上の「通常授業を追加」で担当教師・教科も設定してください）`;
  showDialog('studentDialog');
}
$('addStudent').addEventListener('click', () => openStudent(''));
async function updateStudentEntryLabels(studentId, studentData, sameSession) {
  const docs = await getDocs(query(collection(db, 'timetableEntries'), where('studentId', '==', studentId)));
  if (!sameSession()) return;
  let batch = writeBatch(db),
    count = 0;
  const group = doc(collection(db, 'auditLogs')).id;
  for (const snapshot of docs.docs) {
    const change = { studentName: studentData.name, grade: studentData.grade, school: studentData.school };
    if (Object.entries(change).every(([key, value]) => snapshot.data()[key] === value)) continue;
    batch.update(snapshot.ref, change);
    auditChange(
      batch,
      snapshot.ref.path,
      snapshot.data(),
      { ...snapshot.data(), ...change },
      '変更',
      `${studentData.name}さんの授業表示情報`,
      group,
    );
    count++;
    if (count === 175) {
      await batch.commit();
      if (!sameSession()) return;
      batch = writeBatch(db);
      count = 0;
    }
  }
  if (count) await batch.commit();
  if (!sameSession()) return;
  const recipients = [
    ...new Set(
      docs.docs
        .filter((d) => d.data().date >= todayKey())
        .map((d) => d.data().teacherUid)
        .filter(Boolean),
    ),
  ];
  await sendStudentNotifications(
    recipients,
    studentId,
    studentData.name,
    '生徒情報（氏名・学年・学校など）が更新されました。',
  );
}
$('studentForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!isAdmin() || event.submitter?.disabled) return;
  const id = $('studentId').value || doc(collection(db, 'schoolStudents')).id;
  const before = normalAuthority.enabled() ? studentEditRecord : state.students.find((s) => s.id === id),
    wasEditing = Boolean($('studentId').value);
  let slots;
  try {
    slots = collectRegularSlots();
  } catch (error) {
    showMessage.error(error.message);
    return;
  }
  const regular = Object.keys(slots).length
    ? formatRegular(slots)
    : Object.keys(before?.regularSlots || {}).length
      ? ''
      : before?.regular || '';
  const data = {
    name: $('studentName').value.trim(),
    grade: $('studentGrade').value.trim(),
    gradeYear: academicYearJST(),
    school: $('studentSchool').value.trim(),
    regular,
    regularSlots: slots,
    textbook: $('studentTextbook').value.trim(),
    remarks: $('studentRemarks').value.trim(),
  };
  if (!data.name || !data.grade) {
    showMessage('生徒名と学年を入力してください。');
    return;
  }
  if (before?.enrollmentStatus != null) {
    showMessage('在籍状態を含む生徒の編集は管理用APIの対応が必要です。履歴を保持して停止しました。');
    return;
  }
  const sameSession = sessionGuard();
  const current = dialogOperationGuard('studentDialog');
  const expectedStudent = studentEditBaseline;
  const button = event.submitter;
  button.disabled = true;
  let studentSaved = false,
    savedStudent = data;
  try {
    if (normalAuthority.enabled()) {
      if (!$('studentId').value) $('studentId').value = id;
      await commands.saveStudent({ studentId: id, before, value: data });
      if (!current()) return;
      closeDialog('studentDialog');
      showMessage.success('生徒情報・通常授業・授業表示情報をまとめて保存しました。');
      return;
    }
    if (wasEditing && ['name', 'grade', 'school'].some((key) => before?.[key] !== data[key])) {
      const linked = await getDocs(query(collection(db, 'timetableEntries'), where('studentId', '==', id)));
      if (
        !(await canDirectlyWriteLessons(
          linked.docs.map((snap) => ({ ...snap.data(), id: snap.id })),
          current,
        ))
      )
        return;
    }
    if (!current()) return;
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'schoolStudents', id),
        snap = await tx.get(ref);
      const current = snap.exists() ? snap.data() : null;
      if (recordFingerprint(current) !== expectedStudent)
        throw Error('他の端末で生徒情報が変更されました。画面を閉じて読み直してください。');
      savedStudent = { ...current, ...data };
      tx.set(ref, savedStudent);
      auditChange(
        tx,
        ref.path,
        current,
        savedStudent,
        current ? '変更' : '追加',
        `${data.name}さんの生徒情報・通常授業`,
      );
    });
    // The primary save succeeded even if later label/notification propagation fails.
    studentSaved = true;
    if (!sameSession()) return;
    if (current()) {
      studentEditBaseline = recordFingerprint(savedStudent);
      $('studentId').value = id;
    }
    if (wasEditing) await updateStudentEntryLabels(id, data, sameSession);
    if (!sameSession()) return;
    if (JSON.stringify(before?.regularSlots || {}) !== JSON.stringify(data.regularSlots)) {
      const affected = [...everySlot(before || {}), ...everySlot(data)].map((s) => s.teacherUid);
      const oldSlots = everySlot(before || {}),
        newSlots = everySlot(data);
      const oldSummary =
        oldSlots.map((s) => `${WEEKDAYS[s.weekday]}曜 ${s.start}〜${s.end} ${s.subject || ''}`).join(' / ') ||
        '登録なし';
      const nextSummary =
        newSlots.map((s) => `${WEEKDAYS[s.weekday]}曜 ${s.start}〜${s.end} ${s.subject || ''}`).join(' / ') ||
        '登録なし';
      await sendStudentNotifications(
        affected,
        id,
        data.name,
        `通常授業が変更されました（変更前：${oldSummary} → 変更後：${nextSummary}）。`,
      );
    }
    if (!current()) return;
    closeDialog('studentDialog');
    showMessage.success('生徒情報を保存しました。通常授業は指定曜日の時間割に自動表示されます。');
  } catch (e) {
    if (!current()) return;
    trapError(
      e,
      studentSaved
        ? '生徒情報は保存済みですが、授業表示・通知の更新に失敗しました'
        : '生徒情報の保存に失敗しました',
    );
  } finally {
    button.disabled = false;
  }
});

function withdrawalBlockerText(blockers) {
  const messages = {
    'completed-on-or-after-withdrawal':
      '退塾日以降に受講済みの授業があります。履歴保護のため処理を停止しました。',
    'withdrawal-auto-bound-exceeded': '一括処理の上限を超えています。運営にお問い合わせください。',
    'already-withdrawn': '既に退塾処理されています。',
    'future-or-invalid-lessons':
      '今後の授業または日付に不備のある授業が残っています。時間割を確認してください。',
    'future-booking-holds': '講習予約が残っています。講習予約管理から希望枠・確定授業を整理してください。',
    'withdrawal-bound-exceeded': 'QRコードの管理件数が上限を超えています。',
    'lifecycle-epoch-exhausted': '生徒情報の管理上限に達しています。',
    'withdrawal-audit-bound-exceeded': '操作履歴の保存上限を超えています。',
    'withdrawal-notification-bound-or-identity': '通知先の講師情報を確認してください。',
  };
  return [
    '現在は退塾処理を行えません。',
    '先に以下の項目を整理してください。',
    ...blockers.map((x) => '・' + (messages[x] || '管理者に確認が必要な項目があります。')),
  ].join(String.fromCharCode(10, 10));
}

function withdrawalPlanText(plan) {
  const reset = canConfirmPlacementReset(plan);
  if (!plan.canApply && !reset) return withdrawalBlockerText(plan.blockers || []);

  const c = plan.cleanup;
  if (!c) return '過去の授業を保持し、新規予約と毎週の新規授業を停止してQRを失効します。';

  return [
    '退塾に伴い、以下の処理を一括で行います。',
    '退塾日：' + plan.withdrawnOn,
    '・今後の通常授業：自動停止',
    '・取消対象の登録済み授業：' + c.lessons + 'コマ',
    '・解除対象の講習予約：' + c.reservations + '枠',
    '・失効するQRコード：' + c.qr + '件',
    '・担当講師への通知',
    '過去の授業履歴と生徒情報は保持します。',
    '在籍生徒一覧から非表示になります。',
    ...(reset ? [
      '現在の共通リビジョン ' + plan.revision,
      '以下の未公開配置を破棄します。対象外の生徒を含む比較案・配置行と下書きの固定設定が失われます。退塾後、配置を作り直してください。',
      ...plan.placementReset.records.map((v) =>
        v.courseId + '（入力リビジョン ' + v.sourceRevision + '） ' +
        (v.kind === 'draft'
          ? '下書きリビジョン ' + v.draftRevision + '、' + v.rows + '行、固定 ' + v.locked + '件、定員警告 ' + v.warnings + '件'
          : '比較案 ' + v.plans + '件、計 ' + v.rows + '行'),
      ),
    ] : []),
  ].join(String.fromCharCode(10, 10));
}
let pendingWithdrawal = null;
$('withdrawStudent').addEventListener('click', async () => {
  if (!isAdmin()) return;
  const studentId = $('studentId').value;
  pendingWithdrawal = null;
  $('confirmWithdrawal').disabled = true;
  $('revokeStudentQr').disabled = true;
  showDialog('withdrawalDialog');
  const current = dialogOperationGuard('studentDialog', 'withdrawalDialog');
  $('withdrawalSummary').style.whiteSpace = 'pre-line';
  $('withdrawalSummary').textContent = '退塾の影響を確認しています…';
  try {
    const plan = await commands.planWithdrawal(studentId);
    if (!current()) return;
    const confirmPlacementReset = canConfirmPlacementReset(plan);
    pendingWithdrawal = { studentId, plan, confirmPlacementReset, actorUid: state.user.uid, epoch: authGeneration };
    $('withdrawalSummary').textContent = withdrawalPlanText(plan);
    $('confirmWithdrawal').textContent = confirmPlacementReset ? '未公開配置の破棄を確認して退塾する' : '退塾として保存する';
    $('confirmWithdrawal').disabled = plan.canApply !== true && !confirmPlacementReset;
  } catch (e) {
    if (current()) $('withdrawalSummary').textContent = e.userMessage || e.message;
  } finally {
    if (current()) $('revokeStudentQr').disabled = false;
  }
});
$('confirmWithdrawal').addEventListener('click', async () => {
  const request = pendingWithdrawal;
  if (
    !isAdmin() ||
    !request ||
    request.epoch !== authGeneration ||
    request.actorUid !== state.user?.uid ||
    !$('withdrawalDialog').open
  )
    return;
  const current = dialogOperationGuard('studentDialog', 'withdrawalDialog');
  $('confirmWithdrawal').disabled = true;
  $('revokeStudentQr').disabled = true;
  try {
    await commands.withdrawStudent(request);
    if (!current()) return;
    pendingWithdrawal = null;
    closeDialog('withdrawalDialog');
    closeDialog('studentDialog');
    showMessage.success('退塾として保存しました。過去の授業は保持し、QRを失効しました。');
  } catch (e) {
    if (current()) trapError(e, '退塾の保存を確認できません。再送せず送信結果を確認してください');
  }
});
$('revokeStudentQr').addEventListener('click', async () => {
  if (!isAdmin() || !$('withdrawalDialog').open) return;
  const current = dialogOperationGuard('studentDialog', 'withdrawalDialog');
  const studentId = $('studentId').value;
  if (!window.confirm('この生徒の予約用QRコードと再提出許可をすべて失効します。続けますか？')) return;
  $('revokeStudentQr').disabled = true;
  $('confirmWithdrawal').disabled = true;
  pendingWithdrawal = null;
  try {
    await commands.revokeStudentQr(studentId);
    if (!current()) return;
    closeDialog('withdrawalDialog');
    showMessage.success('予約用QRコードと再提出許可を失効しました。');
  } catch (e) {
    if (current()) trapError(e, 'QR失効の結果を確認できません。再送せず送信結果を確認してください');
  }
});
// Irreversible deletion is available only through the reviewed management procedure.
let pendingStudentDeletion = null;
$('deleteStudent').addEventListener('click', () =>
  showMessage('完全削除は管理手順に限定しています。退塾・非表示を使用してください。'),
);
$('confirmStudentDeletion').addEventListener('click', () =>
  showMessage('完全削除は管理手順に限定しています。'),
);
$('cancelStudentDeletion').addEventListener('click', () => closeDialog('deleteStudentDialog'));

function selectOptions(select, array, labelFn) {
  select.replaceChildren();
  for (const o of array) {
    const option = make('option', '', labelFn(o));
    option.value = o.id;
    select.append(option);
  }
}
let lessonEditBaseline = 'null',
  memoEditBaseline = 'null',
  lessonEditRecord = null,
  memoEditRecord = null;
function openLessonForm(id = '') {
  if (!isAdmin()) return;
  if (
    state.coursesStatus !== 'ready' ||
    state.entriesStatus !== 'ready' ||
    state.examStatus !== 'ready' ||
    state.teacherAbsencesStatus !== 'ready' ||
    (!courseFor(lessonById(id)?.date || state.date) && !teacherWorkDataReady())
  ) {
    showMessage('授業と講習期間の読み込みが終わってから登録してください。');
    return;
  }
  if (closureFor(state.date) && !id) {
    showMessage('この日は休校です。休校日を解除してから授業を登録してください。');
    return;
  }
  if (!state.students.length || !state.people.length) {
    showMessage('先に生徒と担当教師のアカウントを登録してください。');
    return;
  }
  const lesson = lessonById(id);
  if (isBookingOwnedLesson(lesson)) {
    showMessage(BOOKING_WRITE_MESSAGE);
    return;
  }
  lessonEditRecord = lesson ? { ...lesson } : null;
  lessonEditBaseline = recordFingerprint(lesson?.virtual ? null : cleanRecord(lesson));
  $('lessonForm').reset();
  $('lessonId').value = id;
  $('lessonFormTitle').textContent = lesson ? '授業を編集' : '授業を登録';
  const isRegular = Boolean(lesson?.regularId);
  $('deleteLesson').hidden = !lesson || !isAdmin() || Boolean(lesson?.virtual);
  $('deleteLesson').textContent = isRegular ? 'この日の変更を取り消す' : 'この授業を削除';
  $('regularEditHint').hidden = !isRegular;
  if (isRegular && normalAuthority.enabled())
    $('regularEditHint').textContent =
      '毎週の通常授業設定は変更しません。別日に移動する場合は、元の日を中止し移動先を同時保存します。';
  $('lessonStudent').disabled = isRegular;
  $('lessonDate').disabled = isRegular && !normalAuthority.enabled();
  selectOptions(
    $('lessonStudent'),
    state.students.filter(
      (s) => canReceiveLesson(s, lesson?.date || state.date) || s.id === lesson?.studentId,
    ),
    (s) => `${displayStudentGrade(s)} ${s.name}`,
  );
  selectOptions(
    $('lessonTeacher'),
    state.people.filter((p) => isAssignableTeacher(p.role)),
    (p) => `${p.name || p.id}${p.role === 'owner' ? '（運営）' : p.role === 'admin' ? '（管理者）' : ''}`,
  );
  if (lesson) {
    $('lessonStudent').value = lesson.studentId;
    $('lessonTeacher').value = lesson.teacherUid;
  }
  $('lessonDate').value = lesson?.date || state.date;
  $('lessonStart').value = lesson?.start || '17:30';
  $('lessonEnd').value = lesson?.end || '18:25';
  syncLessonCoursePeriod(lesson);
  $('lessonSubject').value = lesson?.subject || '';
  $('lessonStatus').value = lesson?.status || 'scheduled';
  showDialog('lessonFormDialog');
}
function syncLessonCoursePeriod(lesson = null) {
  const date = $('lessonDate').value,
    course = courseFor(date);
  $('lessonCourseHint').hidden = !course;
  $('lessonNormalTime').hidden = Boolean(course);
  $('lessonCoursePeriodWrap').hidden = !course;
  $('lessonStart').required = !course;
  $('lessonEnd').required = !course;
  $('lessonCoursePeriod').replaceChildren();
  if (course) {
    $('lessonCourseHint').textContent =
      `${courseDisplayName(course)}期間：この日は講習専用の授業を登録します。通常授業は保存済みのまま非表示です。`;
    course.periods.forEach((p, i) => {
      const option = make('option', '', `${i + 1}限　${p.start}〜${p.end}`);
      option.value = String(i);
      $('lessonCoursePeriod').append(option);
    });
    const current = course.periods.findIndex(
      (p) =>
        p.start === (lesson?.start || $('lessonStart').value) &&
        p.end === (lesson?.end || $('lessonEnd').value),
    );
    $('lessonCoursePeriod').value = String(Math.max(0, current));
    $('lessonCoursePeriod').required = true;
  } else $('lessonCoursePeriod').required = false;
}
$('lessonDate').addEventListener('change', () => syncLessonCoursePeriod());
$('addLesson').addEventListener('click', () => openLessonForm());

function lessonNoticeText(before, after, mode = 'save') {
  const lesson = after || before;
  if (!lesson) return '授業予定が変更されました。';
  const when = `${prettyDate(lesson.date)} ${lesson.start}〜${lesson.end}`;
  const who = `${lesson.studentName || '生徒'}の`;
  if (mode === 'delete') return `${when} ${who}授業が削除されました。`;
  if (!before) return `${when} ${who}授業が登録されました（${lesson.subject || '教科未設定'}）。`;
  if (before.status !== after.status) {
    if (after.status === 'cancelled') return `${when} ${who}授業が欠席になりました。`;
    if (before.status === 'cancelled') return `${when} ${who}授業の欠席が取り消されました。`;
    if (after.status === 'done') return `${when} ${who}授業が実施済みに変更されました。`;
  }
  if (before.date !== after.date || before.start !== after.start || before.end !== after.end) {
    return `${when} ${who}授業日時が変更されました（変更前：${prettyDate(before.date)} ${before.start}〜${before.end}）。`;
  }
  if (before.teacherUid !== after.teacherUid)
    return `${when} ${who}担当講師が${before.teacherName || '未設定'}から${after.teacherName || '未設定'}に変更されました。`;
  if (before.subject !== after.subject)
    return `${when} ${who}授業科目が${before.subject || '未設定'}から${after.subject || '未設定'}に変更されました。`;
  if (mode === 'memo' || before.memo !== after.memo) return `${when} ${who}授業の伝達事項が変更されました。`;
  return `${when} ${who}授業内容が変更されました。`;
}
function lessonNoticePayload(before, after, mode = 'save') {
  const lesson = after || before;
  return {
    kind: 'lesson',
    lessonId: lesson.id,
    date: lesson.date,
    message: lessonNoticeText(before, after, mode).slice(0, 390),
    read: false,
    createdAt: serverTimestamp(),
  };
}
async function sendLessonNotifications(uids, before, after, mode = 'save', batch = null) {
  const unique = [...new Set(uids.filter(Boolean))];
  if (!unique.length) return;
  const writer = batch || writeBatch(db),
    payload = lessonNoticePayload(before, after, mode);
  for (const uid of unique) writer.set(doc(collection(db, 'notifications', uid, 'items')), payload);
  if (!batch) await writer.commit();
}
function openNotificationTarget(n) {
  if (n.kind === 'availability' && isAdmin()) {
    if (!syncAvailabilityDraft(n.courseId, n.senderUid)) return;
    closeDialog('notificationDialog');
    nav('availability');
    return;
  }
  if (n.kind === 'student' && n.studentId) {
    const student = state.students.find((s) => s.id === n.studentId);
    closeDialog('notificationDialog');
    nav(isAdmin() ? 'count' : 'students');
    const search = $(isAdmin() ? 'studentSearch' : 'teacherStudentSearch');
    search.value = student?.name || '';
    if (isAdmin()) renderCount();
    else renderTeacherStudents();
    search.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (!student) showMessage('対象の生徒情報はすでに削除されています。');
    return;
  }
  const date = n.date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return;
  closeDialog('notificationDialog');
  state.date = date;
  if (n.kind === 'lesson' && n.lessonId) {
    // A reassigned lesson may no longer belong to the current teacher.
    if (!isAdmin()) $('teacherFilter').value = 'all';
  }
  nav(isAdmin() ? 'adminLessons' : 'teacherLessons');
  selectScheduleView('day');
  if (n.kind === 'lesson' && n.lessonId) {
    if (lessonById(n.lessonId)) openLessonDetail(n.lessonId);
    else showMessage(`${prettyDate(date)}の時間割を開きました。対象の授業は削除または移動されています。`);
  }
}

async function sendStudentNotifications(uids, studentId, name, change) {
  const unique = [...new Set(uids.filter(Boolean))];
  if (!unique.length) return;
  const writer = writeBatch(db);
  const message = `${name || '担当生徒'}さんの${change}`.slice(0, 390);
  for (const uid of unique)
    writer.set(doc(collection(db, 'notifications', uid, 'items')), {
      kind: 'student',
      studentId,
      message,
      date: todayKey(),
      read: false,
      createdAt: serverTimestamp(),
    });
  await writer.commit();
}
async function sendNotifications(uids, message, date, batch = null) {
  const unique = [...new Set(uids.filter(Boolean))];
  if (!unique.length) return;
  const targetBatch = batch || writeBatch(db);
  for (const uid of unique) {
    const ref = doc(collection(db, 'notifications', uid, 'items'));
    targetBatch.set(ref, { message, date, read: false, createdAt: serverTimestamp() });
  }
  if (!batch) await targetBatch.commit();
}
let lessonSaveBusy = false;
$('lessonForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!isAdmin() || lessonSaveBusy) return;
  const current = dialogOperationGuard('lessonFormDialog');
  lessonSaveBusy = true;
  try {
    if (
      state.coursesStatus !== 'ready' ||
      state.entriesStatus !== 'ready' ||
      state.examStatus !== 'ready' ||
      state.teacherAbsencesStatus !== 'ready' ||
      (!courseFor($('lessonDate').value) && !teacherWorkDataReady())
    ) {
      showMessage('時間割と講習データの読込完了後に保存してください。');
      return;
    }
    const id = $('lessonId').value || doc(collection(db, 'timetableEntries')).id;
    const old = normalAuthority.enabled() ? lessonEditRecord : lessonById(id),
      expectedLesson = lessonEditBaseline;
    const student = state.students.find((s) => s.id === $('lessonStudent').value);
    if (!canReceiveLesson(student, $('lessonDate').value)) {
      showMessage('退塾済みの生徒に新しい授業は登録できません。');
      return;
    }
    const teacher = state.people.find((p) => p.id === $('lessonTeacher').value);
    const date = $('lessonDate').value,
      course = courseFor(date);
    if (hasCourseConflict(date)) {
      showMessage('講習期間が重複しているため授業を保存できません。期間設定を修正してください。');
      return;
    }
    if (old && Boolean(old.courseId) !== Boolean(course)) {
      showMessage('通常授業と講習授業の間では移動できません。それぞれの時間割から登録してください。');
      return;
    }
    if (old?.courseId && old.courseId !== course?.id) {
      showMessage('別の講習期間への直接移動はできません。');
      return;
    }
    const period = course?.periods[Number($('lessonCoursePeriod').value)];
    const start = course ? period?.start : $('lessonStart').value;
    const end = course ? period?.end : $('lessonEnd').value;
    if (!student || !teacher || !date || !start || !end || start >= end) {
      showMessage('入力内容と授業時間を確認してください。');
      return;
    }
    if (closureFor(date)) {
      showMessage('指定日は休校です。休校日を解除してから授業を保存してください。');
      return;
    }
    const data = {
      studentId: student.id,
      studentName: student.name,
      grade: displayStudentGrade(student, date),
      school: student.school,
      teacherUid: teacher.id,
      teacherName: teacher.name,
      date,
      start,
      end,
      subject: $('lessonSubject').value.trim(),
      status: $('lessonStatus').value,
      memo: old?.memo || '',
      memoUpdatedAt: old?.memoUpdatedAt || null,
      nextDates: old?.nextDates || [],
    };
    if (old?.regularId) data.regularId = old.regularId;
    if (course) data.courseId = course.id;
    if (!isAssignableTeacher(teacher.role)) {
      showMessage('運営アカウントは担当講師に設定できません。');
      return;
    }
    if (!course && data.status !== 'cancelled' && isTeacherAbsentForLesson(data)) {
      showMessage(
        '指定された講師は勤務曜日外、臨時休み、またはコマ別欠席です。講師管理で臨時出勤を設定するか、別の担当講師を選んでください。',
      );
      return;
    }
    if (!course && data.status !== 'cancelled') {
      const peers = lessonsOnDate(date).filter(
        (e) => e.id !== id && e.status !== 'cancelled' && e.start < end && e.end > start,
      );
      if (peers.some((e) => e.studentId === student.id)) {
        showMessage('同じ生徒の授業時間が重複しています。');
        return;
      }
      const boundaries = [
        start,
        ...peers
          .filter((e) => e.teacherUid === teacher.id)
          .map((e) => e.start)
          .filter((t) => t >= start && t < end),
      ];
      if (
        boundaries.some(
          (t) => peers.filter((e) => e.teacherUid === teacher.id && e.start <= t && t < e.end).length >= 2,
        )
      ) {
        showMessage('担当講師の上限（同時刻2人）を超えています。');
        return;
      }
    }
    // Single-lesson editing must honor the same server-stored teacher limit as
    // the course editor (0–4 per slot, default 2). Never silently assume 2.
    if (
      !(seasonalAuthority.enabled() && course) &&
      !(await canDirectlyWriteLessons([{ ...data, id }, old].filter(Boolean), current))
    )
      return;
    if (!current()) return;
    if (course && data.status !== 'cancelled') {
      const periodIndex = course.periods.findIndex((p) => p.start === start && p.end === end);
      if (periodIndex < 0 || !availabilityAllows(course.id, teacher.id, date, periodIndex)) {
        showMessage(
          'この講師は指定された日時の勤務希望を提出していません。講師勤務希望画面で先に登録してください。',
        );
        return;
      }
      let teacherLimit = 2;
      try {
        const response = (await bookingEditorCall({ action: 'teachers', courseId: course.id })).data;
        if (!current()) return;
        const settings = (response.teachers || []).find((x) => x.id === teacher.id);
        if (!settings) {
          showMessage('担当講師の予約上限を確認できません。');
          return;
        }
        const slotKey = `${course.id}__${date}__${periodIndex}`;
        const n = settings.perSlot?.[slotKey] ?? settings.defaultCapacity ?? 2;
        teacherLimit = Number.isInteger(n)
          ? Math.max(0, Math.min(courseEditorCapacity.maxTeacherCapacity, n))
          : 2;
      } catch (error) {
        if (current())
          showMessage('担当講師の予約上限を取得できません：' + String(error?.message || 'エラー'));
        return;
      }
      const peers = lessonsOnDate(date).filter(
        (e) => e.id !== id && e.status !== 'cancelled' && e.start === start && e.end === end,
      );
      if (peers.some((e) => e.studentId === student.id)) {
        showMessage('同じ生徒が同じ講習コマで重複しています。');
        return;
      }
      if (peers.filter((e) => e.teacherUid === teacher.id).length >= teacherLimit) {
        showMessage(`このコマの担当講師の設定上限（${teacherLimit}人）を超えています。`);
        return;
      }
    }
    const btn = event.submitter;
    btn.disabled = true;
    try {
      if (seasonalAuthority.enabled() && course) {
        if (!$('lessonId').value) $('lessonId').value = id;
        if (
          (
            await commands.publishCourse({
              courseId: course.id,
              beforeCourse: course,
              changes: [{ id, before: old || null, value: data }],
            })
          ).cancelled
        )
          return;
      } else if (normalAuthority.enabled() && !course) {
        if (recordFingerprint(old?.virtual ? null : cleanRecord(old)) !== expectedLesson)
          throw Error('授業が変更されました。画面を閉じて読み直してください。');
        if (!$('lessonId').value) $('lessonId').value = id; // stable id if response is lost
        if (old && old.date !== date) await commands.moveLesson({ id, before: old, value: data });
        else await commands.saveDay({ date, changes: [{ id, before: old, value: data }] });
      } else
        await runTransaction(db, async (tx) => {
          const ref = doc(db, 'timetableEntries', id),
            snap = await tx.get(ref),
            current = snap.exists() ? snap.data() : null;
          if (recordFingerprint(current) !== expectedLesson)
            throw Error('他の端末で授業が変更されました。閉じて最新の内容を読み直してください。');
          const next = { ...current, ...data };
          tx.set(ref, next);
          auditChange(
            tx,
            ref.path,
            current,
            next,
            old ? '変更' : '追加',
            `${prettyDate(date)} ${start}〜${end} ${student.name}さんの授業`,
          );
          if (course)
            tx.set(
              doc(db, 'specialCourses', course.id, 'scheduleMeta', 'state'),
              { version: increment(1), updatedBy: state.user.uid, updatedAt: serverTimestamp() },
              { merge: true },
            );
          const affected = [teacher.id];
          if (old?.teacherUid && old.teacherUid !== teacher.id) affected.push(old.teacherUid);
          await sendLessonNotifications(affected, old, { ...next, id }, 'save', tx);
        });
      if (!current()) return;
      closeDialog('lessonFormDialog');
      showMessage.success('授業を保存し、関係する担当教師に通知しました。');
    } catch (e) {
      if (current()) trapError(e, '授業の保存に失敗しました');
    } finally {
      btn.disabled = false;
    }
  } finally {
    lessonSaveBusy = false;
  }
});
$('deleteLesson').addEventListener('click', async () => {
  if (!isAdmin()) return;
  const old = normalAuthority.enabled()
    ? lessonEditRecord
    : state.entries.find((e) => e.id === $('lessonId').value);
  if (!old) return;
  const current = dialogOperationGuard('lessonFormDialog');
  if (!(seasonalAuthority.enabled() && old.courseId) && !(await canDirectlyWriteLessons([old], current)))
    return;
  if (
    !confirm(
      old.regularId
        ? 'この日の変更を取り消し、毎週の通常授業設定に戻しますか？勤務条件・人数上限を満たす場合のみ戻せます。'
        : 'この授業を削除しますか？',
    )
  )
    return;
  try {
    if (seasonalAuthority.enabled() && old.courseId) {
      if (
        (
          await commands.publishCourse({
            courseId: old.courseId,
            beforeCourse: state.courses.find((c) => c.id === old.courseId),
            changes: [{ id: old.id, before: old, remove: true }],
          })
        ).cancelled
      )
        return;
      if (!current()) return;
      closeDialog('lessonFormDialog');
      showMessage.success('講習授業をAPIで削除しました。');
      return;
    }
    if (normalAuthority.enabled() && !old.courseId) {
      await commands.saveDay({ date: old.date, changes: [{ id: old.id, before: old, remove: true }] });
      if (!current()) return;
      closeDialog('lessonFormDialog');
      showMessage.success('授業を削除しました。');
      return;
    }
    const batch = writeBatch(db);
    batch.delete(doc(db, 'timetableEntries', old.id));
    auditChange(
      batch,
      `timetableEntries/${old.id}`,
      old,
      null,
      '削除',
      `${prettyDate(old.date)} ${old.start}〜${old.end} ${old.studentName || '生徒'}さんの授業`,
    );
    if (old.courseId)
      batch.set(
        doc(db, 'specialCourses', old.courseId, 'scheduleMeta', 'state'),
        { version: increment(1), updatedBy: state.user.uid, updatedAt: serverTimestamp() },
        { merge: true },
      );
    await sendLessonNotifications([old.teacherUid], old, null, 'delete', batch);
    await batch.commit();
    if (!current()) return;
    closeDialog('lessonFormDialog');
    showMessage.success('授業を削除しました。');
  } catch (e) {
    if (current()) trapError(e, '授業の削除に失敗しました');
  }
});
function renderUpcomingForLesson(lesson) {
  const dates = $('futureDates');
  dates.replaceChildren();
  const upcoming = upcomingVisits(state, lesson, todayKey());
  if (upcoming.length) {
    upcoming.forEach((visit, i) => {
      const node = make('div', visit.closed ? 'future-date is-closed' : 'future-date');
      if (visit.closed) {
        node.append(
          make(
            'strong',
            '',
            `${i + 1}回目：${prettyDate(visit.date)}　${visit.timeText}　休校${visit.courseName ? '（' + visit.courseName + '期間）' : ''}`,
          ),
        );
        if (visit.note) node.append(make('span', 'future-closed-note', `備考：${visit.note}`));
      } else {
        const suffix = visit.periods > 1 ? `（${visit.periods}コマ連続）` : '';
        node.textContent = `${i + 1}回目：${prettyDate(visit.date)}　${visit.start}〜${visit.end}${suffix}${visit.courseName ? '　' + visit.courseName + '期間' : ''}`;
      }
      dates.append(node);
    });
  } else dates.append(make('div', 'future-date', '今後の来塾予定はまだ登録されていません。'));
}
function openLessonDetailContents(id) {
  const lesson = lessonById(id);
  if (!lesson) return;
  state.activeLesson = id;
  memoEditRecord = { ...lesson };
  memoEditBaseline = recordFingerprint(lesson.virtual ? null : cleanRecord(lesson));
  $('detailTitle').textContent = lesson.studentName || '授業詳細';
  const detailCourse = courseFor(lesson.date);
  $('detailDate').textContent =
    `${prettyDate(lesson.date)} ${lesson.start}〜${lesson.end}${detailCourse ? '（' + detailCourse.name + '期間）' : ''}`;
  $('detailAbsenceStatus').hidden = lesson.status !== 'cancelled';
  $('detailSubject').textContent = lesson.subject;
  $('detailTeacher').textContent = lesson.teacherName;
  $('detailGrade').textContent = [displayLessonGrade(lesson), lesson.school].filter(Boolean).join(' / ');
  renderUpcomingForLesson(lesson);
  // Employees see plain text only; no editable field or save button.
  const admin = isAdmin() && (!isBookingOwnedLesson(lesson) || seasonalAuthority.enabled());
  let bookingHint = $('detailBookingHint');
  if (!bookingHint) {
    bookingHint = make('p', 'muted');
    bookingHint.id = 'detailBookingHint';
    $('memoReadOnly').after(bookingHint);
  }
  bookingHint.hidden = !isAdmin() || !isBookingOwnedLesson(lesson);
  bookingHint.textContent = BOOKING_WRITE_MESSAGE;
  $('memoForm').hidden = !admin;
  $('memoReadOnly').hidden = admin;
  $('memoReadOnly').textContent = lesson.memo?.trim() || '伝達事項はありません。';
  $('memoContent').value = admin ? lesson.memo || '' : '';
  $('editLesson').hidden = !isAdmin() || isBookingOwnedLesson(lesson);
  return true;
}
function openLessonDetail(id) {
  if (!openLessonDetailContents(id)) return;
  showDialog('detailDialog');
}
$('editLesson').addEventListener('click', () => {
  if (!isAdmin()) return;
  const id = state.activeLesson;
  closeDialog('detailDialog');
  openLessonForm(id);
});
$('memoForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!isAdmin()) return; // UI protection; Firestore Rules enforce this on the server.
  const lesson = normalAuthority.enabled() ? memoEditRecord : lessonById(state.activeLesson);
  if (!lesson) return;
  const content = $('memoContent').value.trim();
  const expected = memoEditBaseline;
  const button = event.submitter;
  const current = dialogOperationGuard('detailDialog');
  button.disabled = true;
  try {
    if (
      !(seasonalAuthority.enabled() && lesson.courseId) &&
      !(await canDirectlyWriteLessons([lesson], current))
    )
      return;
    if (!current()) return;
    if (seasonalAuthority.enabled() && lesson.courseId) {
      await commands.saveMemo({ before: lesson, memo: content });
    } else if (normalAuthority.enabled() && !lesson.courseId) {
      if (recordFingerprint(lesson.virtual ? null : cleanRecord(lesson)) !== expected)
        throw Error('授業・伝達事項が変更されました。画面を閉じて読み直してください。');
      await commands.saveDay({
        date: lesson.date,
        changes: [{ id: lesson.id, before: lesson, value: { ...cleanRecord(lesson), memo: content } }],
      });
    } else
      await runTransaction(db, async (tx) => {
        const ref = doc(db, 'timetableEntries', lesson.id),
          snap = await tx.get(ref),
          current = snap.exists() ? snap.data() : null;
        if (recordFingerprint(current) !== expected)
          throw Error('他の端末で授業・伝達事項が変更されました。閉じて読み直してください。');
        const next = { ...cleanRecord(lesson), ...current, memo: content, memoUpdatedAt: serverTimestamp() };
        tx.set(ref, next);
        auditChange(
          tx,
          ref.path,
          current,
          next,
          '変更',
          `${prettyDate(lesson.date)} ${lesson.studentName || '生徒'}さんの伝達事項`,
        );
        await sendLessonNotifications([lesson.teacherUid], lesson, { ...lesson, memo: content }, 'memo', tx);
      });
    if (!current()) return;
    closeDialog('detailDialog');
    showMessage.success('伝達事項を保存しました。時間割にも反映されます。');
  } catch (e) {
    if (current()) trapError(e, '伝達事項の保存に失敗しました');
  } finally {
    button.disabled = false;
  }
});
// Course-period availability is kept separately from lesson assignments.
// Only the employee's own document may be edited by the employee; all timetable
// mutations remain administrator-only and are also validated in Security Rules.
const availabilitySlotKey = (date, periodIndex) => `${date}_${periodIndex}`;
const availabilityDocKey = (courseId, uid) => `${courseId}/${uid}`;
const availabilityRecord = (courseId, uid) =>
  state.availability.get(availabilityDocKey(courseId, uid)) || null;
function availabilityAllows(courseId, uid, date, periodIndex) {
  if (periodIndex < 0 || !courseId || !uid || !date) return false;
  const course = state.courses.find((c) => c.id === courseId);
  if (!course || date < course.startDate || date > course.endDate || closureFor(date)) return false;
  return (
    Array.isArray(availabilityRecord(courseId, uid)?.slots) &&
    availabilityRecord(courseId, uid).slots.includes(availabilitySlotKey(date, periodIndex))
  );
}
function courseEditorHasDayAvailability(courseId, uid, date) {
  const course = state.courses.find((c) => c.id === courseId);
  return Boolean(course?.periods.some((_, i) => availabilityAllows(courseId, uid, date, i)));
}
function courseEditorSortedTeachers(date) {
  return state.people
    .filter((p) => isAssignableTeacher(p.role))
    .sort((a, b) => {
      const group = (p) =>
        isManagementRole(p.role)
          ? 2
          : courseEditorHasDayAvailability(courseEditor.courseId, p.id, date)
            ? 0
            : 1;
      return group(a) - group(b) || collator.compare(a.name || '', b.name || '');
    });
}
function availabilityDeadlineDate(course) {
  return course?.availabilityDeadline?.toDate?.() || null;
}
function formatDeadline(course) {
  const date = availabilityDeadlineDate(course);
  return date
    ? date.toLocaleString('ja-JP', {
        timeZone: 'Asia/Tokyo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '未設定（講師の提出不可）';
}
// Home status for teachers, and the count of submitted teachers for management.
// A submission is a SAVED Firestore document, never just a locally selected slot.
function countdownUntil(deadline, now = Date.now()) {
  if (!(deadline instanceof Date) || Number.isNaN(deadline.getTime())) return '締切未設定';
  const ms = deadline.getTime() - now;
  if (ms <= 0) return '締切終了';
  const minutes = Math.ceil(ms / 60000);
  const days = Math.floor(minutes / 1440),
    hours = Math.floor((minutes % 1440) / 60),
    mins = minutes % 60;
  if (days > 0) return `残り ${days}日 ${hours}時間`;
  if (hours > 0) return `残り ${hours}時間 ${mins}分`;
  return `残り ${mins}分`;
}
function openAvailabilityForCourse(courseId) {
  const course = state.courses.find((c) => c.id === courseId);
  if (!course || course.archived === true) {
    showMessage('非表示の講習は勤務希望画面に表示されません。');
    return;
  }
  const uid = isAdmin()
    ? availabilityEditor.uid || state.people.find((p) => p.role === 'employee')?.id || state.user.uid
    : state.user.uid;
  if (!syncAvailabilityDraft(course.id, uid)) return;
  nav('availability');
}
// Update the countdown without requiring a page reload or a Firestore write.
setInterval(() => {
  if (!state.user) return;
  refreshAcademicYear();
  if (state.page === 'dashboard' && $('dashboardDate').dataset.date !== todayKey()) renderDashboard();

  renderNoticeButton();
  if ($('notificationDialog').open) renderNotifications();
  if (state.page === 'availability') renderAvailabilityPage();
}, 60000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !state.user) return;
  refreshAcademicYear();
  if (state.page === 'dashboard') renderDashboard();
  renderNoticeButton();
  if ($('notificationDialog').open) renderNotifications();
  if (state.page === 'availability') renderAvailabilityPage();
});
function localDateTimeInput(date) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
    .format(date)
    .replace(' ', 'T');
}

const clearAvailabilitySubscriptions = availabilitySubscriptions.clear;

function subscribeAvailabilityCourses() {
  clearAvailabilitySubscriptions();
  const { subscribe } = availabilitySubscriptions;
  state.availability = new Map();
  state.availabilityStatus = {};
  for (const course of state.courses.filter((c) => c.archived !== true)) {
    const courseId = course.id;
    state.availabilityStatus[courseId] = 'loading';
    if (isAdmin()) {
      const ref = collection(db, 'specialCourses', courseId, 'teacherAvailability');
      subscribe(
        ref,
        (snapshot) => {
          for (const key of [...state.availability.keys()])
            if (key.startsWith(courseId + '/')) state.availability.delete(key);
          for (const d of snapshot.docs)
            state.availability.set(availabilityDocKey(courseId, d.id), { ...d.data(), uid: d.id });
          state.availabilityStatus[courseId] = 'ready';
          renderAll();
        },
        (error) => {
          state.availabilityStatus[courseId] = 'error';
          trapError(error, '講師の勤務希望を取得できません');
          renderAll();
        },
      );
    } else {
      const ref = doc(db, 'specialCourses', courseId, 'teacherAvailability', state.user.uid);
      subscribe(
        ref,
        (snapshot) => {
          const key = availabilityDocKey(courseId, state.user.uid);
          if (snapshot.exists()) state.availability.set(key, { ...snapshot.data(), uid: snapshot.id });
          else state.availability.delete(key);
          state.availabilityStatus[courseId] = 'ready';
          renderAll();
        },
        (error) => {
          state.availabilityStatus[courseId] = 'error';
          trapError(error, '勤務希望を取得できません');
          renderAll();
        },
      );
    }
  }
}
let availabilityEditor;
function resetAvailabilityEditor() {
  availabilityEditor = {
    courseId: '',
    uid: '',
    draft: new Set(),
    sourceKey: '[]',
    busy: false,
    renderedKey: '',
  };
}
resetAvailabilityEditor();
const availabilitySetKey = (slots) => JSON.stringify([...slots].sort());
function syncAvailabilityDraft(courseId, uid, force = false) {
  if (!courseId || !uid) return;
  const key = availabilitySetKey(availabilityRecord(courseId, uid)?.slots || []);
  const dirty = availabilityEditor.sourceKey !== availabilitySetKey(availabilityEditor.draft);
  if (!force && dirty && (courseId !== availabilityEditor.courseId || uid !== availabilityEditor.uid)) {
    if (!confirm('提出前の勤務希望の変更を破棄しますか？')) return false;
  }
  if (force || courseId !== availabilityEditor.courseId || uid !== availabilityEditor.uid) {
    availabilityEditor.courseId = courseId;
    availabilityEditor.uid = uid;
    availabilityEditor.renderedKey = '';
    availabilityEditor.draft = new Set(availabilityRecord(courseId, uid)?.slots || []);
    availabilityEditor.sourceKey = key;
  } else if (!dirty && availabilityEditor.sourceKey !== key) {
    availabilityEditor.draft = new Set(availabilityRecord(courseId, uid)?.slots || []);
    availabilityEditor.sourceKey = key;
  }
  return true;
}
function availabilityCanEdit(course) {
  return Boolean(
    state.user &&
      course &&
      course.archived !== true &&
      state.availabilityStatus[course.id] === 'ready' &&
      (isAdmin() || (availabilityDeadlineDate(course)?.getTime() || 0) >= Date.now()),
  );
}
// Teacher availability editor
function renderAvailabilityPage() {
  if (!state.user || state.page !== 'availability') return;
  const courseSelect = $('availabilityCourse'),
    oldCourse = availabilityEditor.courseId;
  courseSelect.replaceChildren();
  const activeCourses = state.courses.filter((c) => c.archived !== true);
  for (const c of activeCourses) {
    const opt = make(
      'option',
      '',
      `${courseDisplayName(c)}　${prettyDate(c.startDate)}〜${prettyDate(c.endDate)}`,
    );
    opt.value = c.id;
    courseSelect.append(opt);
  }
  if (!activeCourses.length) {
    $('availabilityGrid').replaceChildren(
      make('p', 'empty', '表示中の講習はありません。管理者は講習期間管理の非表示一覧から復元できます。'),
    );
    for (const id of [
      'availabilityPeriodOverview',
      'availabilityWeekLabel',
      'availabilityDeadlineInfo',
      'availabilityEditingState',
    ])
      $(id).replaceChildren();
    $('availabilityPerson').replaceChildren();
    $('availabilitySubmit').disabled = true;
    $('availabilityReset').disabled = true;
    return;
  }
  const course =
    activeCourses.find((c) => c.id === oldCourse) ||
    activeCourses.find((c) => c.endDate >= todayKey()) ||
    activeCourses.at(-1);
  const people = state.people
    .filter((p) => isAssignableTeacher(p.role))
    .sort((a, b) =>
      a.role === b.role ? collator.compare(a.name || '', b.name || '') : a.role === 'employee' ? -1 : 1,
    );
  const personSelect = $('availabilityPerson');
  personSelect.replaceChildren();
  for (const p of people) {
    const opt = make(
      'option',
      '',
      `${p.name || p.id}${p.role === 'owner' ? '（運営）' : p.role === 'admin' ? '（管理者）' : ''}`,
    );
    opt.value = p.id;
    personSelect.append(opt);
  }
  $('availabilityPersonWrap').hidden = !isAdmin();
  const uid =
    isAdmin() && people.some((p) => p.id === availabilityEditor.uid)
      ? availabilityEditor.uid
      : isAdmin()
        ? people[0]?.id
        : state.user.uid;
  if (!uid) {
    $('availabilityGrid').replaceChildren(make('p', 'empty', '講師アカウントがありません。'));
    return;
  }
  if (state.availabilityStatus[course.id] === 'ready') syncAvailabilityDraft(course.id, uid);
  else if (course.id !== availabilityEditor.courseId || uid !== availabilityEditor.uid) {
    availabilityEditor.courseId = course.id;
    availabilityEditor.uid = uid;
    availabilityEditor.renderedKey = '';
    availabilityEditor.draft = new Set();
    availabilityEditor.sourceKey = '';
  }
  courseSelect.value = course.id;
  personSelect.value = uid;
  // Build every course day, including dates across months and year boundaries.
  const dates = [];
  for (let day = course.startDate; day <= course.endDate; day = datePlus(day, 1)) dates.push(day);
  $('availabilityWeekLabel').textContent =
    `${course.startDate.slice(0, 4)}年${prettyDate(course.startDate)} 〜 ${course.endDate.slice(0, 4)}年${prettyDate(course.endDate)}`;
  const closedDays = new Set(dates.filter((date) => Boolean(closureFor(date))));
  const deadline = availabilityDeadlineDate(course);
  const canEdit = availabilityCanEdit(course) && !availabilityEditor.busy;
  $('availabilityDeadlineInfo').textContent =
    `勤務希望提出締切：${formatDeadline(course)}　｜　${countdownUntil(deadline)}　｜　${!deadline ? '未設定' : deadline.getTime() <= Date.now() ? '受付終了' : canEdit ? '受付中・編集可能' : '読込中'}`;
  $('availabilitySubmit').textContent = availabilityEditor.busy
    ? '保存中…'
    : isAdmin()
      ? 'この講師の勤務希望を保存'
      : '勤務希望を提出・更新';
  function updateDraftDisplay() {
    const submitted = Boolean(availabilityRecord(course.id, uid));
    const changed = availabilityEditor.sourceKey !== availabilitySetKey(availabilityEditor.draft);
    const currentSource = availabilitySetKey(availabilityRecord(course.id, uid)?.slots || []);
    const conflict = changed && currentSource !== availabilityEditor.sourceKey;
    $('availabilityEditingState').textContent = conflict
      ? '⚠ 別の端末で希望が変更されています。破棄して読み直してください。'
      : changed
        ? '保存前の変更あり'
        : submitted
          ? '提出済み'
          : '未提出';
    $('availabilitySubmit').disabled = !canEdit || (!changed && submitted) || conflict;
    $('availabilityReset').disabled = !changed || availabilityEditor.busy;
    const summary = $('availabilityPeriodOverview');
    summary.replaceChildren();
    const headline = make('div', 'availability-overview-main');
    headline.append(make('strong', 'availability-overview-course', courseDisplayName(course)));
    headline.append(
      make(
        'span',
        'availability-overview-dates',
        `${course.startDate.slice(0, 4)}年${prettyDate(course.startDate)} 〜 ${course.endDate.slice(0, 4)}年${prettyDate(course.endDate)}`,
      ),
    );
    const availableCount = [...availabilityEditor.draft].filter((key) => {
      const day = key.slice(0, 10);
      return day >= course.startDate && day <= course.endDate && !closedDays.has(day);
    }).length;
    headline.append(
      make(
        'span',
        'availability-overview-count',
        `全${dates.length}日・休校${closedDays.size}日 ｜ 出勤可能 ${availableCount}コマ`,
      ),
    );
    const cutoff = availabilityDeadlineDate(course);
    const waiting = state.availabilityStatus[course.id] !== 'ready';
    const status = make('div', 'availability-overview-emphasis');
    status.append(
      make('strong', '', `勤務希望提出締切：${formatDeadline(course)}`),
      make(
        'span',
        '',
        waiting
          ? '提出状況を確認中'
          : !cutoff
            ? '提出受付前'
            : cutoff.getTime() <= Date.now()
              ? '締切終了'
              : '受付中',
      ),
      make('span', '', submitted ? '✓ 提出済み' : '未提出'),
    );
    summary.append(headline, status);
  }
  updateDraftDisplay();
  const host = $('availabilityGrid');
  const newGridKey = `${course.id}:${uid}`;
  const oldScrollLeft = availabilityEditor.renderedKey === newGridKey ? host.scrollLeft : 0;
  const oldScrollTop = availabilityEditor.renderedKey === newGridKey ? host.scrollTop : 0;
  host.replaceChildren();
  if (state.availabilityStatus[course.id] !== 'ready') {
    host.append(make('div', 'empty', '勤務希望のデータを読み込んでいます…'));
    availabilityEditor.renderedKey = '';
    return;
  }
  const table = make('table', 'availability-table');
  const thead = make('thead'),
    monthHead = make('tr', 'availability-month-head'),
    dateHead = make('tr', 'availability-date-head');
  const corner = make('th', 'availability-corner', 'コマ / 時間');
  corner.rowSpan = 2;
  corner.scope = 'col';
  monthHead.append(corner);
  // Month labels make the full-width timeline easy to navigate on iPad.
  for (let i = 0; i < dates.length; ) {
    const month = dates[i].slice(0, 7);
    let end = i + 1;
    while (end < dates.length && dates[end].startsWith(month)) end++;
    const monthTitle = make(
      'th',
      'availability-month-label',
      `${month.slice(0, 4)}年${Number(month.slice(5))}月`,
    );
    monthTitle.colSpan = end - i;
    monthTitle.scope = 'colgroup';
    monthHead.append(monthTitle);
    i = end;
  }
  for (const date of dates) {
    const isStart = date === course.startDate,
      isEnd = date === course.endDate;
    const header = make(
      'th',
      'availability-date-header' +
        (isStart ? ' is-course-start' : '') +
        (isEnd ? ' is-course-end' : '') +
        (closedDays.has(date) ? ' is-closed-date' : '') +
        (localDateFromKey(date).getDay() === 0 ? ' is-sunday' : ''),
    );
    header.scope = 'col';
    header.append(make('span', 'availability-date-main', prettyDate(date)));
    if (isStart || isEnd)
      header.append(
        make(
          'span',
          'availability-boundary-label',
          isStart && isEnd ? '初日・最終日' : isStart ? '講習初日' : '講習最終日',
        ),
      );
    else if (closedDays.has(date)) header.append(make('span', 'availability-closed-label', '休校'));
    dateHead.append(header);
  }
  thead.append(monthHead, dateHead);
  table.append(thead);
  const body = make('tbody');
  course.periods.forEach((period, i) => {
    const row = make('tr');
    const periodHead = make('th', 'availability-period-head', `${i + 1}限　${period.start}〜${period.end}`);
    periodHead.scope = 'row';
    row.append(periodHead);
    for (const date of dates) {
      const closed = closedDays.has(date);
      const td = make(
        'td',
        'availability-day-cell' +
          (closed ? ' is-closed' : '') +
          (date === course.startDate ? ' is-course-start' : '') +
          (date === course.endDate ? ' is-course-end' : ''),
      );
      if (!closed) {
        const key = availabilitySlotKey(date, i),
          checked = availabilityEditor.draft.has(key);
        const btn = make(
          'button',
          'availability-slot' + (checked ? ' is-available' : ''),
          checked ? '✓' : '',
        );
        btn.type = 'button';
        btn.disabled = !canEdit || $('availabilityEditingState').textContent.startsWith('⚠');
        btn.setAttribute('aria-pressed', String(checked));
        btn.setAttribute('aria-label', `${prettyDate(date)} ${i + 1}限 ${checked ? '出勤可能' : '出勤不可'}`);
        btn.addEventListener('click', () => {
          if (availabilityEditor.draft.has(key)) availabilityEditor.draft.delete(key);
          else availabilityEditor.draft.add(key);
          const selected = availabilityEditor.draft.has(key);
          btn.classList.toggle('is-available', selected);
          btn.textContent = selected ? '✓' : '';
          btn.setAttribute('aria-pressed', String(selected));
          btn.setAttribute(
            'aria-label',
            `${prettyDate(date)} ${i + 1}限 ${selected ? '出勤可能' : '出勤不可'}`,
          );
          updateDraftDisplay(); // Keep focus and horizontal scroll position while editing.
        });
        td.append(btn);
      } else td.append(make('span', 'availability-outside', '休校'));
      row.append(td);
    }
    body.append(row);
  });
  table.append(body);
  host.append(table);
  host.scrollLeft = oldScrollLeft;
  host.scrollTop = oldScrollTop;
  availabilityEditor.renderedKey = newGridKey;
}
$('availabilityCourse').addEventListener('change', (event) => {
  const uid = isAdmin() ? $('availabilityPerson').value || state.user.uid : state.user.uid;
  if (!syncAvailabilityDraft(event.target.value, uid)) {
    event.target.value = availabilityEditor.courseId;
    return;
  }
  renderAvailabilityPage();
});
$('availabilityPerson').addEventListener('change', (event) => {
  if (!syncAvailabilityDraft($('availabilityCourse').value, event.target.value)) {
    event.target.value = availabilityEditor.uid;
    return;
  }
  renderAvailabilityPage();
});
$('availabilityReset').addEventListener('click', () => {
  if (!confirm('未提出の勤務希望の変更を破棄しますか？')) return;
  syncAvailabilityDraft(availabilityEditor.courseId, availabilityEditor.uid, true);
  renderAvailabilityPage();
});
$('availabilitySubmit').addEventListener('click', async () => {
  const { courseId, uid } = availabilityEditor,
    course = state.courses.find((c) => c.id === courseId);
  if (!availabilityCanEdit(course) || availabilityEditor.busy) return;
  const slots = [...availabilityEditor.draft].sort();
  if (slots.length > 1200) {
    showMessage('勤務希望の登録数が上限を超えています。');
    return;
  }
  if (
    slots.some((key) => {
      const [date, n] = key.split('_');
      return (
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        date < course.startDate ||
        date > course.endDate ||
        !Number.isInteger(+n) ||
        +n < 0 ||
        +n >= course.periods.length ||
        closureFor(date)
      );
    })
  ) {
    showMessage('期間外・休校日・存在しないコマが含まれています。');
    return;
  }
  if (availabilityEditor.sourceKey !== availabilitySetKey(availabilityRecord(courseId, uid)?.slots || [])) {
    showMessage('別の画面で提出内容が更新されています。いったん変更を破棄してください。');
    return;
  }
  availabilityEditor.busy = true;
  renderAvailabilityPage();
  try {
    if (seasonalAuthority.enabled()) {
      await commands.saveAvailability({
        courseId,
        teacherUid: uid,
        beforeSlots: availabilityRecord(courseId, uid)?.slots || [],
        slots,
      });
    } else {
      const availabilityRef = doc(db, 'specialCourses', courseId, 'teacherAvailability', uid);
      // For employee submissions, notify all administrators in the SAME commit.
      // The Rules require a corresponding availability write via getAfter().
      const adminIds = !isAdmin()
        ? (await getDocs(collection(db, 'users'))).docs
            .filter((d) => isManagementRole(d.data().role))
            .map((d) => d.id)
        : [];
      if (adminIds.length > 50) throw Error('管理者アカウント数を確認してください。');
      const notificationRefs = adminIds.map((adminUid) =>
        doc(collection(db, 'notifications', adminUid, 'items')),
      );
      await runTransaction(db, async (tx) => {
        const snapshot = await tx.get(availabilityRef);
        const previous =
          snapshot.exists() && Array.isArray(snapshot.data().slots) ? snapshot.data().slots : [];
        if (availabilitySetKey(previous) !== availabilityEditor.sourceKey)
          throw Error('他の端末で勤務希望が更新されました。変更を破棄して読み直してください。');
        const submitted = { slots, updatedBy: state.user.uid, updatedAt: serverTimestamp() };
        tx.set(availabilityRef, submitted);
        auditChange(
          { set: (r, d) => tx.set(r, d) },
          availabilityRef.path,
          snapshot.exists() ? snapshot.data() : null,
          submitted,
          '勤務希望',
          `${course?.name || '講習'}の勤務希望（${slots.length}コマ）`,
        );
        for (const ref of notificationRefs) {
          tx.set(ref, {
            kind: 'availability',
            senderUid: state.user.uid,
            courseId,
            read: false,
            createdAt: serverTimestamp(),
          });
        }
      });
    }
    availabilityEditor.sourceKey = availabilitySetKey(slots);
    showMessage.success('勤務希望を保存しました。時間割への授業配置は管理者が行います。');
  } catch (error) {
    trapError(error, '勤務希望の提出に失敗しました');
  } finally {
    availabilityEditor.busy = false;
    renderAvailabilityPage();
  }
});

// Create course lessons in the spreadsheet editor as local drafts, then publish
// them together with moved lessons. No draft writes to Firestore.
function openEditorNewLesson({ date, periodIndex, teacherUid } = {}) {
  if (!isAdmin() || courseEditor.busy) return;
  const course = state.courses.find((c) => c.id === courseEditor.courseId);
  if (!course || state.availabilityStatus[course.id] !== 'ready' || !courseEditorCapacity.ready) return;
  if (!state.students.length) {
    showMessage('先に生徒を登録してください。');
    return;
  }
  const chosenDate = date || courseEditor.date;
  if (chosenDate < course.startDate || chosenDate > course.endDate || closureFor(chosenDate)) {
    showMessage('講習期間内の休校日以外を選択してください。');
    return;
  }
  $('editorNewForm').reset();
  selectOptions(
    $('editorNewStudent'),
    state.students
      .filter((s) => canReceiveLesson(s, todayKey()))
      .sort((a, b) => collator.compare(a.name || '', b.name || '')),
    (s) => `${displayStudentGrade(s)} ${s.name || ''}`,
  );
  $('editorNewDate').min = course.startDate;
  $('editorNewDate').max = course.endDate;
  $('editorNewDate').value = chosenDate;
  const periods = $('editorNewPeriod');
  periods.replaceChildren();
  course.periods.forEach((p, i) => {
    const opt = make('option', '', `${i + 1}限　${p.start}〜${p.end}`);
    opt.value = String(i);
    periods.append(opt);
  });
  periods.value = String(Number.isInteger(periodIndex) ? periodIndex : 0);
  updateEditorNewTeachers(teacherUid);
  showDialog('editorNewDialog');
}
function updateEditorNewTeachers(preferred = '') {
  const course = state.courses.find((c) => c.id === courseEditor.courseId);
  if (!course) return;
  const date = $('editorNewDate').value,
    i = Number($('editorNewPeriod').value);
  const teacherSelect = $('editorNewTeacher'),
    old = preferred || teacherSelect.value;
  teacherSelect.replaceChildren();
  const matching = courseEditorSortedTeachers(date).filter((p) =>
    availabilityAllows(course.id, p.id, date, i),
  );
  for (const teacher of matching) {
    const active = courseEditorEntries().filter(
      (e) =>
        e.date === date &&
        e.teacherUid === teacher.id &&
        e.status !== 'cancelled' &&
        e.start === course.periods[i]?.start &&
        e.end === course.periods[i]?.end,
    ).length;
    const teacherLimit = courseTeacherLimit(course, teacher.id, date, i);
    if (active >= teacherLimit) continue;
    const opt = make(
      'option',
      '',
      `${teacher.name || teacher.id}${teacher.role === 'owner' ? '（運営）' : teacher.role === 'admin' ? '（管理者）' : ''}　${active}/${teacherLimit}人`,
    );
    opt.value = teacher.id;
    teacherSelect.append(opt);
  }
  if ([...teacherSelect.options].some((o) => o.value === old)) teacherSelect.value = old;
  $('editorNewHelp').textContent = teacherSelect.options.length
    ? '講師の出勤希望があるコマだけ登録できます。登録後は「確定して反映」で保存してください。'
    : 'この時間帯に出勤可能で空きがある講師がいません。勤務希望または日時を確認してください。';
  $('editorNewForm').querySelector('button[type=submit]').disabled = !teacherSelect.options.length;
}
$('editorNew').addEventListener('click', () => openEditorNewLesson());
$('editorNewDate').addEventListener('change', () => updateEditorNewTeachers());
$('editorNewPeriod').addEventListener('change', () => updateEditorNewTeachers());
$('editorNewForm').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!isAdmin() || courseEditor.busy) return;
  const course = state.courses.find((c) => c.id === courseEditor.courseId);
  const student = state.students.find((s) => s.id === $('editorNewStudent').value);
  if (!canReceiveLesson(student, $('editorNewDate').value)) {
    showMessage('退塾済みの生徒に新しい授業は登録できません。');
    return;
  }
  const teacher = state.people.find((p) => p.id === $('editorNewTeacher').value);
  const date = $('editorNewDate').value,
    periodIndex = Number($('editorNewPeriod').value);
  const period = course?.periods[periodIndex],
    subject = $('editorNewSubject').value.trim();
  if (!course || !student || !teacher || !isAssignableTeacher(teacher.role) || !period) {
    showMessage('生徒・担当講師・日時を確認してください。');
    return;
  }
  const id = doc(collection(db, 'timetableEntries')).id;
  const entry = {
    id,
    courseId: course.id,
    studentId: student.id,
    studentName: student.name,
    grade: displayStudentGrade(student, date),
    school: student.school || '',
    teacherUid: teacher.id,
    teacherName: teacher.name || '',
    date,
    start: period.start,
    end: period.end,
    subject,
    status: 'scheduled',
    memo: '',
    memoUpdatedAt: null,
    nextDates: [],
  };
  courseEditor.draft.set(id, entry);
  const error = courseEditorValidate(id, entry);
  if (error) {
    courseEditor.draft.delete(id);
    showMessage(error);
    return;
  }
  courseEditor.history.push({ id, previous: null });
  courseEditor.selectedId = '';
  courseEditor.date = date;
  courseEditor.warning = '';
  closeDialog('editorNewDialog');
  renderCourseEditor();
  showMessage.success('講習授業を仮登録しました。「確定して反映」で保存されます。');
});
$('editorRemoveDraft').addEventListener('click', () => {
  const id = courseEditor.selectedId;
  if (!id || !courseEditor.draft.has(id)) return;
  const item = courseEditor.draft.get(id);
  if (item.status !== 'scheduled') {
    showMessage('実施済み・欠席の授業はエディターから削除できません。');
    return;
  }
  if (
    !confirm(
      `${item.studentName || 'この生徒'}の講習授業を削除しますか？\n「確定して反映」を押すまでFirebaseからは削除されません。`,
    )
  )
    return;
  courseEditor.history.push({ id, previous: { ...item }, wasDeleted: courseEditor.deleted.has(id) });
  courseEditor.draft.delete(id);
  if (courseEditor.originals.has(id)) courseEditor.deleted.add(id);
  courseEditor.selectedId = '';
  renderCourseEditor();
});

// Spreadsheet-style seasonal course editor. All drag/tap edits are local drafts
// until an administrator explicitly publishes the changed entries.
let courseEditor;
function resetCourseEditor() {
  courseEditor = {
    courseId: '',
    date: todayKey(),
    mode: 'day',
    originals: new Map(),
    draft: new Map(),
    history: [],
    deleted: new Set(),
    selectedId: '',
    drag: null,
    suppressClick: false,
    busy: false,
    courseSignature: '',
    warning: '',
  };
}
resetCourseEditor();
const courseEditorKey = (e) =>
  JSON.stringify([
    e?.courseId || '',
    e?.studentId || '',
    e?.date || '',
    e?.start || '',
    e?.end || '',
    e?.teacherUid || '',
    e?.status || '',
  ]);
// Only scheduling-critical fields belong to the optimistic concurrency guard.
// Normalize Firestore arrays/objects before comparison; deadline and display name
// can change without invalidating a draft's lesson dates and period times.
const courseEditorSettings = (c) =>
  JSON.stringify([
    String(c?.type || ''),
    String(c?.startDate || ''),
    String(c?.endDate || ''),
    (Array.isArray(c?.periods) ? c.periods : []).map((p) => [String(p?.start || ''), String(p?.end || '')]),
  ]);
function courseEditorChanges() {
  return [...courseEditor.deleted]
    .map((id) => ({ ...courseEditor.originals.get(id), id, _delete: true }))
    .concat(
      [...courseEditor.draft.values()].filter(
        (e) =>
          !courseEditor.originals.has(e.id) ||
          courseEditorKey(e) !== courseEditorKey(courseEditor.originals.get(e.id)),
      ),
    );
}
function openCourseEditor(id) {
  if (!isAdmin()) return false;
  const course = state.courses.find((c) => c.id === id);
  if (!course || course.archived === true || courseEditor.busy || courseEditor.syncRequired) return false;
  if (
    courseEditorChanges().length &&
    !confirm('講習配置の未反映の変更があります。破棄して別の講習を開きますか？')
  )
    return false;
  courseEditor.courseId = id;
  loadCourseEditorCapacity(id);
  courseEditor.date = course.startDate;
  courseEditor.originals = new Map(courseLessons(id).map((e) => [e.id, { ...e }]));
  courseEditor.draft = new Map(courseLessons(id).map((e) => [e.id, { ...e }]));
  courseEditor.history = [];
  courseEditor.deleted = new Set();
  courseEditor.selectedId = '';
  courseEditor.warning = '';
  courseEditor.courseSignature = courseEditorSettings(course);
  return true;
}
function courseEditorEntries() {
  return [...courseEditor.draft.values()];
}
function courseEditorPeriod(course, entry) {
  return course.periods.findIndex((p) => p.start === entry.start && p.end === entry.end);
}
// Limits are stored server-side; the public app reads only the admin callable's safe summary.
const courseEditorCapacity = {
  courseId: '',
  teachers: new Map(),
  ready: false,
  busy: false,
  error: '',
  version: 0,
  maxTeacherCapacity: 2,
};
function courseTeacherLimit(course, uid, date, index) {
  if (!course || !Number.isInteger(index) || index < 0) return 2;
  const item = courseEditorCapacity.courseId === course.id ? courseEditorCapacity.teachers.get(uid) : null;
  const key = `${course.id}__${date}__${index}`;
  const n = item?.perSlot?.[key] ?? item?.defaultCapacity ?? 2;
  return Number.isInteger(n) ? Math.max(0, Math.min(courseEditorCapacity.maxTeacherCapacity, n)) : 2;
}
async function loadCourseEditorCapacity(id) {
  const seq = ++courseEditorCapacity.version;
  courseEditorCapacity.courseId = id;
  courseEditorCapacity.teachers = new Map();
  courseEditorCapacity.ready = false;
  courseEditorCapacity.error = '';
  try {
    const response = (await bookingEditorCall({ action: 'teachers', courseId: id })).data;
    if (seq !== courseEditorCapacity.version || id !== courseEditor.courseId) return;
    courseEditorCapacity.maxTeacherCapacity = 2;
    courseEditorCapacity.teachers = new Map((response.teachers || []).map((item) => [item.id, item]));
    courseEditorCapacity.ready = true;
  } catch (error) {
    if (seq !== courseEditorCapacity.version || id !== courseEditor.courseId) return;
    courseEditorCapacity.error = String(error?.message || '担当上限を取得できませんでした');
    console.error('講師の担当上限を取得できません', error);
  }
  if (state.page === 'courseEditor') renderCourseEditor();
}
function courseEditorValidate(id, target) {
  const item = courseEditor.draft.get(id),
    course = state.courses.find((c) => c.id === courseEditor.courseId);
  if (!item || !course) return '講習または授業が見つかりません。';
  if (!courseEditorCapacity.ready || courseEditorCapacity.courseId !== course.id)
    return '講師の担当上限を取得中です。しばらくしてから再操作してください。';
  if (item.status !== 'scheduled') return '実施済み・欠席の授業はこの画面から移動できません。';
  if (courseEditorSettings(course) !== courseEditor.courseSignature)
    return '講習期間・コマ設定が変更されています。変更を破棄して読み直してください。';
  if (
    target.date < course.startDate ||
    target.date > course.endDate ||
    courseFor(target.date)?.id !== course.id ||
    hasCourseConflict(target.date)
  )
    return '指定日は、この講習期間に含まれていません。';
  if (closureFor(target.date)) return `${prettyDate(target.date)}は休校日です。`;
  if (!course.periods.some((p) => p.start === target.start && p.end === target.end))
    return '講習で設定したコマを選択してください。';
  if (!courseEditorCapacity.teachers.has(target.teacherUid))
    return '担当講師の上限設定を確認できません。読み直してください。';
  if (!state.people.some((p) => p.id === target.teacherUid && isAssignableTeacher(p.role)))
    return '担当講師には講師・管理者アカウントを指定してください。';
  const periodIndex = courseEditorPeriod(course, target);
  if (!availabilityAllows(course.id, target.teacherUid, target.date, periodIndex))
    return 'この講師は指定されたコマの勤務希望を提出していません。';
  const peer = courseEditorEntries().filter(
    (e) =>
      e.id !== id &&
      e.status !== 'cancelled' &&
      e.date === target.date &&
      e.start < target.end &&
      e.end > target.start,
  );
  if (peer.some((e) => e.studentId === item.studentId))
    return 'この時間帯は、同じ生徒の授業がすでに登録されています。';
  if (
    peer.filter((e) => e.teacherUid === target.teacherUid).length >=
    courseTeacherLimit(course, target.teacherUid, target.date, periodIndex)
  )
    return '担当講師の設定上限を超えています（初期値2人・最大4人）。';
  return '';
}
function courseEditorGapCount(entries, teacherUid, date, course) {
  const periods = entries
    .filter((e) => e.teacherUid === teacherUid && e.date === date && e.status !== 'cancelled')
    .map((e) => courseEditorPeriod(course, e))
    .filter((i) => i >= 0);
  if (periods.length < 2) return 0;
  const indices = [...new Set(periods)];
  return Math.max(0, Math.max(...indices) - Math.min(...indices) + 1 - indices.length);
}
function courseEditorMove(id, target) {
  if (!isAdmin() || courseEditor.busy) return;
  const old = courseEditor.draft.get(id);
  if (!old) return;
  const next = { ...old, ...target };
  if (courseEditorKey(next) === courseEditorKey(old)) {
    courseEditor.selectedId = '';
    renderCourseEditor();
    return;
  }
  const validation = courseEditorValidate(id, next);
  if (validation) {
    showMessage(validation);
    return;
  }
  const course = state.courses.find((c) => c.id === courseEditor.courseId);
  const before = courseEditorEntries();
  const after = before.map((e) => (e.id === id ? next : e));
  const keys = [`${old.date}\u0000${old.teacherUid}`, `${next.date}\u0000${next.teacherUid}`];
  const worsened = keys.some((key) => {
    const [date, uid] = key.split('\u0000');
    return courseEditorGapCount(after, uid, date, course) > courseEditorGapCount(before, uid, date, course);
  });
  if (worsened && !confirm('この移動により講師の勤務に空きコマが増えます。例外として配置しますか？')) return;
  const teacher = state.people.find((p) => p.id === next.teacherUid);
  courseEditor.history.push({ id, previous: { ...old } });
  courseEditor.draft.set(id, { ...next, teacherName: teacher?.name || old.teacherName });
  courseEditor.selectedId = '';
  courseEditor.warning = '';
  renderCourseEditor();
}
function courseEditorSelect(id) {
  const item = courseEditor.draft.get(id);
  if (item?.status !== 'scheduled') {
    showMessage('この授業は移動できません。');
    return;
  }
  courseEditor.selectedId = courseEditor.selectedId === id ? '' : id;
  renderCourseEditor();
}
function courseEditorCellTarget(cell) {
  const chosen = courseEditor.draft.get(courseEditor.selectedId);
  const course = state.courses.find((c) => c.id === courseEditor.courseId);
  if (!chosen || !course) return null;
  const period = course.periods[Number(cell.dataset.period)];
  if (!period) return null;
  return {
    date: cell.dataset.date,
    teacherUid: cell.dataset.teacher || chosen.teacherUid,
    start: period.start,
    end: period.end,
  };
}
function courseEditorFromCell(cell) {
  if (!courseEditor.selectedId) return;
  const target = courseEditorCellTarget(cell);
  if (target) courseEditorMove(courseEditor.selectedId, target);
}
function courseEditorCard(item) {
  const card = make(
    'button',
    'editor-lesson' +
      (courseEditor.selectedId === item.id ? ' selected' : '') +
      (item.status === 'cancelled' ? ' is-absent' : item.status === 'done' ? ' is-done' : ''),
  );
  card.type = 'button';
  card.dataset.lessonId = item.id;
  card.setAttribute('aria-pressed', String(courseEditor.selectedId === item.id));
  card.append(make('strong', '', `${displayLessonGrade(item)} ${item.studentName || '生徒名未設定'}`));
  card.append(
    make(
      'small',
      '',
      `${item.subject || '教科未設定'} / ${item.teacherName || '担当講師未設定'}${item.status === 'done' ? '（実施済）' : item.status === 'cancelled' ? '（欠席）' : ''}`,
    ),
  );
  card.title = `${prettyDate(item.date)} ${item.start}〜${item.end}。タップして移動先を選択、またはドラッグ。`;
  let suppressClick = false;
  card.addEventListener('click', (event) => {
    event.stopPropagation();
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    courseEditorSelect(item.id);
  });
  if (item.status !== 'scheduled') return card;
  // Pointer events work in iPad Safari, unlike native HTML5 drag-and-drop.
  card.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || courseEditor.busy) return;
    courseEditor.drag = {
      id: item.id,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      target: null,
    };
    try {
      card.setPointerCapture(event.pointerId);
    } catch (_e) {}
  });
  card.addEventListener('pointermove', (event) => {
    const drag = courseEditor.drag;
    if (!drag || drag.id !== item.id || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 9) return;
    drag.moved = true;
    card.classList.add('dragging');
    const node = document.elementFromPoint(event.clientX, event.clientY);
    const slot = node?.closest?.('.editor-slot');
    document.querySelectorAll('.editor-slot.is-target').forEach((el) => el.classList.remove('is-target'));
    if (slot && !slot.classList.contains('is-blocked')) {
      slot.classList.add('is-target');
      drag.target = slot;
    } else drag.target = null;
  });
  card.addEventListener('pointerup', (event) => {
    const drag = courseEditor.drag;
    if (!drag || drag.id !== item.id || drag.pointerId !== event.pointerId) return;
    courseEditor.drag = null;
    document.querySelectorAll('.editor-slot.is-target').forEach((el) => el.classList.remove('is-target'));
    card.classList.remove('dragging');
    if (drag.moved) {
      suppressClick = true;
      // A capture target may have disappeared during touch scrolling.
      if (drag.target) {
        courseEditor.selectedId = item.id;
        courseEditorFromCell(drag.target);
      } else showMessage('移動先のマスまでドラッグしてください。');
    } else if (event.pointerType === 'touch') {
      // Pointer capture can suppress the compatibility click on touch browsers.
      suppressClick = true;
      event.preventDefault();
      courseEditorSelect(item.id);
    }
  });
  card.addEventListener('pointercancel', () => {
    courseEditor.drag = null;
    card.classList.remove('dragging');
    document.querySelectorAll('.editor-slot.is-target').forEach((el) => el.classList.remove('is-target'));
  });
  return card;
}
function courseEditorCell(date, periodIndex, teacherUid = '') {
  const course = state.courses.find((c) => c.id === courseEditor.courseId),
    period = course.periods[periodIndex];
  const cell = make('td', 'editor-slot');
  cell.dataset.date = date;
  cell.dataset.period = String(periodIndex);
  if (teacherUid) cell.dataset.teacher = teacherUid;
  const closed = Boolean(closureFor(date)),
    outside =
      date < course.startDate ||
      date > course.endDate ||
      courseFor(date)?.id !== course.id ||
      hasCourseConflict(date);
  const selected = courseEditor.draft.get(courseEditor.selectedId);
  const unavailable = teacherUid
    ? !availabilityAllows(course.id, teacherUid, date, periodIndex)
    : selected
      ? !availabilityAllows(course.id, selected.teacherUid, date, periodIndex)
      : !state.people.some(
          (p) => isAssignableTeacher(p.role) && availabilityAllows(course.id, p.id, date, periodIndex),
        );
  if (closed || outside || unavailable) cell.classList.add('is-blocked');
  if (unavailable) cell.classList.add('is-unavailable');
  if (closed) cell.classList.add('is-closed');
  cell.tabIndex = 0;
  cell.setAttribute('role', 'button');
  cell.title = closed
    ? '休校日'
    : outside
      ? '講習期間外'
      : unavailable
        ? '勤務希望なし（登録・移動不可）'
        : `${prettyDate(date)} ${periodIndex + 1}限：タップで授業登録、または移動先`;
  const contained = courseEditorEntries().filter(
    (e) =>
      e.date === date &&
      e.start === period.start &&
      e.end === period.end &&
      (!teacherUid || e.teacherUid === teacherUid),
  );
  const localLimit = teacherUid ? courseTeacherLimit(course, teacherUid, date, periodIndex) : null;
  if (teacherUid && contained.filter((e) => e.status !== 'cancelled').length >= localLimit)
    cell.classList.add('is-full');
  const title = make(
    'div',
    'editor-slot-note',
    closed
      ? '休校'
      : outside
        ? '期間外'
        : unavailable
          ? contained.length
            ? '⚠ 勤務希望外'
            : ''
          : teacherUid
            ? `${contained.filter((e) => e.status !== 'cancelled').length}/${localLimit}人`
            : contained.length
              ? `${contained.length}件`
              : '',
  );
  cell.append(title);
  // Seasonal limits are not editable here. Legacy lower limits stay conservative until server migration.
  const bag = make('div', 'editor-slot-bag');
  contained.forEach((item) => bag.append(courseEditorCard(item)));
  cell.append(bag);
  if (!contained.length && !unavailable)
    cell.append(make('div', 'editor-slot-empty', closed ? '休校' : outside ? '—' : '+ 授業を登録 / 移動'));
  cell.addEventListener('click', () => {
    if (!closed && !outside && !unavailable) {
      if (courseEditor.selectedId) courseEditorFromCell(cell);
      else openEditorNewLesson({ date, periodIndex, teacherUid });
    }
  });
  cell.addEventListener('keydown', (e) => {
    if (e.target !== cell) return;
    if ((e.key === 'Enter' || e.key === ' ') && !closed && !outside && !unavailable) {
      e.preventDefault();
      if (courseEditor.selectedId) courseEditorFromCell(cell);
      else openEditorNewLesson({ date, periodIndex, teacherUid });
    }
  });
  return cell;
}
function renderCourseEditor() {
  if (!isAdmin() || state.page !== 'courseEditor') return;
  const chooser = $('editorCourse'),
    keep = courseEditor.courseId;
  chooser.replaceChildren();
  const visibleCourses = state.courses.filter((c) => c.archived !== true);
  for (const c of visibleCourses) {
    const opt = make(
      'option',
      '',
      `${courseDisplayName(c)}　${prettyDate(c.startDate)}〜${prettyDate(c.endDate)}`,
    );
    opt.value = c.id;
    chooser.append(opt);
  }
  if (
    !courseEditor.courseId &&
    visibleCourses.length &&
    state.entriesStatus === 'ready' &&
    state.coursesStatus === 'ready'
  )
    openCourseEditor(visibleCourses.find((c) => c.endDate >= todayKey())?.id || visibleCourses.at(-1).id);
  if (courseEditor.courseId && !visibleCourses.some((c) => c.id === courseEditor.courseId))
    resetCourseEditor();
  chooser.value = courseEditor.courseId || '';
  const course = state.courses.find((c) => c.id === courseEditor.courseId);
  const host = $('editorGrid'),
    gridKey = `${courseEditor.courseId}:${courseEditor.date}:${courseEditor.mode}`;
  const scrollLeft = host.dataset.gridKey === gridKey ? host.scrollLeft : 0,
    scrollTop = host.dataset.gridKey === gridKey ? host.scrollTop : 0;
  host.replaceChildren();
  const ok = Boolean(
    !courseEditor.syncRequired &&
      course &&
      state.entriesStatus === 'ready' &&
      state.coursesStatus === 'ready' &&
      state.closuresStatus === 'ready' &&
      state.openDaysStatus === 'ready' &&
      state.availabilityStatus[course.id] === 'ready' &&
      courseEditorCapacity.ready &&
      courseEditorCapacity.courseId === course.id,
  );
  $('editorDayMode').classList.toggle('active', courseEditor.mode === 'day');
  $('editorWeekMode').classList.toggle('active', courseEditor.mode === 'week');
  $('editorDayMode').setAttribute('aria-pressed', String(courseEditor.mode === 'day'));
  $('editorWeekMode').setAttribute('aria-pressed', String(courseEditor.mode === 'week'));
  $('editorDate').value = courseEditor.date;
  $('editorDate').disabled = !course;
  $('editorPrevious').disabled = !course;
  $('editorNext').disabled = !course;
  $('editorCancelSelection').hidden = !courseEditor.selectedId;
  $('editorUndo').disabled = !courseEditor.history.length || courseEditor.busy;
  $('editorNew').disabled = !ok || courseEditor.busy;
  if (courseEditor.selectedId && !courseEditor.draft.has(courseEditor.selectedId))
    courseEditor.selectedId = '';
  $('editorRemoveDraft').hidden = !courseEditor.selectedId;
  $('editorRemoveDraft').textContent =
    courseEditor.selectedId && courseEditor.originals.has(courseEditor.selectedId)
      ? '授業を削除'
      : '仮登録を削除';
  const changes = courseEditorChanges();
  $('editorReset').disabled = !changes.length || courseEditor.busy;
  $('editorSave').disabled = !changes.length || !ok || courseEditor.busy;
  $('editorSave').textContent = courseEditor.busy
    ? '反映中…'
    : `確定して反映${changes.length ? '（' + changes.length + '件）' : ''}`;
  $('editorStatus').textContent = !ok
    ? state.coursesStatus === 'error' ||
      state.entriesStatus === 'error' ||
      state.availabilityStatus[course?.id] === 'error'
      ? '講習・授業・勤務希望の読み込みに失敗しました'
      : courseEditorCapacity.error
        ? '担当上限を読み込めません：' + courseEditorCapacity.error
        : '講習・授業・勤務希望・担当上限の読込中です'
    : courseEditor.selectedId
      ? '授業を選択中：日付を変更してから移動先をタップできます'
      : changes.length
        ? `未反映の変更：${changes.length}件（講師にはまだ公開されていません）`
        : '変更なし・講師に公開中の時間割';
  const otherEdits = changes.some((e) => {
    if (!courseEditor.originals.has(e.id)) return false;
    const current = state.entries.find((x) => x.id === e.id);
    return !current || courseEditorKey(current) !== courseEditorKey(courseEditor.originals.get(e.id));
  });
  const changedCourse = course && courseEditorSettings(course) !== courseEditor.courseSignature;
  const mismatched = course
    ? courseEditorEntries().filter(
        (e) =>
          e.status !== 'cancelled' &&
          courseEditorPeriod(course, e) >= 0 &&
          !availabilityAllows(course.id, e.teacherUid, e.date, courseEditorPeriod(course, e)),
      )
    : [];
  $('editorWarning').hidden = !(otherEdits || changedCourse || courseEditor.warning || mismatched.length);
  $('editorWarning').textContent = changedCourse
    ? '講習期間またはコマ設定が変わりました。変更を破棄して読み直してください。'
    : otherEdits
      ? '別の管理者が同じ授業を変更しました。古い内容は上書きせず、保存時に停止します。'
      : courseEditor.warning ||
        (mismatched.length
          ? `${mismatched.length}件の授業が最新の勤務希望から外れています。該当する授業を勤務可能なコマへ移動するか、管理者が勤務希望を修正してください。`
          : '');
  if (courseEditor.syncRequired) {
    host.append(make('p', 'empty', courseEditor.warning));
    return;
  }
  if (!ok) {
    host.append(
      make(
        'p',
        'empty',
        courseEditorCapacity.error
          ? '講師の担当上限が取得できません。Firebase Functionsの更新・App Check設定を確認してください。'
          : state.courses.length
            ? '時間割と講習・休校・担当上限情報を読み込んでいます…'
            : '講習期間がありません。「講習期間管理」で登録してください。',
      ),
    );
    return;
  }
  const teachers = courseEditorSortedTeachers(courseEditor.date);
  if (courseEditor.mode === 'day' && !teachers.length) {
    host.append(make('p', 'empty', '講師が登録されていません。'));
    return;
  }
  const isDay = courseEditor.mode === 'day';
  const columns = isDay ? teachers : [...Array(7)].map((_, i) => datePlus(startOfWeek(courseEditor.date), i));
  const table = make('table', 'editor-grid');
  const thead = make('thead'),
    headRow = make('tr');
  headRow.append(make('th', 'editor-period-heading', isDay ? prettyDate(courseEditor.date) : '授業時間'));
  for (const column of columns) {
    const text = isDay
      ? `${column.name || column.id}${column.role === 'owner' ? '（運営）' : column.role === 'admin' ? '（管理者）' : ''}${courseEditorHasDayAvailability(course.id, column.id, courseEditor.date) ? ' ●' : ''}`
      : prettyDate(column);
    headRow.append(make('th', '', text));
  }
  thead.append(headRow);
  table.append(thead);
  const tbody = make('tbody');
  course.periods.forEach((p, i) => {
    const tr = make('tr');
    tr.append(make('th', 'editor-period-heading', `${i + 1}限\n${p.start}〜${p.end}`));
    for (const column of columns)
      tr.append(isDay ? courseEditorCell(courseEditor.date, i, column.id) : courseEditorCell(column, i));
    tbody.append(tr);
  });
  table.append(tbody);
  host.append(table);
  host.scrollLeft = scrollLeft;
  host.scrollTop = scrollTop;
  host.dataset.gridKey = gridKey;
}
$('editorCourse').addEventListener('change', (e) => {
  if (!openCourseEditor(e.target.value)) e.target.value = courseEditor.courseId;
  renderCourseEditor();
});
$('editorDayMode').addEventListener('click', () => {
  courseEditor.mode = 'day';
  renderCourseEditor();
});
$('editorWeekMode').addEventListener('click', () => {
  courseEditor.mode = 'week';
  renderCourseEditor();
});
$('editorDate').addEventListener('change', (e) => {
  if (e.target.value) courseEditor.date = e.target.value;
  renderCourseEditor();
});
$('editorPrevious').addEventListener('click', () => {
  courseEditor.date = datePlus(courseEditor.date, courseEditor.mode === 'day' ? -1 : -7);
  renderCourseEditor();
});
$('editorNext').addEventListener('click', () => {
  courseEditor.date = datePlus(courseEditor.date, courseEditor.mode === 'day' ? 1 : 7);
  renderCourseEditor();
});
$('editorCancelSelection').addEventListener('click', () => {
  courseEditor.selectedId = '';
  renderCourseEditor();
});
$('editorUndo').addEventListener('click', () => {
  const last = courseEditor.history.pop();
  if (!last) return;
  if (last.previous) courseEditor.draft.set(last.id, last.previous);
  else courseEditor.draft.delete(last.id);
  if (last.wasDeleted) courseEditor.deleted.add(last.id);
  else courseEditor.deleted.delete(last.id);
  courseEditor.selectedId = '';
  renderCourseEditor();
});
$('editorReset').addEventListener('click', () => {
  if (!courseEditorChanges().length) return;
  if (!confirm('未反映の変更をすべて破棄し、現在の時間割を読み直しますか？')) return;
  const id = courseEditor.courseId,
    date = courseEditor.date,
    mode = courseEditor.mode;
  courseEditor.draft = new Map();
  courseEditor.originals = new Map();
  courseEditor.history = [];
  courseEditor.deleted = new Set();
  openCourseEditor(id);
  courseEditor.date = date;
  courseEditor.mode = mode;
  renderCourseEditor();
});
async function refreshPublishedCourseEditor(course, editor, current) {
  const beforeEntries = state.entries;
  try {
    const snap = await getDocsFromServer(
      query(collection(db, 'timetableEntries'), where('courseId', '==', course.id)),
    );
    if (!current() || courseEditor !== editor) return false;
    const rows = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
    if (state.entries === beforeEntries) {
      state.entries = [...state.entries.filter((e) => e.courseId !== course.id), ...rows];
    }
    editor.originals = new Map(rows.map((e) => [e.id, { ...e }]));
    editor.draft = new Map(rows.map((e) => [e.id, { ...e }]));
    editor.history = [];
    editor.deleted = new Set();
    editor.selectedId = '';
    editor.warning = '';
    editor.syncRequired = false;
    renderAll();
    return true;
  } catch (error) {
    if (!current() || courseEditor !== editor) return false;
    editor.originals = new Map([...editor.draft].map(([id, e]) => [id, { ...e }]));
    editor.history = [];
    editor.deleted = new Set();
    editor.selectedId = '';
    editor.syncRequired = true;
    editor.warning = '保存済みですが、最新情報を取得できません。再読み込みしてください。';
    console.error(error);
    showMessage(editor.warning);
    return false;
  }
}

async function publishCourseEditor() {
  if (!isAdmin() || courseEditor.busy) return;
  const changes = courseEditorChanges(),
    course = state.courses.find((c) => c.id === courseEditor.courseId);
  if (!changes.length || !course) return;
  if (changes.length > (seasonalAuthority.enabled() ? 60 : 90)) {
    showMessage('一度に反映できる変更は' + (seasonalAuthority.enabled() ? 60 : 90) + '件までです。');
    return;
  }
  if (courseEditorSettings(course) !== courseEditor.courseSignature) {
    showMessage('講習設定が変更されました。再読み込みしてください。');
    return;
  }
  for (const changed of changes.filter((e) => !e._delete)) {
    const error = courseEditorValidate(changed.id, changed);
    if (error) {
      showMessage(error);
      return;
    }
  }
  if (!confirm(`${changes.length}件の講習授業の変更を確定し、講師の時間割に反映しますか？`)) return;
  const editor = courseEditor,
    current = sessionGuard();
  courseEditor.busy = true;
  renderCourseEditor();
  try {
    if (seasonalAuthority.enabled()) {
      const result = await commands.publishCourse({
        courseId: course.id,
        beforeCourse: course,
        changes: changes.map((c) => ({
          id: c.id,
          before: editor.originals.get(c.id) || null,
          value: c,
          remove: c._delete === true,
        })),
      });
      if (result.cancelled) return;
      if (await refreshPublishedCourseEditor(course, editor, current)) {
        showMessage.success('講習配置を確定して反映しました。');
      }
      return;
    }
    if (!(await canDirectlyWriteLessons(changes))) return;
    const dates = [
      ...new Set(changes.flatMap((e) => [e.date, courseEditor.originals.get(e.id)?.date].filter(Boolean))),
    ];
    // A revision guard catches concurrent creations, which a preflight date query alone cannot detect.
    const metaRef = doc(db, 'specialCourses', course.id, 'scheduleMeta', 'state');
    const metaBefore = await getDoc(metaRef);
    const expectedVersion = metaBefore.exists() ? Number(metaBefore.data().version) || 0 : 0;
    // Fetch all known timetable documents on touched dates before the transaction.
    const snapshots = await Promise.all(
      dates.map((date) => getDocs(query(collection(db, 'timetableEntries'), where('date', '==', date)))),
    );
    const peers = new Map(snapshots.flatMap((snap) => snap.docs).map((snap) => [snap.id, snap]));
    for (const change of changes) {
      if (courseEditor.originals.has(change.id) && !peers.has(change.id))
        throw Error('元の授業を確認できません。画面を再読み込みしてください。');
    }
    const peerDocs = [...peers.values()];
    if (peerDocs.length > 350) throw Error('対象日の授業が多すぎます。変更を分けて反映してください。');
    const courseRef = doc(db, 'specialCourses', course.id);
    const closureRefs = dates.map((date) => doc(db, 'schoolClosures', date));
    const openRefs = dates.map((date) => doc(db, 'schoolOpenDays', date));
    const examRefs = dates.map((date) => doc(db, 'schoolEvents', date));
    const affected = [
      ...new Set(
        changes.flatMap((e) => [e.teacherUid, courseEditor.originals.get(e.id)?.teacherUid]).filter(Boolean),
      ),
    ];
    const availRefs = affected.map((uid) => doc(db, 'specialCourses', course.id, 'teacherAvailability', uid));
    await runTransaction(db, async (tx) => {
      // Every read happens before the first write, including closure records.
      const courseSnap = await tx.get(courseRef);
      const metaNow = await tx.get(metaRef);
      const closureSnaps = await Promise.all(closureRefs.map((r) => tx.get(r)));
      const openSnaps = await Promise.all(openRefs.map((r) => tx.get(r)));
      const examSnaps = await Promise.all(examRefs.map((r) => tx.get(r)));
      const fresh = await Promise.all(peerDocs.map((s) => tx.get(s.ref)));
      const availabilitySnaps = await Promise.all(availRefs.map((ref) => tx.get(ref)));
      if (!courseSnap.exists() || courseEditorSettings(courseSnap.data()) !== courseEditor.courseSignature)
        throw Error('講習期間・時間設定が変更されました。画面を再読み込みしてください。');
      if ((metaNow.exists() ? Number(metaNow.data().version) || 0 : 0) !== expectedVersion)
        throw Error('他の管理者が講習授業を更新しました。最新の時間割を読み直してください。');
      if (
        dates.some(
          (date, i) =>
            !openSnaps[i].exists() &&
            !(examSnaps[i].exists() && examSnaps[i].data().type === 'exam') &&
            (closureSnaps[i].exists() || !!automaticClosure(date)),
        )
      )
        throw Error('対象日に休校日が設定されました。再確認してください。');
      const current = new Map();
      for (let i = 0; i < peerDocs.length; i++) {
        const snap = peerDocs[i],
          now = fresh[i];
        if (!now.exists() || courseEditorKey(now.data()) !== courseEditorKey(snap.data()))
          throw Error('他の管理者が授業予定を変更しました。再読み込みしてからやり直してください。');
        current.set(snap.id, { id: snap.id, ...now.data() });
      }
      const availableByUid = new Map(
        availabilitySnaps.map((snap, i) => [
          affected[i],
          new Set(snap.exists() && Array.isArray(snap.data().slots) ? snap.data().slots : []),
        ]),
      );
      for (const change of changes) {
        if (
          courseEditor.originals.has(change.id) &&
          courseEditorKey(current.get(change.id)) !== courseEditorKey(courseEditor.originals.get(change.id))
        )
          throw Error('移動対象の授業が変更されました。最新の時間割を確認してください。');
        if (change._delete) {
          current.delete(change.id);
          continue;
        }
        const periodIndex = courseEditorPeriod(course, change);
        if (
          periodIndex < 0 ||
          !availableByUid.get(change.teacherUid)?.has(availabilitySlotKey(change.date, periodIndex))
        )
          throw Error('講師の勤務希望が変更されたか、未提出です。最新の希望を確認してください。');
        current.set(change.id, { ...current.get(change.id), ...change });
      }
      // Validate every touched day against *all* currently known peer documents.
      for (const date of dates) {
        const rows = [...current.values()].filter(
          (e) => e.courseId === course.id && e.date === date && e.status !== 'cancelled',
        );
        for (let i = 0; i < rows.length; i++) {
          const e = rows[i];
          if (!course.periods.some((p) => p.start === e.start && p.end === e.end))
            throw Error('登録されたコマと授業時間が一致しません。');
          if (!availableByUid.has(e.teacherUid)) {
            // Availability of unaffected teachers cannot be assumed from this transaction: their existing lesson is unchanged.
          } else if (
            !availableByUid.get(e.teacherUid).has(availabilitySlotKey(e.date, courseEditorPeriod(course, e)))
          ) {
            throw Error('同じ日の担当授業で、勤務希望のないコマが見つかりました。管理者が確認してください。');
          }
          for (let j = 0; j < i; j++) {
            const f = rows[j];
            if (e.start >= f.end || e.end <= f.start) continue;
            if (e.studentId === f.studentId) throw Error('同じ生徒の授業が重複しています。');
          }
          const count = rows.filter(
            (x) => x.teacherUid === e.teacherUid && x.start < e.end && x.end > e.start,
          ).length;
          const limit = courseTeacherLimit(course, e.teacherUid, e.date, courseEditorPeriod(course, e));
          if (count > limit) throw Error(`担当講師が設定上限（${limit}人）を超えています。`);
        }
      }
      const auditGroup = doc(collection(db, 'auditLogs')).id;
      for (const change of changes) {
        const original = courseEditor.originals.get(change.id) || null;
        if (change._delete) {
          tx.delete(doc(db, 'timetableEntries', change.id));
          auditChange(
            { set: (r, d) => tx.set(r, d) },
            `timetableEntries/${change.id}`,
            original,
            null,
            '削除',
            `${prettyDate(change.date)} ${change.studentName || '生徒'}さんの講習授業`,
            auditGroup,
          );
          continue;
        }
        const teacher = state.people.find((p) => p.id === change.teacherUid);
        if (!courseEditor.originals.has(change.id)) {
          const { id, ...entry } = change;
          tx.set(doc(db, 'timetableEntries', change.id), {
            ...entry,
            teacherName: teacher?.name || change.teacherName,
          });
        } else {
          tx.update(doc(db, 'timetableEntries', change.id), {
            date: change.date,
            start: change.start,
            end: change.end,
            teacherUid: change.teacherUid,
            teacherName: teacher?.name || change.teacherName,
          });
        }
        auditChange(
          { set: (r, d) => tx.set(r, d) },
          `timetableEntries/${change.id}`,
          original,
          { ...original, ...change, teacherName: teacher?.name || change.teacherName },
          original ? '変更' : '追加',
          `${prettyDate(change.date)} ${change.start}〜${change.end} ${change.studentName || '生徒'}さんの講習授業`,
          auditGroup,
        );
      }
      tx.set(metaRef, {
        version: expectedVersion + 1,
        updatedBy: state.user.uid,
        updatedAt: serverTimestamp(),
      });
      for (const change of changes) {
        const before = courseEditor.originals.get(change.id) || null;
        const after = change._delete
          ? null
          : {
              ...change,
              teacherName: state.people.find((p) => p.id === change.teacherUid)?.name || change.teacherName,
            };
        const recipients = [...new Set([before?.teacherUid, after?.teacherUid].filter(Boolean))];
        const payload = lessonNoticePayload(before, after, change._delete ? 'delete' : 'save');
        for (const uid of recipients) tx.set(doc(collection(db, 'notifications', uid, 'items')), payload);
      }
    });
    if (await refreshPublishedCourseEditor(course, editor, current)) {
      showMessage.success(`${changes.length}件の講習授業を確定して反映しました。`);
    }
  } catch (error) {
    console.error(error);
    courseEditor.warning = error.message || '反映できませんでした。';
    showMessage('反映できませんでした：' + courseEditor.warning);
  } finally {
    if (current() && courseEditor === editor) {
      editor.busy = false;
      renderCourseEditor();
    }
  }
}
$('editorSave').addEventListener('click', publishCourseEditor);

// Advisory UI guard. Firestore Rules remain the authority if settings change
// after this preflight. No booking-owned record is ever skipped during deletion.
const isBookingOwnedLesson = (lesson) => String(lesson?.id || '').startsWith('b_');
const BOOKING_WRITE_MESSAGE =
  '予約管理対象の授業です。変更・取消は「講習予約管理」で行ってください。伝達事項・生徒削除・復元は運営に確認してください。';
async function canDirectlyWriteLessons(entries, current = sessionGuard()) {
  if (!current()) return false;
  if (entries.some(isBookingOwnedLesson)) {
    showMessage(BOOKING_WRITE_MESSAGE);
    return false;
  }
  for (const courseId of new Set(entries.map((e) => e?.courseId).filter(Boolean))) {
    try {
      const response = (await bookingEditorCall({ action: 'getSettings', courseId })).data;
      if (!current()) return false;
      if (!response || !Object.prototype.hasOwnProperty.call(response, 'settings'))
        throw Error('予約設定の応答を確認できません');
      if (response.serverOwnsTimetable === true || response.settings?.enabled === true) {
        showMessage(BOOKING_WRITE_MESSAGE);
        return false;
      }
    } catch (error) {
      if (current())
        showMessage('予約設定を確認できません。通信状態を確認し、講習予約管理で操作してください。');
      return false;
    }
  }
  return true;
}
function clientRestoreBlocker(records) {
  if (normalAuthority.enabled()) return '全体復元は通常授業APIへ未移行です。';
  if (
    !teacherWorkFeatureEnabled &&
    records.some((r) => /^(teacherWeeklyWork|teacherDateWork)\//.test(r.path))
  )
    return '勤務設定を含むバックアップです。対応機能と権限を準備してから復元してください。';
  if (records.some((r) => /^timetableEntries\/b_/.test(r.path))) return BOOKING_WRITE_MESSAGE;
  const parents = new Map(
    records.filter((r) => /^specialCourses\/[^/]+$/.test(r.path)).map((r) => [r.path.split('/')[1], r.data]),
  );
  if (
    records.some(
      (r) =>
        /^specialCourses\/[^/]+\/teacherAvailability\/[^/]+$/.test(r.path) &&
        parents.get(r.path.split('/')[1])?.archived === true,
    )
  )
    return '非表示の講習の勤務希望を含むため、この画面では全体復元できません。運営に確認してください。';
  return '';
}

function syncBookingManagementShortcut() {
  let link = $('navBookingManagement');
  if (!isAdmin()) {
    link?.remove();
    resetBookingFrame();
    return;
  }
  if (link) return;
  link = document.createElement('button');
  link.type = 'button';
  link.id = 'navBookingManagement';
  link.className = 'nav-tab';
  link.textContent = '講習予約管理';
  link.setAttribute('aria-pressed', 'false');
  link.addEventListener('click', () => nav('bookingManagement'));
  $('navCourses').after(link);
}
const loginFormNode = $('loginForm');
const loginFormParent = loginFormNode.parentElement;

function clearSessionView() {
  closeAllDialogs();
  // Hidden workspaces share the document with the login form. Remove their
  // rendered records and field values when the authenticated session ends.
  for (const id of [
    'welcomeName',
    'identity',
    'noticeCount',
    'dashboardSearchResults',
    'dashboardPeriods',
    'studentResults',
    'teacherStudentResults',
    'countRows',
    'teacherStudentRows',
    'regularRows',
    'legacyRegularNote',
    'withdrawalSummary',
    'deleteStudentSummary',
    'displayDate',
    'lessonList',
    'lessonStudent',
    'lessonTeacher',
    'lessonCoursePeriod',
    'lessonCourseHint',
    'detailTitle',
    'detailDate',
    'detailSubject',
    'detailTeacher',
    'detailGrade',
    'futureDates',
    'memoReadOnly',
    'normalGrid',
    'normalEditorWarning',
    'normalAbsenceTitle',
    'normalAbsenceOptions',
    'normalAbsenceScheduleHint',
    'workTeacher',
    'workWeekInfo',
    'workWeekDays',
    'workDayInfo',
    'workDayPeriods',
    'closureCalendarGrid',
    'closureList',
    'closureSelectedCourse',
    'closureSelectedNote',
    'closureSelectedExamInfo',
    'courseList',
    'coursePeriodRows',
    'deadlineEditCourseLabel',
    'courseDeleteNoticeTitle',
    'courseDeleteNoticeMessage',
    'editorCourse',
    'editorGrid',
    'editorWarning',
    'editorNewStudent',
    'editorNewTeacher',
    'editorNewPeriod',
    'availabilityCourse',
    'availabilityPerson',
    'availabilityGrid',
    'availabilityPeriodOverview',
    'availabilityWeekLabel',
    'availabilityDeadlineInfo',
    'availabilityEditingState',
    'notificationList',
    'officialNoticeList',
    'ownerAnnouncementList',
    'shiftlyNoticeText',
    'ownerAuditList',
    'ownerArchiveList',
    'ownerAuditMessage',
    'maintenanceHistoryList',
    'maintenanceProgress',
  ]) {
    $(id)?.replaceChildren();
  }
  for (const form of document.querySelectorAll('dialog form')) form.reset();
  // The value of a hidden input is also its default, so form.reset() retains it.
  for (const input of document.querySelectorAll('dialog input[type=hidden]')) input.value = '';
  for (const id of [
    'dashboardSearch',
    'studentSearch',
    'teacherStudentSearch',
    'ownerBackupLabel',
    'maintenanceNoticeInput',
    'maintenanceVersionInput',
  ]) {
    $(id).value = '';
  }
  $('dashboardLessonCount').textContent = '—';
  $('dashboardTeacherCount').textContent = '—';
  renderNoticeButton();
}

// Authentication and session lifecycle
function loggedOut() {
  menuScrollHint.stop();
  state.page = '';
  renderBrandVersion('');
  workspaceScroll.reset();
  resetBookingFrame();
  resetRestoreGate();
  if (!loginFormNode.isConnected) {
    loginFormParent.append(loginFormNode);
  }
  authGeneration++;
  resetAuthorityClients();
  if (maintenanceState.unsub) {
    maintenanceState.unsub();
    maintenanceState.unsub = null;
  }
  maintenanceState.loaded = false;
  maintenanceState.readError = false;
  maintenanceState.dataStarted = false;
  maintenanceState.enabled = false;
  maintenanceState.history = [];
  maintenanceState.busy = false;
  $('maintenancePanel').hidden = true;
  Object.assign(auditState, {
    logs: [],
    archives: [],
    loaded: false,
    busy: false,
    snapshotListError: '',
    archiveCursor: null,
    totalBackupCount: null,
  });
  resetSubscriptions();
  state.user = state.profile = null;
  syncBookingManagementShortcut();
  clearAvailabilitySubscriptions();
  resetSessionRecords();
  $('loginPanel').hidden = false;
  $('appPanel').hidden = true;
  $('logout').hidden = true;
  $('notificationButton').hidden = true;
  $('password').value = '';
}
function resetSessionRecords() {
  Object.assign(
    state,
    emptyWorkspaceRecords(),
    emptyTeacherWorkRecords(teacherWorkFeatureEnabled),
    emptySessionRecords(),
  );
  state.activeLesson = null;
  studentEditRecord = studentEditBaseline = null;
  lessonEditRecord = memoEditRecord = null;
  lessonEditBaseline = memoEditBaseline = 'null';
  closureEditBefore = examEditBefore = null;
  pendingWithdrawal = pendingStudentDeletion = null;
  courseEditorCapacity.version++;
  courseEditorCapacity.ready = false;
  courseEditorCapacity.teachers.clear();
  resetCourseEditor();
  resetAvailabilityEditor();
  regularEditor?.reset();
  teacherWorkPage?.reset();
  clearSessionView();
}

async function loggedIn(user) {
  menuScrollHint.reset();
  state.page = '';
  renderBrandVersion('');
  workspaceScroll.reset();
  resetBookingFrame();
  resetRestoreGate();
  const epoch = ++authGeneration;
  const current = () =>
    epoch === authGeneration && auth.currentUser?.uid === user.uid && state.user?.uid === user.uid;
  state.profile = null;
  state.students = [];
  state.people = [];
  $('appPanel').hidden = true;
  $('notificationButton').hidden = true;
  Object.assign(auditState, {
    logs: [],
    archives: [],
    loaded: false,
    busy: false,
    snapshotListError: '',
    archiveCursor: null,
    totalBackupCount: null,
  });
  maintenanceState.busy = false;
  resetAuthorityClients();
  if (maintenanceState.unsub) {
    maintenanceState.unsub();
    maintenanceState.unsub = null;
  }
  resetSubscriptions();
  clearAvailabilitySubscriptions();
  state.user = user;
  resetSessionRecords();
  const profileSnap = await getDoc(doc(db, 'users', user.uid));
  if (!current()) return;
  if (!profileSnap.exists() || !['owner', 'admin', 'employee'].includes(profileSnap.data().role)) {
    throw Object.assign(new Error('利用者登録がありません。'), { code: 'auth/profile-not-registered' });
  }
  if (!current()) return;
  state.profile = profileSnap.data();
  const name = state.profile.name?.trim() || user.email || 'ユーザー';
  $('welcomeName').textContent = `${name}でログイン中`;
  $('identity').textContent = `${name}（${isOwner() ? '運営' : isAdmin() ? '管理者' : '教師'}）`;
  $('welcomeSub').textContent = isAdmin()
    ? '生徒情報と授業の状況をまとめて管理できます。'
    : '今日の授業・全教師の時間割・生徒情報を確認できます。';
  $('availabilityPageTitle').textContent = isAdmin() ? '勤務希望登録・提出状況' : '勤務希望登録';
  $('navOwnerHistory').hidden = !isOwner();
  $('navMaintenanceOwner').hidden = !isOwner();
  $('availabilityPageDescription').textContent = isAdmin()
    ? '各講師の勤務希望と提出状況を確認・修正できます。'
    : '出勤できる日・コマを選択して、締切までに提出してください。';
  loginFormNode.remove();
  loginFormNode.querySelector('#password').value = '';
  $('loginPanel').hidden = true;
  $('appPanel').hidden = false;
  $('logout').hidden = false;
  // Teacher navigation: timetable, student list, school calendar, availability.
  if (isAdmin()) $('navAdminLessons').after($('navClosures'));
  else $('navTeacherStudents').after($('navClosures'));
  $('navOwnerHistory').hidden = !isOwner();
  $('navMaintenanceOwner').hidden = !isOwner();
  $('navDashboard').hidden = !isAdmin();
  $('navCount').hidden = !isAdmin();
  $('navAdminLessons').hidden = !isAdmin();
  $('navTeacherManagement').hidden = !isAdmin() || !teacherWorkFeatureEnabled;
  $('navClosures').hidden = false;
  $('navCourses').hidden = !isAdmin();
  syncBookingManagementShortcut();
  $('navAvailability').hidden = isAdmin();
  $('availabilityBackToCourses').hidden = !isAdmin();
  $('editorBackToCourses').hidden = !isAdmin();
  $('navTeacherLessons').hidden = isAdmin();
  $('navTeacherStudents').hidden = isAdmin();
  $('addLesson').hidden = !isAdmin();
  $('notificationButton').hidden = false;
  $('broadcastForm').hidden = !isOwner();
  $('ownerAnnouncementManagement').hidden = !isOwner();
  renderedAcademicYear = academicYearJST();
  const now = new Date();
  $('broadcastStart').value = localDateTimeInput(now);
  $('broadcastEnd').value = localDateTimeInput(new Date(now.getTime() + 7 * 86400000));
  $('teacherFilterWrap').hidden = isAdmin();
  $('teacherFilter').value = 'mine';
  state.date = todayKey();
  state.scheduleView = 'day';
  document.querySelectorAll('[data-schedule-view]').forEach((button) => {
    const active = button.dataset.scheduleView === 'day';
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  loadDisplaySettings();
  // Workspaces remain hidden until the server-side maintenance state is known.
  $('appPanel').hidden = true;
  maintenanceState.loaded = false;
  maintenanceState.readError = false;
  maintenanceState.dataStarted = false;
  if (maintenanceState.unsub) {
    maintenanceState.unsub();
    maintenanceState.unsub = null;
  }
  if (isOwner() && seasonalAuthority.enabled()) {
    applyMaintenanceState();
    restoreGate.unsub = onSnapshot(
      doc(db, 'systemConfig', 'restoreJob'),
      { includeMetadataChanges: true },
      (snap) => {
        if (!current()) return;
        restoreGate.known = !snap.metadata.fromCache;
        restoreGate.active = snap.exists();
        if (restoreBlocked()) {
          resetSubscriptions();
          clearAvailabilitySubscriptions();
          closeAllDialogs();
          $('restoreJobStatus').textContent = restoreGate.known
            ? '復元処理が進行中です。'
            : 'サーバーの復元状態を確認しています…';
        }
        applyMaintenanceState();
        if (!restoreBlocked() && maintenanceState.loaded && !maintenanceState.dataStarted)
          startBusinessSubscriptions(user);
        if (restoreGate.known && restoreGate.active && !restoreGate.busy) void runRestoreUi(false);
      },
      () => {
        if (!current()) return;
        restoreGate.known = false;
        resetSubscriptions();
        clearAvailabilitySubscriptions();
        applyMaintenanceState();
        $('restoreJobStatus').textContent = '復元状態を確認できません。ページを再読み込みしてください。';
      },
    );
  }
  maintenanceState.unsub = onSnapshot(
    MAINTENANCE_REF,
    (snapshot) => {
      if (!current()) return;
      const data = snapshot.exists() ? snapshot.data() : {};
      maintenanceState.loaded = true;
      maintenanceState.readError = false;
      maintenanceState.enabled = data.enabled === true;
      maintenanceState.message = String(data.message || '');
      maintenanceState.version = String(data.version || '');
      renderBrandVersion(maintenanceState.version.trim() || '26.0');
      maintenanceState.startedAt = data.startedAt || null;
      maintenanceState.updatedAt = data.updatedAt || null;
      $('maintenanceNoticeInput').value = maintenanceState.message;
      $('maintenanceVersionInput').value = maintenanceState.version;
      if (maintenanceState.enabled && !isOwner()) {
        resetAuthorityClients();
        if (maintenanceState.dataStarted) {
          resetSubscriptions();
          clearAvailabilitySubscriptions();
          maintenanceState.dataStarted = false;
        }
        closeAllDialogs();
        Object.assign(state, emptyTeacherWorkRecords(teacherWorkFeatureEnabled));
        teacherWorkPage?.reset();
        regularEditor?.reset();
        Object.assign(state, emptyWorkspaceRecords());
        applyMaintenanceState();
      } else {
        applyMaintenanceState();
        if (!restoreBlocked() && !maintenanceState.dataStarted) startBusinessSubscriptions(user);
      }
    },
    (error) => {
      if (!current()) return;
      console.error('メンテナンス状態を確認できません', error);
      maintenanceState.loaded = false;
      maintenanceState.readError = true;
      resetSubscriptions();
      clearAvailabilitySubscriptions();
      closeAllDialogs();
      resetWorkspaceMessages();
      renderBrandVersion('');
      applyMaintenanceState();
    },
  );
  if (isOwner() && !restoreBlocked()) loadMaintenanceHistory();
}
// Firestore subscriptions
function startBusinessSubscriptions(user) {
  if (!maintenanceState.loaded || maintenanceState.dataStarted || state.user?.uid !== user.uid) return;
  maintenanceState.dataStarted = true;
  const { subscribe } = businessSubscriptions;
  subscribe(
    collection(db, 'schoolStudents'),
    (snap) => {
      state.students = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
      dashboardReady.students = true;
      renderAll();
    },
    (err) => {
      dashboardReady.students = false;
      if (state.page === 'dashboard') renderDashboard();
      trapError(err, '生徒情報を取得できません');
    },
  );
  subscribe(
    collection(db, 'users'),
    (snap) => {
      state.people = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
      dashboardReady.people = true;
      renderAll();
    },
    (err) => {
      dashboardReady.people = false;
      if (state.page === 'dashboard') renderDashboard();
      trapError(err, '教師情報を取得できません');
    },
  );
  if (teacherWorkFeatureEnabled) {
    subscribe(
      collection(db, 'teacherWeeklyWork'),
      (snap) => {
        state.teacherWeeklyWork = Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
        state.teacherWeeklyWorkStatus = 'ready';
        renderAll();
      },
      (err) => {
        state.teacherWeeklyWorkStatus = 'unavailable';
        state.teacherWeeklyWork = {};
        console.warn('通常勤務曜日を確認できません。新規配置を停止します', err);
        renderAll();
      },
    );
    subscribe(
      collection(db, 'teacherDateWork'),
      (snap) => {
        state.teacherDateWork = Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
        state.teacherDateWorkStatus = 'ready';
        renderAll();
      },
      (err) => {
        state.teacherDateWorkStatus = 'unavailable';
        state.teacherDateWork = {};
        console.warn('臨時出勤を確認できません。新規配置を停止します', err);
        renderAll();
      },
    );
  }
  subscribe(
    collection(db, 'timetableEntries'),
    (snap) => {
      state.entries = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
      state.entriesStatus = 'ready';
      renderAll();
    },
    (err) => {
      state.entriesStatus = 'error';
      if (state.page === 'dashboard') renderDashboard();
      trapError(err, '時間割を取得できません');
    },
  );
  subscribe(
    collection(db, 'teacherDayAbsences'),
    (snap) => {
      state.teacherAbsences = Object.fromEntries(snap.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
      state.teacherAbsencesStatus = 'ready';
      renderAll();
    },
    (err) => {
      state.teacherAbsencesStatus = 'error';
      console.error('講師欠席情報を取得できません', err);
      if (isAdmin()) showMessage('コマ別欠席の読込権限がありません。Firestoreルールを設定してください。');
      renderAll();
    },
  );
  subscribe(
    collection(db, 'specialCourses'),
    (snap) => {
      state.courses = snap.docs
        .map((d) => ({ ...d.data(), id: d.id }))
        .filter((c) => Array.isArray(c.periods) && c.startDate && c.endDate)
        .sort((a, b) => a.startDate.localeCompare(b.startDate));
      state.coursesStatus = 'ready';
      subscribeAvailabilityCourses();
      renderAll();
      if ($('lessonFormDialog').open) syncLessonCoursePeriod(lessonById($('lessonId').value));
      if ($('detailDialog').open && state.activeLesson) {
        const lesson = lessonById(state.activeLesson);
        if (lesson) renderUpcomingForLesson(lesson);
      }
    },
    (err) => {
      state.coursesStatus = 'error';
      trapError(err, '講習情報を取得できません');
      renderAll();
    },
  );
  subscribe(
    collection(db, 'schoolClosures'),
    (snap) => {
      state.closures = Object.fromEntries(snap.docs.map((d) => [d.id, { ...d.data(), date: d.id }]));
      state.closuresStatus = 'ready';
      renderAll();
      if ($('detailDialog').open && state.activeLesson) {
        const active = lessonById(state.activeLesson);
        if (active) renderUpcomingForLesson(active);
      }
    },
    (err) => {
      state.closuresStatus = 'error';
      trapError(err, '休校日情報を取得できません');
      renderAll();
    },
  );
  subscribe(
    collection(db, 'schoolOpenDays'),
    (snap) => {
      state.openDays = Object.fromEntries(snap.docs.map((d) => [d.id, { ...d.data(), date: d.id }]));
      state.openDaysStatus = 'ready';
      renderAll();
      if ($('detailDialog').open && state.activeLesson) {
        const active = lessonById(state.activeLesson);
        if (active) renderUpcomingForLesson(active);
      }
    },
    (err) => {
      state.openDaysStatus = 'error';
      trapError(err, '特別開校日情報を取得できません');
      renderAll();
    },
  );
  subscribe(
    collection(db, 'schoolEvents'),
    (snap) => {
      state.examEvents = Object.fromEntries(snap.docs.map((d) => [d.id, { ...d.data(), date: d.id }]));
      state.examStatus = 'ready';
      renderAll();
    },
    (err) => {
      state.examStatus = 'error';
      trapError(err, '模試・テスト予定を取得できません');
      renderAll();
    },
  );
  // Admins and teachers both have their own private notification inbox.
  subscribe(
    collection(db, 'notifications', user.uid, 'items'),
    (snap) => {
      state.notices = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
      renderNoticeButton();
      if ($('notificationDialog').open) renderNotifications();
      if (!snap.metadata.hasPendingWrites) pruneOldNotices();
    },
    (err) => trapError(err, '通知を取得できません'),
  );
  // Official announcements are global. Users may view them, but only the owner
  // may publish or withdraw them. Read markers are private per account.
  subscribe(
    collection(db, 'officialAnnouncements'),
    (snap) => {
      state.officialAnnouncements = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
      renderNoticeButton();
      if ($('notificationDialog').open) {
        renderNotifications();
        markVisibleOfficialRead();
      }
    },
    (err) => trapError(err, '運営のお知らせを取得できません'),
  );
  subscribe(
    doc(db, 'announcementReadStates', user.uid),
    (snap) => {
      const seen = snap.exists() ? snap.data().seenIds : [];
      state.officialSeenIds = new Set(Array.isArray(seen) ? seen : []);
      state.officialSeenReady = true;
      renderNoticeButton();
      if ($('notificationDialog').open) {
        renderNotifications();
        markVisibleOfficialRead();
      }
    },
    (err) => trapError(err, '運営のお知らせの既読情報を取得できません'),
  );
  // Subscription recovery is not a new login. Keep the current workspace.
  if (!state.page) nav(isAdmin() ? 'dashboard' : 'teacherLessons');
}
$('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    await signInWithEmailAndPassword(auth, $('email').value.trim(), $('password').value);
  } catch (e) {
    showMessage('ログインできません。メールアドレスとパスワードを確認してください。');
  } finally {
    button.disabled = false;
  }
});
$('logout').addEventListener('click', () => {
  if (!state.user || $('logoutConfirmDialog').open) return;
  showDialog('logoutConfirmDialog');
});
$('logoutConfirm').addEventListener('click', async () => {
  if (!state.user || $('logoutConfirm').disabled) return;
  if (
    hasWorkspaceDraft() &&
    !confirm(
      '未保存または処理中の変更があります。ログアウトすると入力内容が失われる場合があります。続行しますか？',
    )
  )
    return;
  $('logoutConfirm').disabled = true;
  $('logoutCancel').disabled = true;
  $('logout').disabled = true;
  try {
    closeDialog('logoutConfirmDialog');
    await signOut(auth);
  } catch (e) {
    trapError(e, 'ログアウトに失敗しました');
  } finally {
    $('logoutConfirm').disabled = false;
    $('logoutCancel').disabled = false;
    $('logout').disabled = false;
  }
});
teacherWorkPage = installTeacherWorkPage({
  state,
  $,
  db,
  collection,
  doc,
  runTransaction,
  serverTimestamp,
  auditChange,
  isAdmin,
  isAssignableTeacher,
  showMessage,
  trapError,
  nav,
  prettyDate,
  todayKey,
  CLASS_PERIODS,
  featureEnabled: teacherWorkFeatureEnabled,
  subjectTransport: teacherSubjectTransport,
  normalAuthority: normalEditorCommands,
});
regularEditor = installNormalEditor({
  state,
  $,
  make,
  db,
  collection,
  doc,
  getDocs,
  query,
  where,
  writeBatch,
  serverTimestamp,
  auditChange,
  lessonNoticePayload,
  isAdmin,
  isAssignableTeacher,
  lessonsOnDate,
  courseFor,
  closureFor,
  CLASS_PERIODS,
  todayKey,
  datePlus,
  prettyDate,
  showMessage,
  trapError,
  openLessonForm,
  openCourseEditor,
  nav,
  renderAll,
  normalAuthority: normalEditorCommands,
  teacherWorkReady: teacherWorkDataReady,
  canTeacherWork: (uid, date, period) => teacherWorkPage?.works(uid, date, period) !== false,
});
// The main app's editable date fields share a calendar. Their native controls
// remain available as an accessible fallback; existing change handlers own the data.
installSharedDatePicker({
  ids: [
    'editorDate',
    'normalDate',
    'closureDate',
    'editorNewDate',
    'courseStart',
    'courseEnd',
    'lessonDate',
    'workSpecialDate',
  ],
  today: todayKey,
  allowed: () => Boolean(state.user && !$('appPanel').hidden),
  gate: $('appPanel'),
});
const displayIds = [
  'studentLevel',
  'studentSort',
  'teacherStudentLevel',
  'teacherStudentSort',
  'teacherFilter',
];
function displayKey() {
  return 'shiftly-display-v1:' + state.user.uid + ':' + state.profile.role;
}
function loadDisplaySettings() {
  if (!state.user || !state.profile) return;
  let p = {};
  try {
    p = readDisplayPreferences(window.localStorage, displayKey());
  } catch {}
  for (const id of displayIds) {
    const node = $(id);
    if (node) {
      node.selectedIndex = 0;
      if ([...node.options].some((o) => o.value === p[id])) node.value = p[id];
    }
  }
  for (const id of ['studentSearch', 'teacherStudentSearch', 'dashboardSearch']) $(id).value = '';
  $('includeWithdrawn').checked = false;
  selectScheduleView(['day', 'week', 'month'].includes(p.scheduleView) ? p.scheduleView : 'day');
}
function saveDisplaySettings() {
  if (!state.user || !state.profile) return;
  const p = { scheduleView: state.scheduleView };
  for (const id of displayIds) p[id] = $(id).value;
  try {
    writeDisplayPreferences(window.localStorage, displayKey(), p);
  } catch {}
}
for (const id of displayIds) $(id).addEventListener('change', saveDisplaySettings);
const renderDashboard = installWorkspaceDashboard({
  state,
  directoryReady: dashboardReady,
  $,
  make,
  isAdmin,
  isOwner,
  isAssignableTeacher,
  teacherWorkFeatureEnabled,
  teacherWorkDataReady,
  hasCourseConflict,
  closureFor,
  courseFor,
  visibleLessonsOnDate,
  nav,
  openStudent,
  openScheduleDay,
});

function hasWorkspaceDraft() {
  if (!state.user) return false;
  if (hasOpenDialogDraft()) return true;
  if (
    regularEditor?.hasChanges() ||
    regularEditor?.isBusy() ||
    teacherWorkPage?.hasChanges() ||
    teacherWorkPage?.isBusy()
  )
    return true;
  if (
    courseEditor?.busy ||
    courseEditorChanges().length ||
    availabilityEditor?.busy ||
    availabilityEditor.sourceKey !== availabilitySetKey(availabilityEditor.draft)
  )
    return true;
  try {
    const status = $('bookingFrameHost').firstElementChild?.contentWindow?.shiftlyBookingNavigationStatus?.();
    return Boolean(status?.draft || status?.busy);
  } catch {
    return false;
  }
}
window.addEventListener('beforeunload', (event) => {
  if (!hasWorkspaceDraft()) return;
  event.preventDefault();
  event.returnValue = '';
});
let authRecovery = null;

// Ranking uses the same Firebase app, session and App Check as the workspace.
const rankingCallableNames = resolveRankingCallableNames({
  origin: location.origin,
  environment: document.documentElement.dataset.shiftlyEnvironment,
  projectId: firebaseConfig.projectId,
  databaseId,
});
if (rankingCallableNames) {
  import('./ranking-live.js?v=prod-ui-20261126-inline-metric')
    .then(({ installRankingLive }) => {
      const ranking = installRankingLive({
        trigger: $('rankingButton'),
        dialog: $('rankingDialog'),
        host: $('rankingHost'),
        call: httpsCallable(functions, rankingCallableNames.read),
        callAchievement: httpsCallable(functions, rankingCallableNames.achievement),
        getSession: () => state.user?.uid,
        getRole: () => state.profile?.role,
        getAvailable: () =>
          maintenanceState.loaded &&
          (!maintenanceState.enabled || state.profile?.role === 'owner') &&
          !$('appPanel').hidden &&
          !$('notificationButton').hidden,
        today: todayKey,
      });
      rankingNoticeOpen = (target) =>
        ranking.openAchievement(target, () => closeDialog('notificationDialog'));
      const observer = new MutationObserver(() => {
        ranking.sync();
        if (state.page === 'dashboard') renderDashboard();
      });
      for (const id of ['appPanel', 'notificationButton'])
        observer.observe($(id), { attributes: true, attributeFilter: ['hidden'] });
      const maintenanceLabel = $('maintenanceModeLabel');
      if (maintenanceLabel) observer.observe(maintenanceLabel, { childList: true });
      if (state.page === 'dashboard') renderDashboard();
    })
    .catch(() => console.warn('Ranking UI unavailable'));
}
onAuthStateChanged(auth, (user) => {
  if (!user) {
    const recovery = authRecovery;
    authRecovery = null;
    loggedOut();

    if (recovery) {
      if (recovery.code === 'auth/profile-not-registered') {
        showMessage('利用者登録がありません。管理者に連絡してください。');
      } else {
        trapError(recovery, 'ログイン後の読み込みに失敗しました。再度ログインしてください');
      }
    }
    return;
  }

  authRecovery = null;
  const task = loggedIn(user);
  const epoch = authGeneration;

  task.catch(async (e) => {
    if (epoch !== authGeneration || auth.currentUser?.uid !== user.uid) return;

    authRecovery = e;
    $('appPanel').hidden = true;
    $('loginPanel').hidden = true;
    $('logout').hidden = true;
    $('notificationButton').hidden = true;

    try {
      await signOut(auth);
    } catch (err) {
      if (authRecovery !== e || auth.currentUser?.uid !== user.uid) return;
      authRecovery = null;
      loggedOut();
      trapError(err, 'ログアウトに失敗しました。ページを再読み込みしてください');
    }
  });
});
