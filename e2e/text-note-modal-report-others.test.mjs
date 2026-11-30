// #4722: the sign-note modal lists other people's notes, each with a Report.
// Opens the modal directly with stubbed callbacks (the real sign hint needs
// camera movement). Covers: the list shows only when onReport is given, a
// report calls back once and the button reads Reported and stays disabled, a
// refused report shows its message in the modal and the button works again,
// and the list is gone the next time the modal opens without others.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'Note Report Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(500);

await page.evaluate(() => {
  window.__reports = [];
  window.__failOnce = true;
  window.__openTextNoteModal({
    title: 'Leave a note on this sign',
    others: [{ postId: 'p1', label: 'Fern', text: 'Hello there' }, { postId: 'p2', label: 'Moss', text: 'Rude words' }],
    onReport: async (o, reason) => {
      if (o.postId === 'p1') window.__reasonForP1 = reason;
      if (o.postId === 'p2' && window.__failOnce) { window.__failOnce = false; throw new Error('Too many reports. Try again later.'); }
      window.__reports.push(o.postId);
    },
    onSubmit: async () => {},
  });
});
await page.waitForSelector('#note-modal.visible', { timeout: 5000 });
const shown = await page.$$eval('#note-modal-others li', (lis) => lis.map((li) => li.textContent));
const buttons = page.locator('#note-modal-others button');
const reportTargetBox = await buttons.first().boundingBox();
// #4769: Report asks for an optional reason first, in the in-app modal; this answers it.
const answerReason = async (text = '') => {
  await page.waitForSelector('#report-reason-modal.visible', { timeout: 5000 });
  if (text) await page.fill('#report-reason-input', text);
  await page.click('#report-reason-submit-btn');
};
await buttons.nth(1).click();
await answerReason();
await page.waitForFunction(() => document.getElementById('note-modal-status').textContent.includes('Too many reports'), null, { timeout: 5000 });
const retryEnabled = await buttons.nth(1).isEnabled();
await buttons.nth(1).click();
await answerReason();
await page.waitForFunction(() => window.__reports.includes('p2'), null, { timeout: 5000 });
await buttons.nth(0).click();
await answerReason('Spam');
await page.waitForFunction(() => window.__reports.length === 2, null, { timeout: 5000 });
const labels = await page.$$eval('#note-modal-others button', (bs) => bs.map((b) => `${b.textContent}:${b.disabled}`));
const reasonForP1 = await page.evaluate(() => window.__reasonForP1);
await page.click('#note-modal-cancel-btn');
// #4768: the calendar's own wording for the same list.
await page.evaluate(() => {
  window.__openTextNoteModal({
    title: 'Add an event', othersLabel: 'Other events on this calendar', reportNoun: 'event',
    others: [{ postId: 'e1', label: 'Fern', text: 'Market' }], onReport: async () => {}, onSubmit: async () => {},
  });
});
await page.waitForSelector('#note-modal.visible', { timeout: 5000 });
const calendarWords = await page.evaluate(() => [
  document.getElementById('note-modal-others').getAttribute('aria-label'),
  document.querySelector('#note-modal-others button').getAttribute('aria-label'),
]);
await page.click('#note-modal-cancel-btn');
// #4907: someone who cannot post here (a visitor to another builder's calendar) gets the list to read and Report, with no
// field to write in and nothing to post; an empty list says so; and the next ordinary opening has its field back.
const readOnlyState = async () => page.evaluate(() => ({
  title: document.getElementById('note-modal-title').textContent,
  fieldShown: document.getElementById('note-modal-text-label').offsetParent !== null,
  postShown: document.getElementById('note-modal-save-btn').offsetParent !== null,
  cancelLabel: document.getElementById('note-modal-cancel-btn').textContent,
  list: [...document.querySelectorAll('#note-modal-others li')].map((li) => li.textContent),
  focusedId: document.activeElement?.id,
}));
await page.evaluate(() => {
  window.__openTextNoteModal({
    title: 'Events on this calendar', readOnly: true, readOnlyEmptyText: 'No events on this calendar yet.',
    others: [{ postId: 'e1', label: 'Fern', text: 'Market' }], onReport: async () => {},
  });
});
await page.waitForSelector('#note-modal.visible', { timeout: 5000 });
const readOnlyWithEvents = await readOnlyState();
await page.click('#note-modal-cancel-btn');
await page.evaluate(() => { window.__openTextNoteModal({ title: 'Events on this calendar', readOnly: true, readOnlyEmptyText: 'No events on this calendar yet.', others: [], onReport: async () => {} }); });
await page.waitForSelector('#note-modal.visible', { timeout: 5000 });
const readOnlyEmpty = await readOnlyState();
await page.click('#note-modal-cancel-btn');
await page.evaluate(() => { window.__openTextNoteModal({ title: 'Add an event', onSubmit: async () => {} }); });
await page.waitForSelector('#note-modal.visible', { timeout: 5000 });
const afterReadOnly = await readOnlyState();
await page.click('#note-modal-cancel-btn');
const readOnlyOk = !readOnlyWithEvents.fieldShown && !readOnlyWithEvents.postShown && readOnlyWithEvents.cancelLabel === 'Close'
  && readOnlyWithEvents.list.length === 1 && readOnlyWithEvents.list[0].startsWith('Fern: Market') && readOnlyWithEvents.focusedId === 'note-modal-close-btn'
  && readOnlyEmpty.list.length === 1 && readOnlyEmpty.list[0] === 'No events on this calendar yet.'
  && afterReadOnly.fieldShown && afterReadOnly.postShown && afterReadOnly.cancelLabel === 'Cancel' && afterReadOnly.list.length === 0;
await page.evaluate(() => { window.__openTextNoteModal({ title: 'Leave a note on this sign', onSubmit: async () => {} }); });
await page.waitForSelector('#note-modal.visible', { timeout: 5000 });
const hiddenWithout = await page.$eval('#note-modal-others', (el) => el.hidden);
console.log({ readOnlyOk, readOnlyWithEvents, readOnlyEmpty, afterReadOnly, reasonForP1, calendarWords, shown, retryEnabled, labels, hiddenWithout });
const pass = readOnlyOk && calendarWords[0] === 'Other events on this calendar' && calendarWords[1] === 'Report the event by Fern' && shown.length === 2 && reportTargetBox.height >= 44 && reportTargetBox.width >= 44 && shown[0].startsWith('Fern: Hello there') && retryEnabled && reasonForP1 === 'Spam' &&
  labels.every((l) => l === 'Reported:true') && hiddenWithout && errors.length === 0;
await finish(browser, { pass, label: '#4722: other notes on a sign can be reported from the note modal', errors });
