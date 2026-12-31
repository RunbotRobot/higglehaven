// #5543 (from the #5143 walk, higglehaven3): the real Worker running locally with every request it makes to Stripe answered by the fake in
// scripts/fake-stripe-lib.mjs, held in this process. No payment code is changed and nothing here can reach Stripe: the fake answers before the
// network, and every other outbound request is refused and listed in `refusedOutbound`.
//
//   npm run build && node scripts/local-fake-stripe.mjs        (then, in the same world, the page walks like any local world)
//
// It uses wrangler's own dev API with the repo's wrangler.jsonc and .dev.vars, so .dev.vars needs (throwaway local values, never real keys):
//   ADMIN_BOOTSTRAP_SECRET=local-dev-admin-secret   STRIPE_SECRET_KEY=sk_test_local_fake   STRIPE_PUBLISHABLE_KEY=pk_test_local_fake
//   STRIPE_WEBHOOK_SECRET=whsec_walk_local_not_a_secret   and whichever switch the walk is about (PAYMENT_CHOICE_ENABLED=true, TAB_PURCHASES_ENABLED=true, ...)
// Seed the world first, with Stripe NOT configured (the seed refuses otherwise): `npm run seed:local-world`, then add the keys above and start this.
// Do NOT use wrangler's `mockFetch` option: wrangler 4.152 declares it and does nothing, so the Worker's requests go to the real Stripe API.
// WALK_VARS (optional) is a JSON object of variables set on top of .dev.vars for this run only, so a script (e2e/fake-stripe-bank-payment.test.mjs)
// can start a faked world without writing the file: WALK_VARS='{"STRIPE_SECRET_KEY":"sk_test_local_fake","PAYMENT_CHOICE_ENABLED":"true"}'.
//
// Control, on CONTROL_PORT (default 8797), for the walk script:
//   GET  /state                       everything the fake holds, every call made to it, and every outbound request it refused
//   POST /pi/<id>    {...fields}      merge fields into a payment the fake holds
//   POST /settle/<id> {status}        'processing' | 'succeeded' | 'failed' (see settle in the library)
//   POST /setup/<id>  {refuses?}      the page saved a card on this SetupIntent (see saveCard in the library); an empty body takes /next-card's
//   POST /next-card   {refuses}       the next card saved is one that refuses every off-session payment ('card_declined' | 'authentication_required')
//   POST /balance     {available, pending}  the platform's balance in cents; a Transfer from the balance is refused while it is short (#5921, #5926)
//                     {funding, fingerprint, declinedAtSetup}   or, for the adult check at sign-up (#5646): a debit or prepaid card, "the same card"
//                                     as an earlier one (name the fingerprint twice), or a card the provider refuses outright
//   POST /fail-next  {path, message}  the next call whose path starts with `path` answers 400 with that message
//   POST /stop
//
// #5758: the model provider is faked here too (scripts/fake-tripo-lib.mjs), so a picture can be walked to a stored, wearable avatar through
// the real Worker: set TRIPO_API_KEY to any made-up text (WALK_VARS or .dev.vars) and the Worker's requests to openapi.tripo3d.ai are answered
// by the fake; a finished task's file is the repo's own crate (a model) or its rigged test avatar (a skeleton, or a skeleton with clips).
//   GET  /tripo/state                 the tasks the fake holds and every call the Worker made to it
//   POST /tripo/next  {for, ...}      how the next call or task of one kind goes, once (see queue in the library): {for:'rig-check', riggable:false},
//                                     {for:'rig', status:'failed'}, {for:'image-to-model', refuse:{code:2010, message:'Insufficient balance', httpStatus:403}}
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createFakeStripe } from './fake-stripe-lib.mjs';
import { createFakeTripo, FAKE_TRIPO_API_HOST, FAKE_TRIPO_OUTPUT_HOST } from './fake-tripo-lib.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(REPO); // wrangler's custom build step runs relative to the working directory
const PORT = Number(process.env.WALK_PORT || 8787);
const CONTROL_PORT = Number(process.env.WALK_CONTROL_PORT || 8797);
// -> the bindings for unstable_startWorker from WALK_VARS; a value that is not text is refused, so a typo cannot become "[object Object]".
function walkVarBindings(json) {
  if (!json) return {};
  const vars = JSON.parse(json);
  if (!vars || typeof vars !== 'object' || Array.isArray(vars)) throw new Error('WALK_VARS must be a JSON object of name: text');
  return Object.fromEntries(Object.entries(vars).map(([name, value]) => {
    if (typeof value !== 'string') throw new Error(`WALK_VARS.${name} must be text`);
    return [name, { type: 'plain_text', value }];
  }));
}

