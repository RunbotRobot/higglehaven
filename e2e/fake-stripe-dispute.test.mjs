// #5921 leaf 2: a card dispute walked on a local world with Stripe faked (scripts/local-fake-stripe.mjs): the seller's share is
// taken back when the dispute opens and sent back when it is won, with DISPUTE_COST_TO_SELLER_ENABLED on for this file's own
// server only. The unit suite (worker/dispute-recovery.test.js) holds each branch; this holds the path end to end against a
// fake that keeps Stripe's books: the charge and the seller's Transfer as the live site makes them today (the cart is on, so
// one product is a cart of one), the signed dispute events the app's own webhook route takes, the reversal, a Transfer that
// Stripe refuses while the platform's balance is short, and the Worker's cron sending it once the balance is there. A product
// sold as a destination charge (every order before the cart) is held by the unit suite.
//
// The purchase is made through the routes the payment sheet uses (the sheet itself is walked elsewhere): no page is opened.
// No Stripe key exists here and none is needed: the keys below are made-up text the fake never checks, and the server
// refuses every outbound request but the ones it fakes. The live Worker's switches are not touched.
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
  PAYMENT_CHOICE_ENABLED: 'true', BANK_PRICE_MODEL_ENABLED: 'true', SALES_TAX_ENABLED: 'false', DISPUTE_COST_TO_SELLER_ENABLED: 'true',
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
process.on('uncaughtException', async (err) => { console.log(`FAIL: fake-stripe-dispute (${err.stack || err.message})`); await end(1); });
process.on('unhandledRejection', async (err) => { console.log(`FAIL: fake-stripe-dispute (${err?.stack || err})`); await end(1); });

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

// 5. The dispute opens: the event Stripe sends when it debits the platform. The seller's share comes back at the fake.
const dispute = (status) => ({
  id: 'dp_walk_bench', object: 'dispute', payment_intent: startedBody.paymentIntentId, charge: paid.latest_charge, amount: charged, currency: 'usd',
  status, reason: 'fraudulent', balance_transactions: [{ amount: -charged, fee: 1500, type: 'adjustment' }], evidence_details: { due_by: Math.floor(Date.now() / 1000) + 9 * 86400 },
});
const openedAt = await deliverStripeEvent({ base, type: 'charge.dispute.funds_withdrawn', object: dispute('needs_response'), secret: WALK_WEBHOOK_SECRET });
check(openedAt.status === 200, `the signed charge.dispute.funds_withdrawn event was taken (${openedAt.status} ${openedAt.body.slice(0, 160)})`);
state = await fakeState();
const reversal = state.reversals.filter((r) => r.transfer === sale.id);
check(reversal.length === 1 && reversal[0].amount === share && reversal[0].metadata?.disputeFor === `dp_walk_bench:${order.purchase_id}`,
  `the seller's Transfer is reversed once, for their share of ${share}, marked with the dispute (${JSON.stringify(reversal)})`);
check(state.feeRefunds.length === 0, 'there is no application fee to hand back: the charge was the platform\'s own');
check(sellerHolds(state) === 0, `by the fake's books the seller now holds nothing of this sale (${sellerHolds(state)})`);
check(Object.keys(state.refunds).length === 0, 'no refund is sent to the buyer: their bank already took the money');
const recovery = () => localSql(`SELECT * FROM dispute_recoveries WHERE purchase_id = '${order.purchase_id}'`)[0];
let row = recovery();
check(row?.recovery_state === 'recovered' && row.recovered_cents === share && row.seller_share_cents === share && row.disputed_cents === charged && row.put_back_state === null,
  `the record says ${share} was taken back of ${charged} disputed (${JSON.stringify(row)})`);
check(Boolean(orderRow().refunded_at), 'the order no longer stands');

// A redelivery of the opening moves nothing more.
const again = await deliverStripeEvent({ base, type: 'charge.dispute.funds_withdrawn', object: dispute('needs_response'), secret: WALK_WEBHOOK_SECRET });
state = await fakeState();
check(again.status === 200 && state.reversals.length === 1, `a second delivery of the opening reverses nothing more (${again.status}, ${state.reversals.length} reversal)`);

// 6. The dispute is won while the platform's balance is short: Stripe refuses the Transfer, the order is restored all the
// same, and the money waits.
await controlPost('/balance', { available: 100, pending: 0 });
await sleep(1100); // the win is a later event than the opening, by Stripe's own clock (whole seconds)
const wonAt = await deliverStripeEvent({ base, type: 'charge.dispute.funds_reinstated', object: dispute('won'), secret: WALK_WEBHOOK_SECRET });
check(wonAt.status === 200, `the signed charge.dispute.funds_reinstated event was taken (${wonAt.status} ${wonAt.body.slice(0, 160)})`);
row = recovery();
check(row?.put_back_state === 'waiting' && row.put_back_attempts === 1 && row.put_back_cents === 0, `the money back waits, one refusal counted (${JSON.stringify({ state: row?.put_back_state, attempts: row?.put_back_attempts })})`);
check(!orderRow().refunded_at, 'the order stands again');
state = await fakeState();
const wonGroup = `dispute-won-dp_walk_bench-${order.purchase_id}`;
check(!Object.values(state.transfers).some((t) => t.transfer_group === wonGroup), 'no Transfer was made while the balance was short');

