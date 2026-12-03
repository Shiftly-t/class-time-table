const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fixtureUrl, openPage } = require('./harness.cjs');

const projectId = 'shiftly-t-test';
const authDomain = `${projectId}.firebaseapp.com`;
const databaseId = 'shiftly-qa-v1';
const region = 'asia-northeast1';
const origin = `https://${projectId}.web.app`;
const publicConfig = {
  projectId,
  authDomain,
  apiKey: 'AIza' + 'A'.repeat(35),
  appId: '1:1234567890:web:0123abcd',
  messagingSenderId: '1234567890',
};

function stageQaBuild(context) {
  const repository = path.resolve(__dirname, '../..');
  const inputs = fs.mkdtempSync(path.join(os.tmpdir(), 'shiftly-qa-browser-'));
  context.after(() => fs.rmSync(inputs, { recursive: true, force: true }));
  const config = path.join(inputs, 'web.json');
  const siteKey = path.join(inputs, 'app-check-key');
  const out = path.join(inputs, 'build');
  fs.writeFileSync(config, JSON.stringify(publicConfig));
  fs.writeFileSync(siteKey, 'fixture-qa-app-check-key');
  execFileSync(
    process.execPath,
    ['tools/stage-qa-hosting.mjs', '--config', config, '--site-key-file', siteKey, '--out', out],
    { cwd: repository, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return path.join(out, 'public');
}

async function assertQaConnections(page, { staff, callableNames, requests }) {
  const observed = await page.evaluate(async (url) => {
    const { fixture } = await import(url);
    return {
      connections: fixture.connectionLog,
      requests: fixture.callLog.map(({ name, request }) => [name, request.action ?? request.kind]),
      directWrites: fixture.directWrites.length,
    };
  }, fixtureUrl);

  assert.deepEqual(
    observed.connections.filter(({ method }) => method === 'initializeApp'),
    [{ method: 'initializeApp', projectId, authDomain }],
  );
  assert.deepEqual(
    observed.connections.filter(({ method }) => method === 'initializeAppCheck'),
    [{ method: 'initializeAppCheck', projectId }],
  );
  assert.deepEqual(
    observed.connections.filter(({ method }) => method === 'getAuth'),
    staff ? [{ method: 'getAuth', projectId }] : [],
  );
  assert.deepEqual(
    observed.connections.filter(({ method }) => method === 'getFirestore'),
    staff ? [{ method: 'getFirestore', projectId, databaseId }] : [],
  );
  assert.deepEqual(
    observed.connections
      .filter(({ method }) => method === 'httpsCallable')
      .sort((a, b) => a.name.localeCompare(b.name)),
    [...callableNames]
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({
        method: 'httpsCallable',
        projectId,
        region,
        name,
      })),
  );
  assert.deepEqual(observed.requests, requests);
  assert.equal(observed.directWrites, 0);
}

async function verifyProvisionalReception(browser, server, virtualSite) {
  const { page, close } = await openPage(browser, server, { viewport: { width: 390, height: 844 } }, virtualSite);
  try {
    await page.goto(`${origin}/course-booking-admin.html`);
    await page.getByRole('heading', { name: 'ログインが必要です' }).waitFor();
    const courseId = 'fixture-provisional';
    const slotId = courseId + '__2026-11-12__0';
    const closedId = courseId + '__2026-11-12__1';
    await page.evaluate(async ({ url, courseId, slotId, closedId }) => {
      const { fixture, getAuth } = await import(url);
      fixture.setRecords({
        'users/flag-off': { role: 'admin', name: '試験管理者' },
        'users/admin': { role: 'admin', name: '試験管理者' },
        'users/owner': { role: 'owner', name: '試験運営' },
        'users/read-only': { role: 'admin', name: '試験管理者' },
        'users/teacher': { role: 'employee', name: '試験講師' },
      });
      const periods = [{ start: '17:30', end: '18:25' }, { start: '18:30', end: '19:25' }];
      const course = { id: courseId, name: '試験講習', startDate: '2026-11-12', endDate: '2026-11-12', periods };
      const slots = [slotId, closedId].map((id, index) => ({
        id, date: '2026-11-12', ...periods[index], remaining: index === 0 ? 4 : 0,
        capacity: index === 0 ? 4 : 0, disabled: index === 1, requests: [],
      }));
      let threshold = null;
      let override = null;
      let revision = 12;
      fixture.handleCallable('qaBookingAdminApi', (request) => {
        switch (request.action) {
          case 'courses':
            return { courses: [course] };
          case 'getSettings':
            return { course, settings: { enabled: true, bookingMode: 'flexible', dynamicDemandControl: true } };
          case 'roster':
            return { rows: [] };
          case 'teachers':
            return { teachers: [] };
          case 'slotDemand':
            return { slots };
          case 'capabilities':
            return {
              protocolVersion: 2,
              provisionalReceptionEnabled: getAuth({ projectId: 'shiftly-t-test' }).currentUser?.uid !== 'flag-off',
            };
          case 'provisionalReceptionViewCandidate': {
            if (request.requestId !== undefined || request.courseId !== courseId) throw Error('Unexpected provisional view request');
            const current = revision === 12;
            return {
              protocolVersion: 2, courseId, dynamicDemandControl: true,
              editable: getAuth({ projectId: 'shiftly-t-test' }).currentUser?.uid !== 'read-only',
              threshold, sourceRevision: revision,
              provisionalState: current ? 'current' : 'stale',
              provisional: current ? {
                computedAtMs: Date.UTC(2026, 10, 12), summary: { desired: 3, assigned: 3, missing: 0 },
                score: { regularMatches: 2, regularEvaluated: 3 },
                workload: { newTeacherDays: 1, extraSpanMinutes: 55, netGapPeriods: -1 },
              } : null,
              slots: [
                { id: slotId, override, assigned: current ? 3 : null, reason: current ? 'balance' : null, disabled: false },
                { id: closedId, override: null, assigned: current ? 0 : null, reason: 'closed', disabled: true },
              ],
            };
          }
          case 'provisionalReceptionSlotCandidate':
          case 'provisionalReceptionPolicyCandidate': {
            if (request.expectedSourceRevision !== revision || typeof request.requestId !== 'string' ||
                request.courseId !== courseId) throw Error('Unexpected provisional mutation request');
            revision++;
            const receipt = { protocolVersion: 2, status: 'PROVISIONAL_RECEPTION_UPDATED', ok: true,
              courseId, action: request.action, requestId: request.requestId, sourceRevision: revision };
            if (request.action === 'provisionalReceptionSlotCandidate') {
              if (request.slotId !== slotId) throw Error('Unexpected slot mutation target');
              override = request.override;
              return { ...receipt, slotId, override };
            }
            threshold = request.threshold;
            return { ...receipt, threshold };
          }
          default:
            throw Error('Unexpected provisional flow action');
        }
      });
      fixture.setUser('flag-off');
    }, { url: fixtureUrl, courseId, slotId, closedId });

    await page.getByRole('button', { name: '定員・空き枠', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '受付を停止' }).count(), 0);
    const before = await page.evaluate(async (url) => (await import(url)).fixture.callLog, fixtureUrl);
    assert.equal(before.some(({ request }) => request.action.startsWith('provisional')), false);

    await page.evaluate(async (url) => (await import(url)).fixture.setUser('admin'), fixtureUrl);
    await page.getByRole('heading', { name: '仮配置の状況' }).waitFor();
    await page.getByText('67%（2/3）', { exact: true }).waitFor();
    for (const [width, height] of [[390, 844], [1024, 1366], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: '定員・空き枠', exact: true }).click();
    await page.getByText('動的受付停止中', { exact: false }).waitFor();
    const active = page.locator('.noticebox').filter({ hasText: '17:30〜18:25' });
    const closed = page.locator('.noticebox').filter({ hasText: '18:30〜19:25' });
    assert.equal(await closed.getByRole('button', { name: '受付を再開' }).isDisabled(), true);
    const confirmSaved = async () => {
      await page.getByRole('heading', { name: '保存が完了しました' }).waitFor();
      await page.getByRole('button', { name: 'OK', exact: true }).click();
    };
    await active.getByRole('button', { name: '受付を停止' }).click();
    await confirmSaved();
    await active.getByText('手動で受付停止中', { exact: false }).waitFor();
    assert.equal(await page.getByText('仮配置 3名', { exact: false }).count(), 0);
    await active.getByRole('button', { name: '受付を再開' }).click();
    await confirmSaved();
    await active.getByText('手動で受付再開済み', { exact: false }).waitFor();
    await active.getByRole('button', { name: '手動設定を解除' }).click();
    await confirmSaved();
    assert.equal(await active.getByRole('button', { name: '手動設定を解除' }).count(), 0);

    await page.evaluate(async (url) => (await import(url)).fixture.setUser('owner'), fixtureUrl);
    await page.getByRole('heading', { name: '仮配置の状況' }).waitFor();
    await page.getByRole('button', { name: '受付管理', exact: true }).click();
    await page.getByRole('spinbutton', { name: '追加開放基準（%）' }).fill('90');
    await page.getByRole('button', { name: '基準を保存' }).click();
    await confirmSaved();
    await page.getByText('現在の追加開放基準 90%', { exact: true }).waitFor();
    await page.getByRole('button', { name: '設定を解除して85%に戻す' }).click();
    await confirmSaved();
    await page.getByText('現在の追加開放基準 85%（既定値）', { exact: true }).waitFor();

    const changes = await page.evaluate(async (url) => {
      const { fixture } = await import(url);
      return {
        direct: fixture.directWrites.length,
        requests: fixture.callLog.map(({ request }) => request).filter(({ requestId }) => requestId),
      };
    }, fixtureUrl);
    assert.equal(changes.direct, 0);
    assert.deepEqual(changes.requests.map((request) => [
      request.expectedSourceRevision, request.slotId, request.override, request.threshold,
    ]), [[12, slotId, 'closed', undefined], [13, slotId, 'open', undefined], [14, slotId, null, undefined],
      [15, undefined, undefined, 90], [16, undefined, undefined, null]]);

    await page.evaluate(async (url) => (await import(url)).fixture.setUser('read-only'), fixtureUrl);
    await page.getByRole('heading', { name: '仮配置の状況' }).waitFor();
    await page.getByRole('button', { name: '定員・空き枠', exact: true }).click();
    assert.equal(await active.getByRole('button', { name: '受付を停止' }).isDisabled(), true);
    await page.getByRole('button', { name: '受付管理', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '基準を保存' }).isDisabled(), true);

    await page.evaluate(async (url) => (await import(url)).fixture.setUser('teacher'), fixtureUrl);
    await page.getByRole('heading', { name: '管理者のみ利用できます' }).waitFor();
    assert.equal(await page.getByRole('heading', { name: '動的受付の制御強度' }).count(), 0);
  } finally {
    await close();
  }
}

