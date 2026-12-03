const assert = require('node:assert/strict');

const courseId = 'test-course';
const slotId = courseId + '__2026-11-12__0';
const period = { start: '17:30', end: '18:25' };
const course = {
  name: '試験用講習',
  startDate: '2026-11-12',
  endDate: '2026-11-12',
  periods: [period],
};
const slot = { ...period, id: slotId, date: course.startDate };
const openView = {
  phase: 'open',
  course,
  booking: { status: 'unanswered' },
  slots: [{ ...slot, remaining: 2 }],
};
const submittedView = {
  ...openView,
  booking: { status: 'submitted', confirmedCount: 0, wishes: [slotId], published: [], changes: [] },
};
const invalidMessage =
  '予約情報を確認できませんでした。再読み込みしても解決しない場合は教室へお問い合わせください。';

async function loadView(page, server, fixtureUrl, scenario, views) {
  const credentials = new URLSearchParams({ c: courseId, s: 'student-fixture', t: 'x'.repeat(42) });
  await page.goto(`${server.origin}/course-booking.html?fixture=${scenario}#${credentials}`);
  await page.locator('#nameInput').waitFor();
  await page.evaluate(
    async ({ fixtureUrl, views }) => {
      const { fixture } = await import(fixtureUrl);
      fixture.handleCallable('bookingPublicApi', ({ action }) => {
        if (action === 'view' && views.length) return views.shift();
        if (action === 'submit') return { ok: true };
        throw new Error(`Unexpected public booking action: ${action}`);
      });
    },
    { fixtureUrl, views },
  );
  await page.locator('#nameInput').fill('試験用生徒');
  await page.locator('#nameForm button').click();
}

async function requests(page, fixtureUrl) {
  const { actions, directWrites } = await page.evaluate(async (url) => {
    const { fixture } = await import(url);
    return {
      actions: fixture.callLog.map((entry) => entry.request.action),
      directWrites: fixture.directWrites.length,
    };
  }, fixtureUrl);
  assert.equal(directWrites, 0, 'Public booking bypassed the Callable');
  return actions;
}

