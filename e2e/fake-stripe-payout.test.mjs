// #5910 leaf 2: the seller payout paths walked on a local world with Stripe faked (scripts/local-fake-stripe.mjs), with
// SELLER_PAYOUT_SCHEDULE_ENABLED on for this file's own server only (the live switch stays off, and is the owner's yes). The unit suites hold
// each branch; this holds the money end to end against a fake that keeps Stripe's books, to the cent: the admin tool that puts an existing
// seller on the manual schedule, a payout taken on request (the provider's charge taken by reversing part of the seller's own Transfer, the
// rest paid out), and the daily job's free payout once the balance reaches the floor.
// No Stripe key exists here and none is needed: the keys below are made-up text the fake never checks.
import { spawn, spawnSync, execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from 'playwright';
import { deliverStripeEvent, WALK_WEBHOOK_SECRET } from '../scripts/fake-stripe-page.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.E2E_PORT || '8787';
const base = process.env.E2E_BASE_URL || `http://127.0.0.1:${port}`;
const controlPort = '8797';
const control = `http://127.0.0.1:${controlPort}`;
const PASSWORD = 'live-site-local-password-123'; // the seed's and live-site.mjs's local password
const ADDRESS = { name: 'Sam Shopper', line1: '12 Orchard Lane', line2: '', city: 'Portland', region: 'OR', postalCode: '97201', country: 'US' };
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function localSql(sql) {
  // The server can have the same local database open, so a read can find it busy: try a few times before giving up.
  for (let attempt = 1; ; attempt += 1) {
    try {
      const out = execSync(`npx wrangler d1 execute higglehaven-db --local --json --command "${sql.replace(/"/g, '\\"')}"`, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
      return JSON.parse(out.slice(out.indexOf('[')))[0].results;
    } catch (err) {
      if (attempt >= 4) throw new Error(`local SQL failed: ${String(err.stderr || err.message).slice(0, 400)}`);
      execSync('sleep 2');
    }
  }
}
async function answers(url) { try { return (await fetch(url)).ok; } catch { return false; } }
async function waitUntil(test, what, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) { if (await test()) return; await sleep(500); }
  throw new Error(`${what} did not happen within ${timeoutMs} ms`);
}

// 1. The seeded world, on the plain server e2e/run-all.mjs started (the seed needs Stripe not configured).
const seed = spawnSync('node', ['scripts/seed-local-world.mjs', '--url', base], { cwd: root, encoding: 'utf8', timeout: 180000 });
if (seed.status !== 0) console.log(`${seed.stdout}${seed.stderr}`);
check(seed.status === 0, 'the local world is seeded');

// 2. That server is stopped (both layers, as run-all.mjs does), and the seeded sellers are given a made-up complete payout
// account, which the fake answers for. Local database only. (The bracket keeps pkill from matching the shell that runs it.)
execSync("pkill -f '[w]rangler dev' || true; pkill -f '[w]orkerd serve' || true", { cwd: root });
await waitUntil(async () => !(await answers(`${base}/api/basket-config`)), 'the plain server stopping', 20000);
await sleep(1000);
localSql("UPDATE sellers SET stripe_account_id = 'acct_walk_' || substr(seller_id, 8, 8), stripe_onboarding_status = 'complete', stripe_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'); UPDATE catalog_templates SET stock_quantity = 5 WHERE name = 'Garden Bench'");
const [bench] = localSql("SELECT i.instance_id, t.template_id, t.seller_id, t.price_cents, s.stripe_account_id FROM placed_instances i JOIN catalog_templates t ON t.template_id = i.template_id JOIN sellers s ON s.seller_id = t.seller_id WHERE t.name = 'Garden Bench' LIMIT 1");
check(Boolean(bench?.instance_id), `the seeded Garden Bench is placed (${JSON.stringify(bench)})`);

// 3. The same world again, faked: the real Worker with Stripe answered in-process, as the live site stands today (paying by
// bank and the price model on) and with this leaf's switch on.
const WALK_VARS = JSON.stringify({
  STRIPE_SECRET_KEY: 'sk_test_local_fake', STRIPE_PUBLISHABLE_KEY: 'pk_test_local_fake', STRIPE_WEBHOOK_SECRET: WALK_WEBHOOK_SECRET,
  PAYMENT_CHOICE_ENABLED: 'true', BANK_PRICE_MODEL_ENABLED: 'true', SALES_TAX_ENABLED: 'false', SELLER_PAYOUT_SCHEDULE_ENABLED: 'true',
  ADMIN_BOOTSTRAP_SECRET: 'local-dev-admin-secret',
});
const server = spawn('node', ['scripts/local-fake-stripe.mjs'], { cwd: root, env: { ...process.env, WALK_PORT: port, WALK_CONTROL_PORT: controlPort, WALK_VARS }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (chunk) => { serverLog += chunk; });
server.stderr.on('data', (chunk) => { serverLog += chunk; });
let api = null;
async function end(code) {
  if (api) await api.dispose().catch(() => {});
  await fetch(`${control}/stop`, { method: 'POST' }).catch(() => {});
  await sleep(500);
  try { server.kill('SIGKILL'); } catch { /* already gone */ }
  if (code) console.log(`--- the faked world's own output (tail) ---\n${serverLog.slice(-6000)}\n--- end ---`);
  process.exit(code);
}
process.on('uncaughtException', async (err) => { console.log(`FAIL: fake-stripe-payout (${err.stack || err.message})`); await end(1); });
process.on('unhandledRejection', async (err) => { console.log(`FAIL: fake-stripe-payout (${err?.stack || err})`); await end(1); });

await waitUntil(async () => (await answers(`${control}/state`)) && (await answers(`${base}/api/basket-config`)), 'the faked world starting', 120000);
const controlPost = async (pathname, body) => (await fetch(`${control}${pathname}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const fakeState = async () => (await fetch(`${control}/state`)).json();
const runCron = async () => { const res = await fetch(`${base}/cdn-cgi/local/scheduled?cron=${encodeURIComponent('*/10 * * * *')}`).catch(() => null); await sleep(4000); return res ? res.status : null; };

// 4. The seeded shopper buys the bench by card. With the cart on, as it is on the live site, one product bought alone is paid
// like a cart of one: a charge on the platform, then a Transfer of the seller's share (97% of the bank price).
api = await request.newContext({ baseURL: base });
const login = await api.post('/api/auth/login', { data: { email: 'shopper@e2e.test', password: PASSWORD } });
check(login.ok(), `the seeded shopper signs in (${login.status()})`);
const started = await api.post(`/api/instances/${bench.instance_id}/purchase`, { data: { shippingAddress: ADDRESS, paymentMethod: 'card' } });
const startedBody = await started.json().catch(() => ({}));
check(started.status() === 200 && Boolean(startedBody.paymentIntentId), `the payment is started (${started.status()} ${JSON.stringify(startedBody).slice(0, 300)})`);
const paid = await controlPost(`/settle/${startedBody.paymentIntentId}`, { status: 'succeeded' });
const placed = await deliverStripeEvent({ base, type: 'payment_intent.succeeded', object: paid, secret: WALK_WEBHOOK_SECRET });
check(placed.status === 200, `the signed payment_intent.succeeded event was taken (${placed.status} ${placed.body.slice(0, 160)})`);
const orderRow = () => localSql(`SELECT purchase_id, total_cents, commission_cents, card_charge_cents, tax_cents, refunded_at, payment_method FROM purchases WHERE payment_intent_id = '${startedBody.paymentIntentId}'`)[0];
const order = orderRow();
check(Boolean(order) && order.payment_method === 'card' && !order.refunded_at, `one order, paid by card (${JSON.stringify(order)})`);
const share = order.total_cents - order.commission_cents;
const charged = order.total_cents + (order.card_charge_cents || 0) + (order.tax_cents || 0);
let state = await fakeState();
const sale = Object.values(state.transfers).find((t) => t.destination === bench.stripe_account_id);
check(paid.amount === charged && !paid.transfer_data?.destination && Boolean(sale) && sale.amount === share,
  `the charge of ${charged} was the platform's own, and the seller was sent their share of ${share} by a Transfer (${JSON.stringify(sale && { amount: sale.amount })})`);
const sellerHolds = (s) => Object.values(s.transfers).filter((t) => t.destination === bench.stripe_account_id).reduce((sum, t) => sum + t.amount - (t.amount_reversed || 0), 0);
check(sellerHolds(state) === share, `by the fake's books the seller holds ${share} (${sellerHolds(state)})`);

// 5. The owner's tool puts the seller accounts on the provider's manual payout schedule. The seeded `looker` is an admin locally.
const sellerUser = localSql(`SELECT u.email FROM sellers s JOIN users u ON u.user_id = s.user_id WHERE s.seller_id = '${bench.seller_id}'`)[0];
const admin = await request.newContext({ baseURL: base });
const adminLogin = await admin.post('/api/auth/login', { data: { email: 'looker@e2e.test', password: PASSWORD } });
check(adminLogin.ok(), `the admin signs in (${adminLogin.status()})`);
const dry = await (await admin.post('/api/auth/admin-seller-payout-schedule', { data: { dryRun: true } })).json();
check(dry.total >= 1, `the tool counts the sellers it would change (${JSON.stringify(dry)})`);
const ran = await (await admin.post('/api/auth/admin-seller-payout-schedule', { data: { offset: 0 } })).json();
check(ran.applied === dry.total && ran.failed.length === 0 && ran.done === true, `the tool set them all, none failed (${JSON.stringify(ran)})`);
state = await fakeState();
check(Boolean(state.balanceSettings[bench.stripe_account_id]), `the fake recorded a payout schedule for the seller (${JSON.stringify(state.balanceSettings[bench.stripe_account_id])})`);

// 6. The seller takes a payout on request. Their connected balance is set to what the sale left them; the charge is the provider's.
const seller = await request.newContext({ baseURL: base });
const sellerLogin = await seller.post('/api/auth/login', { data: { email: sellerUser.email, password: PASSWORD } });
check(sellerLogin.ok(), `the seller signs in (${sellerLogin.status()})`);
await controlPost('/account-balance', { account: bench.stripe_account_id, available: share });
const { providerPayoutChargeCents } = await import('../worker/lib/provider-payout-charges.js');
const wantCharge = providerPayoutChargeCents(share, { firstThisMonth: true });
// #6006: the bench is a physical product that has not been delivered, so its share is held back from a payout (nothing available to take),
// and is released once the buyer confirms delivery (written here as the buyer's confirmation would write it).
const held = await (await seller.get('/api/sellers/me/payout-now')).json();
check(held.available === false && /held until the buyer confirms delivery/.test(held.reason || ''), `an undelivered physical order is held back from the payout (${JSON.stringify(held).slice(0, 240)})`);
localSql(`UPDATE purchases SET delivery_confirmed_at = '${new Date().toISOString()}' WHERE seller_id = '${bench.seller_id}' AND delivery_confirmed_at IS NULL AND is_digital_good = 0`); // the seeded world has other undelivered physical orders of this seller, held the same way
const confirmedRow = localSql(`SELECT purchase_id, is_digital_good, shipped_at, delivery_confirmed_at, paid_out_at, payment_intent_id, tab_id FROM purchases WHERE seller_id = '${bench.seller_id}'`);
check(confirmedRow.length >= 1 && confirmedRow.filter((r) => !r.is_digital_good).every((r) => r.delivery_confirmed_at), `delivery is confirmed on the seller's orders (${JSON.stringify(confirmedRow)})`);
const quote = await (await seller.get('/api/sellers/me/payout-now')).json();
check(quote.available === true && quote.balanceCents === share && quote.chargeCents === wantCharge && quote.sendCents === share - wantCharge,
  `the quote is the balance ${share}, the provider's charge ${wantCharge} and ${share - wantCharge} sent (${JSON.stringify(quote)})`);
// The old Cash out would have sent the whole balance at no charge to the seller and at the platform's cost: with the rule on it is refused,
// and the Payouts screen is told the balance the provider holds.
const oldCashOut = await seller.post('/api/sellers/me/payouts');
const oldCashOutBody = await oldCashOut.json().catch(() => ({}));
state = await fakeState();
check(oldCashOut.status() === 409 && /paid out once a month, free, when it reaches \$289\.06/.test(oldCashOutBody.error || '') && Object.keys(state.payouts).length === 0,
  `the old Cash out is refused with the rule, and no payout is made (${oldCashOut.status()} ${JSON.stringify(oldCashOutBody).slice(0, 160)})`);
const summary = await (await seller.get('/api/sellers/me/payouts')).json();
check(summary.payoutRule?.balance?.availableCents === share && summary.payoutRule.balance.pendingCents === 0, `Payouts is told the balance the provider holds (${JSON.stringify(summary.payoutRule)})`);
const wrong = await seller.post('/api/sellers/me/payout-now', { data: { expectedChargeCents: wantCharge + 1 } });
check(wrong.status() === 409, `a charge the seller did not see is refused (${wrong.status()})`);
state = await fakeState();
check(Object.keys(state.payouts).length === 0 && state.reversals.length === 0, 'the refusal moved no money');
const took = await seller.post('/api/sellers/me/payout-now', { data: { expectedChargeCents: wantCharge } });
const tookBody = await took.json().catch(() => ({}));
check(took.status() === 200 && tookBody.sentCents === share - wantCharge && tookBody.chargeCents === wantCharge, `the payout is taken (${took.status()} ${JSON.stringify(tookBody)})`);
state = await fakeState();
const taken = state.reversals.filter((r) => r.transfer === sale.id);
check(taken.length === 1 && taken[0].amount === wantCharge && /paid$/.test(taken[0].metadata?.payoutRun || ''), `the charge was taken by reversing the seller's own Transfer (${JSON.stringify(taken.map((r) => ({ amount: r.amount, run: r.metadata?.payoutRun })))})`);
const sent = Object.values(state.payouts).filter((p) => p.account === bench.stripe_account_id);
check(sent.length === 1 && sent[0].amount === share - wantCharge, `one payout of ${share - wantCharge} was made (${JSON.stringify(sent.map((p) => p.amount))})`);
check(state.accountBalances[bench.stripe_account_id] === 0, `the seller's balance is nothing, to the cent (${state.accountBalances[bench.stripe_account_id]})`);
const paidRun = localSql(`SELECT kind, state, amount_cents, provider_charge_cents, fee_taken_cents FROM seller_payout_runs WHERE seller_id = '${bench.seller_id}' AND kind = 'paid'`);
check(paidRun.length === 1 && paidRun[0].state === 'sent' && paidRun[0].fee_taken_cents === wantCharge, `the run is recorded as sent (${JSON.stringify(paidRun)})`);
const again = await seller.post('/api/sellers/me/payout-now', { data: { expectedChargeCents: wantCharge } });
state = await fakeState();
check(again.status() === 409 && Object.keys(state.payouts).length === 1, `a second one the same month is refused and moves nothing (${again.status()})`);

// 7. The daily job pays a seller whose balance has reached the floor, free, once.
const floor = 28906;
const freeAcct = (localSql(`SELECT stripe_account_id FROM sellers WHERE seller_id != '${bench.seller_id}' LIMIT 1`)[0] || bench).stripe_account_id;
// An account the fake does not track answers with the platform's own balance, so every other seller is given a balance of nothing first.
for (const row of localSql('SELECT stripe_account_id FROM sellers WHERE stripe_account_id IS NOT NULL')) await controlPost('/account-balance', { account: row.stripe_account_id, available: 0 });
await controlPost('/account-balance', { account: freeAcct, available: floor + 1000 });
const dailyCron = async () => { const res = await fetch(`${base}/cdn-cgi/local/scheduled?cron=${encodeURIComponent('0 3 * * *')}`).catch(() => null); await sleep(6000); return res ? res.status : null; };
const cronStatus = await dailyCron();
state = await fakeState();
const freePayouts = Object.values(state.payouts).filter((p) => p.account === freeAcct && p.amount === floor + 1000);
check(cronStatus === 200 && freePayouts.length >= 1, `the daily job paid the whole balance of ${floor + 1000} (${cronStatus}, ${JSON.stringify(freePayouts.map((p) => p.amount))})`);
const freeRun = localSql("SELECT kind, state, amount_cents FROM seller_payout_runs WHERE kind = 'free'");
check(freeRun.length >= 1 && freeRun.every((r) => r.state === 'sent'), `its run is recorded as sent (${JSON.stringify(freeRun)})`);
const before = Object.keys(state.payouts).length;
await dailyCron();
state = await fakeState();
check(Object.keys(state.payouts).length === before, 'a second run of the daily job pays nothing more this month');

// 8. A builder redeems higgles for cash: the provider's charge is named, the figure confirmed, and it is taken out of the amount sent. The
// seeded `looker` is given $50.00 of higgles and a made-up payout account (local database only).
const builderAcct = 'acct_walk_builder_redeem';
localSql(`UPDATE builders SET higgles_balance_cents = 5000, stripe_account_id = '${builderAcct}', stripe_onboarding_status = 'complete' WHERE user_id = (SELECT user_id FROM users WHERE email = 'looker@e2e.test')`);
await controlPost('/account-balance', { account: builderAcct, available: 0 });
const redeemStatus = await (await admin.get('/api/builders/me/redeem')).json();
const redeemCharge = providerPayoutChargeCents(5000, { firstThisMonth: true });
check(redeemStatus.availableCents === 5000 && redeemStatus.redemptionChargeCents === redeemCharge, `the builder is shown the charge of ${redeemCharge} on $50.00 (${JSON.stringify({ a: redeemStatus.availableCents, c: redeemStatus.redemptionChargeCents })})`);
const noConfirm = await admin.post('/api/builders/me/redeem', { data: {} });
check(noConfirm.status() === 409, `a redemption without the confirmed charge is refused (${noConfirm.status()})`);
state = await fakeState();
check(Object.values(state.transfers).filter((t) => t.destination === builderAcct).length === 0, 'the refusal moved no money');
const redeemed = await admin.post('/api/builders/me/redeem', { data: { expectedChargeCents: redeemCharge } });
const redeemedBody = await redeemed.json().catch(() => ({}));
check(redeemed.status() === 200 && redeemedBody.redeemedCents === 5000 && redeemedBody.chargeCents === redeemCharge && redeemedBody.sentCents === 5000 - redeemCharge, `the redemption is made (${redeemed.status()} ${JSON.stringify(redeemedBody)})`);
state = await fakeState();
const toBuilder = Object.values(state.transfers).filter((t) => t.destination === builderAcct);
const builderPayouts = Object.values(state.payouts).filter((p) => p.account === builderAcct);
check(toBuilder.length === 1 && toBuilder[0].amount === 5000 - redeemCharge && builderPayouts.length === 1 && builderPayouts[0].amount === 5000 - redeemCharge && state.accountBalances[builderAcct] === 0,
  `one Transfer and one payout of ${5000 - redeemCharge} reached the builder's account, which holds nothing now (${JSON.stringify({ t: toBuilder.map((t) => t.amount), p: builderPayouts.map((p) => p.amount), b: state.accountBalances[builderAcct] })})`);
const builderRow = localSql("SELECT higgles_balance_cents AS bal FROM builders WHERE stripe_account_id = '" + builderAcct + "'")[0];
const redemptionRow = localSql("SELECT amount_cents, charge_cents FROM higgles_redemptions WHERE destination_account_id = '" + builderAcct + "' OR stripe_transfer_id = '" + toBuilder[0]?.id + "'")[0];
check(builderRow?.bal === 0 && redemptionRow?.amount_cents === 5000 && redemptionRow?.charge_cents === redeemCharge, `all $50.00 of higgles was spent and the redemption records the charge (${JSON.stringify({ builderRow, redemptionRow })})`);

// 9. Nothing left this machine.
check(state.calls.length > 0 && state.calls.every((c) => c.status < 500), `the fake answered every Stripe call (not found or refused: ${state.calls.filter((c) => c.status >= 400).map((c) => `${c.method} ${c.path.split('?')[0]} ${c.status}`).join('; ') || 'none'})`);
check(!state.refusedOutbound.some((r) => /stripe\.com/.test(r.url)), 'no request to Stripe fell through to the refusal list');

console.log(failures.length ? `FAIL: fake-stripe-payout (${failures.length} failed)` : 'PASS: fake-stripe-payout');
await end(failures.length ? 1 : 0);
