// #5135 tab, leaf 2: the tab's rules as pure functions.
import { describe, expect, it } from 'vitest';
import { CARD_MINIMUM_CENTS } from '../shared/card-minimum.js';
import { TAB_CAP_CENTS, TAB_STATES, TAB_WRITE_OFF_DAYS, canTransition, isPaidOut, isWriteOffDue, owedWithNextPurchase, planTabbedPurchase, transition } from './lib/tab-state.js';

describe('the cap', () => {
  it('is one cent under the card minimum, so an open tab can never reach it', () => {
    expect(TAB_CAP_CENTS).toBe(CARD_MINIMUM_CENTS - 1);
  });
});

describe('planTabbedPurchase', () => {
  const base = { agreed: true };
  it('puts a small product on an empty tab', () => {
    expect(planTabbedPurchase({ ...base, priceCents: 30 })).toEqual({ action: 'add', tabCents: 30 });
  });
  it('adds to an open tab while the total stays under the minimum', () => {
    expect(planTabbedPurchase({ ...base, tabCents: 10, tabState: 'open', priceCents: 39 })).toEqual({ action: 'add', tabCents: 49 });
  });
  it('turns it into one card payment of the whole figure when the total reaches the minimum', () => {
    expect(planTabbedPurchase({ ...base, tabCents: 30, tabState: 'open', priceCents: 20 })).toEqual({ action: 'charge', chargeCents: 50 });
    expect(planTabbedPurchase({ ...base, tabCents: 30, tabState: 'open', priceCents: 45 })).toEqual({ action: 'charge', chargeCents: 75 });
  });
  it('never leaves an open tab at the minimum or more, whatever is added', () => {
    for (let tab = 0; tab <= TAB_CAP_CENTS; tab++) {
      for (let price = 1; price <= 120; price++) {
        const plan = planTabbedPurchase({ ...base, tabCents: tab, tabState: tab ? 'open' : null, priceCents: price });
        if (plan.action === 'add') expect(plan.tabCents).toBeLessThanOrEqual(TAB_CAP_CENTS);
        if (plan.action === 'charge') expect(plan.chargeCents).toBeGreaterThanOrEqual(CARD_MINIMUM_CENTS);
      }
    }
  });
  it('refuses without the shopper having agreed, with a failed or charging tab, and for amounts that are not tabbable', () => {
    expect(planTabbedPurchase({ priceCents: 30 })).toEqual({ action: 'refuse', reason: 'not_agreed' });
    expect(planTabbedPurchase({ ...base, tabCents: 20, tabState: 'failed', priceCents: 10 })).toEqual({ action: 'refuse', reason: 'tab_failed' });
    // ...but a purchase that reaches the minimum is the way out of a failed tab: it is collected again
    expect(planTabbedPurchase({ ...base, tabCents: 20, tabState: 'failed', priceCents: 30 })).toEqual({ action: 'charge', chargeCents: 50 });
    expect(planTabbedPurchase({ ...base, tabCents: 20, tabState: 'charging', priceCents: 10 })).toEqual({ action: 'refuse', reason: 'tab_charging' });
    for (const priceCents of [0, -5, 1.5, null, undefined, 50, 1000]) {
      expect(planTabbedPurchase({ ...base, priceCents }).action, String(priceCents)).toBe('refuse');
    }
    expect(planTabbedPurchase({ ...base, tabCents: 99, tabState: 'open', priceCents: 5 })).toEqual({ action: 'refuse', reason: 'invalid_tab' });
  });
});

describe('the states', () => {
  it('moves open to charging to settled or failed, and a failed tab can be charged again', () => {
    expect(transition('open', 'charging')).toBe('charging');
    expect(transition('charging', 'settled')).toBe('settled');
    expect(transition('charging', 'failed')).toBe('failed');
    expect(transition('failed', 'charging')).toBe('charging');
  });
  it('writes off an open or failed tab, never one being charged, and settled and written-off are final', () => {
    expect(canTransition('open', 'written_off')).toBe(true);
    expect(canTransition('failed', 'written_off')).toBe(true);
    expect(canTransition('charging', 'written_off')).toBe(false);
    for (const to of Object.values(TAB_STATES)) {
      expect(canTransition('settled', to)).toBe(false);
      expect(canTransition('written_off', to)).toBe(false);
    }
    expect(() => transition('open', 'settled')).toThrow();
  });
  it('counts a line as paid out only once its tab has settled', () => {
    expect(Object.values(TAB_STATES).filter(isPaidOut)).toEqual(['settled']);
  });
});

describe('the write-off', () => {
  const first = '2026-12-01T00:00:00.000Z';
  it('is due exactly after the stated number of days, not before', () => {
    const justBefore = new Date(new Date(first).getTime() + TAB_WRITE_OFF_DAYS * 86400000 - 1);
    const at = new Date(new Date(first).getTime() + TAB_WRITE_OFF_DAYS * 86400000);
    expect(isWriteOffDue(first, justBefore)).toBe(false);
    expect(isWriteOffDue(first, at)).toBe(true);
  });
  it('is never due for a date that cannot be read', () => {
    expect(isWriteOffDue('not a date', new Date())).toBe(false);
  });
});

describe('the next purchase', () => {
  it('carries what is owed on an open or failed tab, and nothing otherwise', () => {
    expect(owedWithNextPurchase('open', 30)).toBe(30);
    expect(owedWithNextPurchase('failed', 12)).toBe(12);
    for (const state of ['charging', 'settled', 'written_off', null]) expect(owedWithNextPurchase(state, 30), String(state)).toBe(0);
    expect(owedWithNextPurchase('open', 0)).toBe(0);
  });
});
