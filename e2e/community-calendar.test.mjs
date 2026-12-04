// Community calendar (docs/SPEC.md §6: "Community calendar reuses the
// identical pattern [as community signs], builder-authored") — structurally
// a near-twin of community signs (e2e/community-signs.test.mjs), but unlike
// signs' anonymous shopper-authored posts, only the hosting landlet's own
// builder may post an event (rendered in-world, since #5026, written on a face of the calendar item in
// Shop mode, via the same sign surface (src/shop/signSurface.js) and updateCalendarFade fade
// signs use — not covered here for the same reason: real camera movement
// and native browser dialogs are exercised manually instead, documented in
// docs/API.md). This test covers the pieces that ARE reliably automatable:
// the build-mode toggle-then-manage button, the Manage Events moderation
// panel (#calendar-events-modal, including its own "Remove Community
// Calendar" button and, since #1975, its own per-row author-edit button),
// and the backend calendar-events API all three unlock — posting here as
// the landlet's own owner (this browser's logged-in identity, per
// claimLandlet below), the only identity actually allowed to.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'Community calendar Suite Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

async function fetchJson(path, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json() };
  }, [path, options]);
}

// Place a tree and select it (placement auto-selects, per handlePlacementClick).
await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
await page.waitForTimeout(300);
await page.mouse.click(210, 400);
await page.waitForTimeout(800);

const communityCalendarBtn = () => page.locator('#toggle-community-calendar');
const labelBefore = await communityCalendarBtn().textContent();
console.log('Community calendar button label before toggling (should be plain "Community calendar"):', labelBefore);

await communityCalendarBtn().click();
await page.waitForTimeout(500);
const labelAfterOn = await communityCalendarBtn().textContent();
console.log('Community calendar button label after toggling on (should mention Manage):', labelAfterOn);

// Read back the persisted flag directly from the API.
const { landlets } = (await fetchJson('/api/landlets?limit=100')).body;
const myLandlet = landlets.find((l) => l.ownerBuilderId);
const { instances } = (await fetchJson(`/api/instances?landletId=${myLandlet.landletId}`)).body;
const calendarInstance = instances.find((i) => i.templateId === 'placeholder-tree');
console.log('isCommunityCalendar persisted after toggling on (should be true):', calendarInstance.isCommunityCalendar);

// Leave a couple of events via the same API the in-world "Add an event"
// button calls (createCalendarEvent in src/api.js), then list them back.
// No authorLabel in the request bodies — docs/SPEC.md §6 calls calendar
// events "builder-authored," so the server now derives it from this
// browser's own logged-in builder session (the landlet's owner, per
// claimLandlet above) rather than accepting client-supplied free text;
// both events below end up with the identical real authorLabel (LABEL).
await fetchJson(`/api/instances/${calendarInstance.instanceId}/events`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: 'Bonfire night, Friday 8pm!' }),
});
await fetchJson(`/api/instances/${calendarInstance.instanceId}/events`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: 'Market day, Saturday morning.' }),
});
const { events } = (await fetchJson(`/api/instances/${calendarInstance.instanceId}/events`)).body;
console.log('events on the calendar (should be 2, oldest first, both authored by the real logged-in builder):', events.map((e) => `${e.authorLabel}: ${e.text}`));

// A second click on the same (still-selected) button now opens Manage
// Events instead of un-flagging.
await communityCalendarBtn().click();
await page.waitForSelector('#calendar-events-modal.visible', { timeout: 5000 });
await page.waitForTimeout(300);
const rowCountInPanel = await page.locator('.calendar-event-row').count();
const firstRowText = await page.locator('.calendar-event-row').first().textContent();
console.log('rows shown in the panel (should be 2):', rowCountInPanel);
console.log(`first row mentions author+text (should mention "${LABEL}" and "Bonfire night"):`, firstRowText);

// Delete the second event via its row's own × button (not the API
// directly) — this is the actual moderation path a builder would use.
// Both rows share the same author now, so this test distinguishes them by
// event text instead (the thing that's actually still unique per event).
await page.locator('.calendar-event-row').filter({ hasText: 'Market day' }).locator('.calendar-event-row-delete').click();
// #2388: the moderation delete now requires a removal category, collected
// via this themed modal instead of a plain confirm().
await page.waitForSelector('#moderation-category-modal.visible', { timeout: 5000 });
await page.locator('input[name="moderation-category"][value="other"]').check();
await page.locator('#moderation-category-delete-btn').click();
// #2635 (sub-issue of #2635, 2nd waitForFunction sweep): the 2-arg call
// bound { timeout } to the unused `arg` slot, so the real applied timeout
// was always Playwright's dishonored 30000ms default, never 5000 -- the
// explicit null arg reaches the options slot for real; 30000ms matches
// that previously-dishonored default so this can't regress into a flake.
await page.waitForFunction(() => document.querySelectorAll('.calendar-event-row').length === 1, null, { timeout: 30000 });
const rowCountAfterDelete = await page.locator('.calendar-event-row').count();
console.log('rows shown after deleting one via the panel (should be 1):', rowCountAfterDelete);

const { events: eventsAfterDelete } = (await fetchJson(`/api/instances/${calendarInstance.instanceId}/events`)).body;
console.log('events persisted server-side after the panel delete (should be 1, the surviving "Bonfire night" one):', eventsAfterDelete.map((e) => `${e.authorLabel}: ${e.text}`));

