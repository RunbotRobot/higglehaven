// #5617 (part of #1402, Washington sales tax): "Ask the state now", a read-only check for the admin dashboard's sales tax panel.
//
// A taxed sale needs one answer from the state's own rate lookup, asked by the Worker (worker/lib/sales-tax-rate.js: two tries of
// two seconds). While SALES_TAX_ENABLED is off nothing on the live site asks it, so nobody knows whether it answers the live
// Worker, and it fails closed: with no answer and nothing stored for the address, a sale to a Washington address is refused
// ("We couldn't work out sales tax for this order just now."). This lets the owner see the answer from the live Worker before
// the switch, not after. It asks for one fixed public address (the state capitol's) with the very function a sale uses, stores
// nothing, touches no order, and works with the switch off, which is the point.
//
// A look-only admin may run it: it changes nothing and nothing personal or financial comes back. It is limited to a few asks a
// quarter hour for each admin, so it cannot be turned on the state's service ("One request per sale; never prefetch or crawl it").
import { json } from './http.js';
import { requireAdminOrViewer } from './auth.js';
import { checkRateLimit } from './rate-limit.js';
import { askState } from './sales-tax-rate.js';
import { salesTaxEnabled } from './sales-tax-checkout.js';

// The Legislative Building's public address. Any Washington street address would do; a fixed one keeps the check to one question.
export const STATE_CHECK_ADDRESS = { line1: '416 Sid Snyder Ave SW', city: 'Olympia', region: 'WA', postalCode: '98504', country: 'US' };
export const STATE_CHECK_RATE_LIMIT_MAX = 5;

// -> { answered: true, ms, tries, rateBps, locationCode, resultCode } | { answered: false, ms, tries, why }
// `why` is the last try's outcome ('timeout', 'http_503', 'unreadable', 'error'), or 'unplaced' when the state answered that it
// could not place the address (which would mean the fixed address has stopped being one it knows).
export async function runStateCheck(fetchFn) {
  const trace = [];
  const asked = await askState(STATE_CHECK_ADDRESS, fetchFn, trace);
  const ms = trace.reduce((sum, t) => sum + t.ms, 0);
  if (asked.answered && !asked.answer.unplaced) {
    return { answered: true, ms, tries: trace.length, rateBps: asked.answer.rateBps, locationCode: asked.answer.locationCode, resultCode: asked.answer.resultCode };
  }
  return { answered: false, ms, tries: trace.length, why: asked.answered ? 'unplaced' : (trace[trace.length - 1]?.outcome ?? 'error') };
}

export async function handleAdminSalesTaxStateCheck(request, env, db) {
  const admin = await requireAdminOrViewer(request, db);
  await checkRateLimit(db, `sales-tax-state-check:${admin.user_id}`, STATE_CHECK_RATE_LIMIT_MAX);
  const result = await runStateCheck((url, init) => fetch(url, init));
  return json({
    address: { line1: STATE_CHECK_ADDRESS.line1, city: STATE_CHECK_ADDRESS.city, postalCode: STATE_CHECK_ADDRESS.postalCode },
    salesTaxOn: salesTaxEnabled(env),
    ...result,
  });
}