async function qaHosting(browser, server, context) {
  const virtualSite = { origin, assetRoot: stageQaBuild(context) };
  const { page, close } = await openPage(
    browser,
    server,
    { viewport: { width: 1200, height: 900 } },
    virtualSite,
  );
  try {
    await page.goto(origin);
    await page.locator('#loginForm').waitFor();
    assert.equal(await page.locator('#rankingButton').isHidden(), true);
    await page.evaluate(async (url) => {
      const { fixture } = await import(url);
      fixture.setRecords({
        'users/teacher': { role: 'employee', name: '試験講師' },
        'systemConfig/maintenance': { enabled: false },
      });
      fixture.handleCallable('qaRankingReadApi', ({ kind }) => {
        if (kind !== 'month') throw new Error('Unexpected QA ranking query');
        return {
          period: '2026年11月',
          coverage: { complete: false, recorded: 10, expected: 11 },
          rows: [],
        };
      });
      fixture.handleCallable('qaRankingAchievementApi', ({ action }) => {
        if (action !== 'listHistory') throw new Error('Unexpected QA achievement action');
        return { history: [], nextCursor: null };
      });
    }, fixtureUrl);
    await page.locator('#email').fill('teacher@example.invalid');
    await page.locator('#password').fill('browser-test-only');
    await page.locator('#loginForm button[type=submit]').click();
    await page.locator('#appPanel').waitFor();
    await page.locator('#rankingButton').click();
    const ranking = page.locator('#rankingDialog');
    await ranking.getByText('未確定の日付があります。確定済み 10 / 11 日', { exact: true }).waitFor();
    await ranking.getByRole('button', { name: '表彰履歴', exact: true }).click();
    await page.waitForFunction(async (url) => {
      const { fixture } = await import(url);
      return fixture.callLog.some(({ name }) => name === 'qaRankingAchievementApi');
    }, fixtureUrl);
    assert.equal(await ranking.getByRole('button', { name: 'バッジ管理' }).count(), 0);
    await assertQaConnections(page, {
      staff: true,
      callableNames: [
        'qaBookingAdminApi',
        'qaNormalAuthorityApi',
        'qaSeasonalAuthorityApi',
        'qaRankingReadApi',
        'qaRankingAchievementApi',
      ],
      requests: [
        ['qaRankingReadApi', 'month'],
        ['qaRankingAchievementApi', 'listHistory'],
      ],
    });

    await page.goto(`${origin}/course-booking-admin.html`);
    await page.getByRole('heading', { name: 'ログインが必要です' }).waitFor();
    await page.evaluate(async (url) => {
      const { fixture } = await import(url);
      fixture.setRecords({
        'users/admin': { role: 'admin', name: '試験管理者' },
        'users/teacher': { role: 'employee', name: '試験講師' },
      });
      fixture.handleCallable('qaBookingAdminApi', ({ action }) => {
        if (action !== 'courses') throw new Error('Unexpected QA admin booking action');
        return { courses: [] };
      });
      fixture.setUser('teacher');
    }, fixtureUrl);
    await page.getByRole('heading', { name: '管理者のみ利用できます' }).waitFor();
    await assertQaConnections(page, { staff: true, callableNames: ['qaBookingAdminApi'], requests: [] });
    await page.evaluate(async (url) => (await import(url)).fixture.setUser('admin'), fixtureUrl);
    await page.getByRole('heading', { name: '講習が登録されていません' }).waitFor();
    await assertQaConnections(page, {
      staff: true,
      callableNames: ['qaBookingAdminApi'],
      requests: [['qaBookingAdminApi', 'courses']],
    });

    const qr = new URLSearchParams({ c: 'qa-fixture-course', s: 'qa-fixture-student', t: 'x'.repeat(42) });
    await page.goto(`${origin}/course-booking.html#${qr}`);
    await page.locator('#nameInput').waitFor();
    await page.evaluate(async (url) => {
      const { fixture } = await import(url);
      fixture.handleCallable('qaBookingPublicApi', ({ action }) => {
        if (action !== 'view') throw new Error('Unexpected QA public booking action');
        return {
          phase: 'open',
          course: { name: '試験講習', startDate: '2026-11-12', endDate: '2026-11-12', periods: [] },
          booking: { status: 'unanswered' },
          slots: [],
        };
      });
    }, fixtureUrl);
    await page.locator('#nameInput').fill('試験生徒');
    await page.locator('#nameForm button').click();
    await page.locator('[data-act="join"]').waitFor();
    await assertQaConnections(page, {
      staff: false,
      callableNames: ['qaBookingPublicApi'],
      requests: [['qaBookingPublicApi', 'view']],
    });
  } finally {
    await close();
  }
  await verifyProvisionalReception(browser, server, virtualSite);
}

module.exports = { qaHosting };