// 7. The balance is there again; the Worker's cron sends it, once, for exactly what was taken.
await controlPost('/balance', { available: 5000000, pending: 0 });
const swept = await runCron();
row = recovery();
state = await fakeState();
const back = Object.values(state.transfers).filter((t) => t.transfer_group === wonGroup);
check(swept === 200 && back.length === 1 && back[0].amount === share && back[0].destination === bench.stripe_account_id && !back[0].source_transaction,
  `the cron sent the seller ${share} from the platform's balance (${swept}, ${JSON.stringify(back.map((t) => ({ amount: t.amount, destination: t.destination })))})`);
check(row?.put_back_state === 'sent' && row.put_back_cents === share && row.put_back_transfer_id === back[0]?.id, `the record says it was sent (${JSON.stringify({ state: row?.put_back_state, cents: row?.put_back_cents })})`);
check(sellerHolds(state) === share, `by the fake's books the seller holds ${share} again (${sellerHolds(state)})`);
await runCron();
const wonAgain = await deliverStripeEvent({ base, type: 'charge.dispute.funds_reinstated', object: dispute('won'), secret: WALK_WEBHOOK_SECRET });
state = await fakeState();
check(wonAgain.status === 200 && Object.values(state.transfers).filter((t) => t.transfer_group === wonGroup).length === 1, 'another cron run and a second delivery of the win send nothing more');

// 7b. A second sale is disputed and LOST (#5921 leaves 3 and 4). What was taken when it opened stays taken, and the provider's fee
// for the dispute ($15.00 here, from the dispute's own balance transaction) becomes the seller's to cover: a debt, collected by
// reversing part of what the seller was sent for a sale that still stands, up to the fee and no more.
async function buyBench(what) {
  const begun = await api.post(`/api/instances/${bench.instance_id}/purchase`, { data: { shippingAddress: ADDRESS, paymentMethod: 'card' } });
  const begunBody = await begun.json().catch(() => ({}));
  const settled = await controlPost(`/settle/${begunBody.paymentIntentId}`, { status: 'succeeded' });
  const taken = await deliverStripeEvent({ base, type: 'payment_intent.succeeded', object: settled, secret: WALK_WEBHOOK_SECRET });
  const bought = localSql(`SELECT purchase_id, total_cents, commission_cents, card_charge_cents, tax_cents, stripe_transfer_id FROM purchases WHERE payment_intent_id = '${begunBody.paymentIntentId}'`)[0];
  check(begun.status() === 200 && taken.status === 200 && Boolean(bought?.stripe_transfer_id) && begunBody.paymentIntentId !== startedBody.paymentIntentId,
    `${what}: bought by card, and the seller sent their share by a Transfer (${begun.status()} ${taken.status} ${JSON.stringify(bought)})`);
  return { intent: begunBody.paymentIntentId, settled, row: bought, charged: bought.total_cents + (bought.card_charge_cents || 0) + (bought.tax_cents || 0), share: bought.total_cents - bought.commission_cents };
}
const FEE = 1500;
const lostSale = await buyBench('a second sale');
const lostDispute = (status) => ({
  id: 'dp_walk_bench_lost', object: 'dispute', payment_intent: lostSale.intent, charge: lostSale.settled.latest_charge, amount: lostSale.charged, currency: 'usd',
  status, reason: 'product_not_received', balance_transactions: [{ amount: -lostSale.charged, fee: FEE, type: 'adjustment' }], evidence_details: { due_by: Math.floor(Date.now() / 1000) + 9 * 86400 },
});
const lostOpened = await deliverStripeEvent({ base, type: 'charge.dispute.funds_withdrawn', object: lostDispute('needs_response'), secret: WALK_WEBHOOK_SECRET });
state = await fakeState();
const lostReversal = state.reversals.filter((r) => r.transfer === lostSale.row.stripe_transfer_id);
check(lostOpened.status === 200 && lostReversal.length === 1 && lostReversal[0].amount === lostSale.share, `the second dispute opens and the seller's share of ${lostSale.share} is taken back (${lostOpened.status}, ${JSON.stringify(lostReversal.map((r) => r.amount))})`);
await sleep(1100); // the close is a later event than the opening
const lostClosed = await deliverStripeEvent({ base, type: 'charge.dispute.closed', object: lostDispute('lost'), secret: WALK_WEBHOOK_SECRET });
const debtRow = () => localSql("SELECT fee_cents, collected_cents, state, attempts, last_error FROM seller_debts WHERE dispute_id = 'dp_walk_bench_lost'")[0];
check(lostClosed.status === 200 && debtRow()?.fee_cents === FEE && debtRow().state === 'open' && debtRow().collected_cents === 0,
  `the dispute closes lost and the fee of ${FEE} is the seller's debt, nothing collected yet (${lostClosed.status}, ${JSON.stringify(debtRow())})`);