// #1975: the Manage Events panel now also offers an edit button (✎) on any
// row this browser's own logged-in account authored — every row here,
// since this builder both owns the landlet and authored both events.
// #3359: the edit is the shared in-app note modal (src/ui/textNoteModal.js),
// not a native prompt(), so this fills and saves that modal.
const EDITED_TEXT = 'Bonfire night, moved indoors';
await page.locator('.calendar-event-row').filter({ hasText: 'Bonfire night' }).locator('.calendar-event-row-edit').click();
await page.waitForSelector('#note-modal.visible', { timeout: 5000 });
const editModalPrefill = await page.inputValue('#note-modal-text');
console.log('edit modal prefilled with the event text (should be "Bonfire night, Friday 8pm!"):', editModalPrefill);
await page.fill('#note-modal-text', EDITED_TEXT);
await page.click('#note-modal-save-btn');
// #2635: same arg/options mix-up as above.
await page.waitForFunction(() => {
  const row = document.querySelector('.calendar-event-row');
  return row && row.textContent.includes('moved indoors');
}, null, { timeout: 30000 });
const editedRowText = await page.locator('.calendar-event-row').first().textContent();
console.log('row text after editing via the panel\'s own edit button (should mention "moved indoors"):', editedRowText);

const { events: eventsAfterEdit } = (await fetchJson(`/api/instances/${calendarInstance.instanceId}/events`)).body;
console.log('events persisted server-side after the panel edit (text should now be the edited string):', eventsAfterEdit.map((e) => `${e.authorLabel}: ${e.text}`));

// Scheduled events + the one-shot creative-tool trigger (docs/SPEC.md
// §6's own "scheduled confetti-cannon" example) — posted directly via the
// API (the in-world "Add an event" flow's own third, optional prompt for
// this isn't reachable here for the same reason the rest of Shop mode's
// prompt-driven flow isn't — see this file's own header comment), but the
// Manage Events panel's *display* of a scheduled event, and the trigger
// endpoint's own no-op-before-due behavior, are both real UI/API surfaces
// this test can and does cover. The full due->fires->shows-"Fired at"
// path needs scheduled_at forced into the past, which (unlike
// worker/land.test.js) this suite has no direct D1 access to do — that
// half is covered by worker/land.test.js's own dedicated case instead.
await page.click('#calendar-events-close-btn');
await page.waitForTimeout(300);
const scheduledPost = await fetchJson(`/api/instances/${calendarInstance.instanceId}/events`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: 'Fireworks!', scheduledAt: '2099-01-01T00:00:00.000Z' }),
});
const scheduledEventId = scheduledPost.body.event.eventId;

await communityCalendarBtn().click();
await page.waitForSelector('#calendar-events-modal.visible', { timeout: 5000 });
await page.waitForTimeout(300);
const scheduledRowText = await page.locator('.calendar-event-row').filter({ hasText: 'Fireworks!' }).textContent();
console.log('scheduled (not yet due) event row (should show "Scheduled for"):', scheduledRowText);

// Not yet due — triggering now should be a no-op.
const notDueTrigger = await fetchJson(`/api/instances/${calendarInstance.instanceId}/events/${scheduledEventId}/trigger`, { method: 'POST' });
console.log('trigger attempt before it is due (should be triggered: false):', notDueTrigger.body.triggered);

// "Remove community calendar," inside the panel, un-flags and closes it.
await page.click('#calendar-events-unflag-btn');
await page.waitForTimeout(500);
const modalHiddenAfterUnflag = await page.locator('#calendar-events-modal').evaluate((el) => !el.classList.contains('visible'));
const labelAfterOff = await communityCalendarBtn().textContent();
const { instances: instancesAfterOff } = (await fetchJson(`/api/instances?landletId=${myLandlet.landletId}`)).body;
const calendarInstanceAfterOff = instancesAfterOff.find((i) => i.instanceId === calendarInstance.instanceId);
console.log('calendar-events-modal closed after unflagging (should be true):', modalHiddenAfterUnflag);
console.log('Community calendar button label after unflagging (should be plain again):', labelAfterOff);
console.log('isCommunityCalendar persisted after unflagging (should be false):', calendarInstanceAfterOff.isCommunityCalendar);

// (The 400 rejection for posting to a non-calendar instance, and
// isCommunityCalendar's independence from isCommunitySign, are covered by
// worker/land.test.js's own "Community calendar" describe block instead
// of here — same reasoning as community-signs.test.mjs's own note.)

const pass = labelBefore.trim() === 'Community calendar' &&
  labelAfterOn.includes('✓') &&
  calendarInstance.isCommunityCalendar === true &&
  events.length === 2 &&
  events[0].text === 'Bonfire night, Friday 8pm!' &&
  rowCountInPanel === 2 &&
  firstRowText.includes(LABEL) && firstRowText.includes('Bonfire night') &&
  rowCountAfterDelete === 1 &&
  eventsAfterDelete.length === 1 && eventsAfterDelete[0].authorLabel === LABEL &&
  eventsAfterDelete[0].text === 'Bonfire night, Friday 8pm!' &&
  editModalPrefill === 'Bonfire night, Friday 8pm!' &&
  editedRowText.includes(LABEL) && editedRowText.includes('moved indoors') &&
  eventsAfterEdit.length === 1 && eventsAfterEdit[0].text === EDITED_TEXT &&
  scheduledRowText.includes('Scheduled for') &&
  notDueTrigger.body.triggered === false &&
  modalHiddenAfterUnflag &&
  labelAfterOff.trim() === 'Community calendar' &&
  calendarInstanceAfterOff.isCommunityCalendar === false &&
  errors.length === 0;
await finish(browser, { pass, label: 'Community calendar toggle + Manage Events panel + calendar-events API + scheduled events', errors });