async function main() {
  const { unstable_startWorker } = await import('wrangler');
  const { Response } = await import('miniflare');
  const fake = createFakeStripe();
  const { state } = fake;

  // #5758: the model provider's stand-in, and the files a finished task's address stands for (read once).
  const tripo = createFakeTripo();
  const tripoFiles = {
    model: await readFile(path.join(REPO, 'public/models/crate.glb')),
    rigged: await readFile(path.join(REPO, 'e2e/fixtures/test-rigged-avatar.glb')),
    animated: await readFile(path.join(REPO, 'e2e/fixtures/test-rigged-avatar.glb')),
  };

  async function outboundService(request) {
    const url = new URL(request.url);
    if (url.hostname === FAKE_TRIPO_API_HOST) {
      const isMultipart = (request.headers.get('content-type') || '').startsWith('multipart/');
      // A multipart body is read and dropped (the picture goes nowhere); a JSON body is handed over as text.
      const text = request.method === 'GET' ? '' : isMultipart ? (await request.arrayBuffer(), '') : await request.text();
      const [status, body] = tripo.handle({ method: request.method, path: url.pathname, body: text, isMultipart });
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }
    if (url.hostname === FAKE_TRIPO_OUTPUT_HOST) {
      const kind = request.method === 'GET' ? tripo.outputKind(url.pathname) : null;
      if (!kind) return new Response('not found', { status: 404 });
      return new Response(tripoFiles[kind], { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
    }
    if (url.hostname !== 'api.stripe.com') {
      state.refusedOutbound.push({ at: new Date().toISOString(), method: request.method, url: `${url.origin}${url.pathname}` });
      return new Response(JSON.stringify({ error: 'the faked local world refuses every outbound request but the ones it fakes (Stripe, the model provider)' }), { status: 502, headers: { 'content-type': 'application/json' } });
    }
    const [status, body] = fake.handle({
      method: request.method,
      path: `${url.pathname.replace(/^\/v1\//, '')}${url.search}`,
      body: request.method === 'GET' ? '' : await request.text(),
      idempotencyKey: request.headers.get('idempotency-key'),
      stripeAccount: request.headers.get('stripe-account'),
    });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }

  const worker = await unstable_startWorker({
    config: path.join(REPO, 'wrangler.jsonc'),
    bindings: walkVarBindings(process.env.WALK_VARS),
    dev: { outboundService, server: { hostname: '127.0.0.1', port: PORT }, inspector: false, watch: false, persist: path.join(REPO, '.wrangler/state') },
  });
  await worker.ready;
  console.log('worker ready at', String(await worker.url));

  http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || '{}') : {};
    // `connection: close`: a walk script often blocks for seconds between two control calls (a synchronous local SQL read), and a kept-alive
    // socket this server has since closed is then reused by the script's next fetch, which fails ("fetch failed", 3 runs of 3 in CI on
    // #5653). One connection a call costs nothing here.
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json', connection: 'close' }); response.end(JSON.stringify(value, null, 1)); };
    const url = new URL(request.url, 'http://x');
    if (url.pathname === '/state') return send(200, state);
    if (url.pathname === '/tripo/state') return send(200, tripo.state);
    if (url.pathname === '/tripo/next' && request.method === 'POST') {
      try { tripo.queue(body); } catch (error) { return send(400, { error: error.message }); }
      return send(200, { ok: true });
    }
    if (url.pathname === '/fail-next' && request.method === 'POST') { state.failNext.push(body); return send(200, { ok: true }); }
    const pi = url.pathname.match(/^\/pi\/(.+)$/);
    if (pi && request.method === 'POST') {
      const held = state.intents[pi[1]];
      if (!held) return send(404, { error: 'no such payment' });
      Object.assign(held, body);
      return send(200, held);
    }
    const settle = url.pathname.match(/^\/settle\/(.+)$/);
    if (settle && request.method === 'POST') {
      const held = fake.settle(settle[1], body.status);
      return held ? send(200, held) : send(404, { error: 'no such payment' });
    }
    const setup = url.pathname.match(/^\/setup\/(.+)$/);
    if (setup && request.method === 'POST') {
      const held = fake.saveCard(setup[1], Object.keys(body).length ? body : undefined);
      return held ? send(200, held) : send(404, { error: 'no such card set-up' });
    }
    if (url.pathname === '/next-card' && request.method === 'POST') { state.nextCard = body; return send(200, { ok: true }); }
    // #5921: the platform's balance, as a walk needs it to stand ({ available, pending } in cents): a Transfer from the balance is refused while it is short.
    if (url.pathname === '/balance' && request.method === 'POST') { Object.assign(state.balance, body); return send(200, state.balance); }
    // #5910: a connected account's own balance (cents), tracked from now on: Transfers to it add, reversals and payouts take away. `{ account, available }`.
    if (url.pathname === '/account-balance' && request.method === 'POST') { state.accountBalances[body.account] = Number(body.available) || 0; return send(200, state.accountBalances); }
    // #5910: what a payout became at the provider (`paid`, `failed`, `canceled`).
    const payoutStatus = url.pathname.match(/^\/payout\/(.+)$/);
    if (payoutStatus && request.method === 'POST') { const po = state.payouts[payoutStatus[1]]; if (!po) return send(404, { error: 'no such payout' }); po.status = body.status; return send(200, po); }
    if (url.pathname === '/stop') { send(200, { ok: true }); await worker.dispose(); process.exit(0); }
    return send(404, { error: 'not found' });
  }).listen(CONTROL_PORT, '127.0.0.1', () => console.log('control on', CONTROL_PORT));
}
main().catch((err) => { console.error('fake-Stripe server failed:', err); process.exit(1); });