const lostRow = localSql(`SELECT recovery_state, recovered_cents, put_back_state FROM dispute_recoveries WHERE dispute_id = 'dp_walk_bench_lost'`)[0];
check(lostRow?.recovery_state === 'recovered' && lostRow.recovered_cents === lostSale.share && lostRow.put_back_state === null, `what was taken for the lost dispute stays taken: nothing is sent back (${JSON.stringify(lostRow)})`);
const debtReversals = (s) => s.reversals.filter((r) => typeof r.metadata?.debtFor === 'string');
// The seller's sale that still stands (the first, won) has nothing left in its Transfer (the money back was a new Transfer), and the
// seeded order before it carries a Transfer id the provider has never heard of. So there is nothing to take the fee from yet: the debt
// waits, the try is counted with its reason, and the unknown id does not stop the collector (it used to throw there, and a seller with
// one such old row would never have had a fee collected while their newer sales could not cover it).
await runCron();
state = await fakeState();
check(debtReversals(state).length === 0 && debtRow().state === 'open' && debtRow().collected_cents === 0 && debtRow().attempts === 1 && debtRow().last_error === 'no Transfer to take it from',
  `with no Transfer to take it from, the debt waits, counted, and nothing is reversed (${JSON.stringify(debtRow())})`);
const unknownAsked = state.calls.filter((c) => c.status === 404 && c.method === 'GET' && /^transfers\/tr_seed_/.test(c.path.replace(/^\/?v1\//, '').split('?')[0]));
check(unknownAsked.length >= 1, `the collector asked about the seeded order's Transfer, which the provider does not know, and went on (${unknownAsked.map((c) => c.path).join(', ') || 'not asked'})`);
// A third sale stands. The cron takes the fee from what the seller was sent for it: the fee and no more.
const laterSale = await buyBench('a third sale');
await runCron();
state = await fakeState();
const taken = debtReversals(state);
check(taken.length === 1 && taken[0].transfer === laterSale.row.stripe_transfer_id && taken[0].amount === FEE && taken[0].metadata.debtFor === `dp_walk_bench_lost:${bench.seller_id}`,
  `the fee is taken once, ${FEE} from the third sale's Transfer, marked with the debt (${JSON.stringify(taken.map((r) => ({ amount: r.amount, debtFor: r.metadata.debtFor })))})`);
check(debtRow().state === 'collected' && debtRow().collected_cents === FEE, `the debt is collected in full (${JSON.stringify(debtRow())})`);
check(sellerHolds(state) === share + laterSale.share - FEE, `by the fake's books the seller holds the first sale's ${share} and the third's ${laterSale.share} less the ${FEE} fee: ${share + laterSale.share - FEE} (${sellerHolds(state)})`);
await runCron();
state = await fakeState();
check(debtReversals(state).length === 1, 'another cron run takes nothing more');
console.log(`NOTE: the lost dispute in cents: charged ${lostSale.charged}, the seller's share ${lostSale.share} taken back at the opening, the provider's fee ${FEE} taken from a later sale; the seller holds ${sellerHolds(state)} in all`);

// 8. Nothing left this machine: every Stripe call was answered by the fake, the one refusal being the Transfer it was told to refuse.
// (The collector's questions about a seeded order's made-up Transfer are answered "not found", as Stripe would: step 7b.)
const refused = [...new Set(state.calls.filter((c) => c.status >= 400).map((c) => `${c.method} ${c.path.split('?')[0]} ${c.status}`))].filter((line) => !/^GET transfers\/tr_seed_\w+ 404$/.test(line));
check(state.calls.length > 0 && state.calls.every((c) => c.status < 500) && refused.length === 1 && refused[0] === 'POST transfers 400', `the fake answered every Stripe call; refused: ${refused.join('; ') || 'none'}`);
console.log('outbound requests the faked world refused (none reach the network):', JSON.stringify(state.refusedOutbound.map((r) => `${r.method} ${r.url}`)));
check(!state.refusedOutbound.some((r) => /stripe\.com/.test(r.url)), 'no request to Stripe fell through to the refusal list');

console.log(failures.length ? `FAIL: fake-stripe-dispute (${failures.length} failed)` : 'PASS: fake-stripe-dispute');
await end(failures.length ? 1 : 0);