async function publicBookingResponseChecks(page, server, fixtureUrl) {
  // 開始前の応答は空き枠数や提出後の情報を省略できる。
  await loadView(page, server, fixtureUrl, 'before', [
    {
      phase: 'before',
      openingAt: '2026-11-12T04:00:00Z',
      course,
      booking: { status: 'unanswered' },
      slots: [{ ...period, date: course.startDate }],
    },
  ]);
  await page.getByText('受付開始前', { exact: true }).waitFor();
  await page.getByText('17:30〜18:25', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-slot]').count(), 0);
  assert.equal(await page.getByText(/残り.*枠/).count(), 0);
  assert.deepEqual(await requests(page, fixtureUrl), ['view']);

  await loadView(page, server, fixtureUrl, 'omitted-capacity', [{ ...openView, slots: [slot] }]);
  await page.locator('[data-act="join"]').click();
  const unavailable = page.locator('[data-slot]');
  assert.equal(await unavailable.isDisabled(), true);
  assert.match(await unavailable.innerText(), /満席/);
  assert.deepEqual(await requests(page, fixtureUrl), ['view']);

  await loadView(page, server, fixtureUrl, 'invalid', [
    { ...openView, slots: [{ ...slot, remaining: '2' }] },
  ]);
  await page.locator('#bookingNoticeText').getByText(invalidMessage, { exact: true }).waitFor();
  await page.locator('#bookingNoticeClose').click();
  await page.locator('#nameInput').waitFor();
  assert.equal(await page.locator('[data-act="join"]').count(), 0);
  assert.deepEqual(await requests(page, fixtureUrl), ['view']);

  // 新規選択から除外された日でも、公開済み授業はカレンダーに残る。
  await loadView(page, server, fixtureUrl, 'closed', [
    {
      phase: 'closed',
      course,
      booking: {
        status: 'submitted',
        confirmedCount: 2,
        wishes: [slotId],
        published: [{ slotId, subject: '数学' }],
        changes: [{ id: 'change', from: slotId, to: slotId }],
      },
    },
  ]);
  const published = page.getByRole('listitem').filter({ hasText: '教科：数学' });
  await published.getByText('2026年11月12日（木） 17:30〜18:25', { exact: true }).waitFor();
  assert.match(await published.innerText(), /教科：数学$/);
  await page.getByRole('heading', { name: '授業変更のお知らせ' }).waitFor();
  await page.locator('[data-act="showCalendar"]').click();
  await page.getByText('17:30', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-act="edit"]').count(), 0);
  assert.deepEqual(await requests(page, fixtureUrl), ['view']);

  // 確定後の表示取得に失敗しても、同じ操作を再送しない。
  await loadView(page, server, fixtureUrl, 'refresh', [
    openView,
    { ...submittedView, booking: { ...submittedView.booking, confirmedCount: '0' } },
    submittedView,
  ]);
  await page.locator('[data-act="join"]').click();
  await page.getByText('残り2枠', { exact: true }).waitFor();
  await page.locator('[data-slot]').click();
  await page.locator('[data-act="review"]').click();
  await page.locator('[data-act="submit"]').click();
  await page
    .locator('#bookingNoticeText')
    .getByText(/保存は完了しましたが、最新表示を取得できませんでした/)
    .waitFor();
  await page.locator('#bookingNoticeClose').click();
  assert.deepEqual(await requests(page, fixtureUrl), ['view', 'submit', 'view']);
  await page.locator('[data-act="submit"]').click();
  await page.getByText('希望提出済み', { exact: true }).waitFor();
  assert.deepEqual(await requests(page, fixtureUrl), ['view', 'submit', 'view', 'view']);
  await page.locator('[data-act="edit"]').click();
  assert.equal(await page.locator('[data-slot]').getAttribute('aria-pressed'), 'true');

  // Flexible mode uses separate candidate and desired counts, not legacy reservation writes.
  const credentials = new URLSearchParams({ c: courseId, s: 'student-fixture', t: 'x'.repeat(42) });
  await page.goto(`${server.origin}/course-booking.html?fixture=flexible#${credentials}`);
  await page.locator('#nameInput').waitFor();
  const second = courseId + '__2026-11-12__1';
  const third = courseId + '__2026-11-12__2';
  await page.evaluate(async ({ fixtureUrl, view, second, third }) => {
    const { fixture } = await import(fixtureUrl);
    let p = { status: 'unanswered', revision: 0, candidateSlotIds: [], desiredCount: 0, remarks: '' };
    fixture.handleCallable('bookingPublicApi', (request) => {
      const { action } = request;
      if (action === 'view') return view;
      if (action === 'preferenceView') return { mode: 'flexible', preference: p };
      if (['preferenceSubmit','preferenceChange','preferenceDecline'].includes(action)) {
        if (p.revision !== 0 || action==='preferenceChange' || request.expectedRevision !== p.revision || !request.requestId) throw Error('Invalid revision or receipt');
        const declined = action === 'preferenceDecline';
        p = { status: declined ? 'declined' : 'submitted', revision: p.revision + 1,
          candidateSlotIds: declined ? [] : request.candidateSlotIds,
          desiredCount: declined ? 0 : request.desiredCount, remarks: declined ? '' : request.remarks.trim() };
        return { mode: 'flexible', preference: p };
      }
      throw Error('Unexpected action: ' + action);
    });
  }, { fixtureUrl, second, third, view: { ...openView, bookingMode: 'flexible',
    course: { ...course, id: courseId, periods: [period, { start:'18:30', end:'19:25' }, { start:'19:30', end:'20:25' }] },
    slots: [{ ...slot, remaining: 2 }, { ...slot, id: second, start:'18:30',end:'19:25',remaining: 2 },
      { ...slot, id: third,start:'19:30',end:'20:25',remaining: 0 }] } });
  await page.locator('#nameInput').fill('試験用生徒');
  await page.locator('#nameForm button').click();
  await page.locator('[data-act="join"]').click();
  assert.equal(await page.locator('[data-slot="'+third+'"]').isDisabled(), true);
  await page.locator('[data-slot="'+slotId+'"]').click();
  await page.locator('[data-slot="'+second+'"]').click();
  await page.locator('#desiredCount').fill('3');
  assert.equal(await page.locator('[data-act="review"]').isDisabled(), true);
  await page.locator('#desiredCount').fill('1');
  await page.locator('#remarks').fill('試験用備考');
  await page.locator('[data-act="review"]').click();
  await page.getByRole('heading', { name: '申し込み内容の最終確認' }).waitFor();
  assert.match(await page.locator('#root').textContent(), /受講可能日時：2候補/);
  assert.match(await page.locator('#root').textContent(), /希望受講コマ数：1コマ/);
  await page.locator('[data-act="submit"]').click();
  const prompt=page.locator('#finalResponseConfirmation');
  await prompt.waitFor({state:'visible'});
  assert.match(await prompt.textContent(), /校舎へ直接ご連絡いただく必要/);
  assert.deepEqual(await requests(page,fixtureUrl),['view','preferenceView']);
  await prompt.getByRole('button',{name:'戻る',exact:true}).click();
  await prompt.waitFor({state:'detached'});
  assert.match(await page.locator('#root').textContent(), /希望受講コマ数：1コマ/);
  assert.match(await page.locator('#root').textContent(), /試験用備考/);
  assert.deepEqual(await requests(page,fixtureUrl),['view','preferenceView']);
  await page.locator('[data-act="submit"]').click();
  await prompt.waitFor({state:'visible'});
  await page.keyboard.press('Escape');
  await prompt.waitFor({state:'detached'});
  assert.deepEqual(await requests(page,fixtureUrl),['view','preferenceView']);
  await page.locator('[data-act="submit"]').click();
  await prompt.getByRole('button',{name:'提出を確定する',exact:true}).click();
  await page.locator('#bookingNoticeClose').click();
  await page.getByText('申し込み提出済み', { exact: true }).waitFor();
  await page.getByRole('heading',{name:'授業日程はまだ確定していません'}).waitFor();
  await page.getByRole('heading',{name:'QRコードは大切に保管してください'}).waitFor();
  assert.match(await page.locator('.flexible-pending-notice').textContent(), /確定・公開しましたら、このQRコードから時間割/);
  assert.match(await page.locator('.flexible-pending-notice').textContent(), /定期的にご確認ください/);
  assert.match(await page.locator('.flexible-qr-notice').textContent(), /講習が終了するまで/);
  assert.equal(await page.getByRole('heading',{name:'公開済みの授業日程'}).count(),0);
  assert.match(await page.locator('#root').textContent(), /提出後はオンラインで変更できません/);
  assert.match(await page.locator('#root').textContent(), /校舎へ直接ご連絡ください/);
  for(const action of ['edit','join','declineReview','submit','decline'])assert.equal(await page.locator('[data-act="'+action+'"]').count(),0);
  assert.deepEqual(await requests(page, fixtureUrl), ['view','preferenceView',
    'preferenceSubmit','view','preferenceView']);

}

module.exports = { publicBookingResponseChecks };
