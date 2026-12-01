// #4955: a health check for the voice relay (coturn on one small Google Cloud server, TURN_SERVER_URL). If the server
// stops (a billing lapse, a crash, a changed address) GET /voice/ice-config keeps handing out its address and calls that
// need the relay fail silently. This asks the relay, on the scheduled handler, whether it answers, keeps one row, and the
// admin dashboard shows one line from it. No email and no alert channel ("Open items live in the owner's todo list"): the
// dashboard and the admin log only.
//
// What it can and cannot prove: a TCP connection to the relay's host and port (coturn listens on TCP 3478 as well as UDP)
// followed by a STUN binding request over it, answered with a binding response. That proves the server is up and speaking
// STUN at that address. It does NOT prove UDP relaying works (a firewall that closes UDP, or a coturn built without its
// relay ports, would still answer here), and it says nothing about the credentials. Workers cannot open UDP sockets, so the
// TCP listener is the one thing there is to ask.
import { json, HttpError } from './http.js';
import { requireAdminOrViewer } from './auth.js';
import { adminActionLogStatement } from './admin-log.js';

// The scheduled handler runs every ten minutes; a check is never made more often than this, so in practice it is every other run.
export const RELAY_CHECK_MIN_INTERVAL_MS = 15 * 60 * 1000;
export const RELAY_CHECK_TIMEOUT_MS = 5000;

const STUN_MAGIC = [0x21, 0x12, 0xa4, 0x42];

// "turn:host:3478?transport=udp" -> { hostname, port, secure }. Null when it is not a turn: or turns: address.
export function parseRelayAddress(url) {
  const match = /^(turns?):(\[[^\]]+\]|[^:?/]+)(?::(\d{1,5}))?(?:\?.*)?$/i.exec(String(url ?? '').trim());
  if (!match) return null;
  const secure = match[1].toLowerCase() === 'turns';
  const port = match[3] ? Number(match[3]) : (secure ? 5349 : 3478);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { hostname: match[2].replace(/^\[|\]$/g, ''), port, secure };
}

// A STUN binding request (RFC 5389): type 0x0001, no attributes, the magic cookie and a random 12-byte transaction id.
export function stunBindingRequest(txid = crypto.getRandomValues(new Uint8Array(12))) {
  const message = new Uint8Array(20);
  message[1] = 0x01;
  message.set(STUN_MAGIC, 4);
  message.set(txid, 8);
  return { message, txid };
}

// Whether `bytes` begin a STUN answer to our request: a binding success (0x0101) or error (0x0111) response carrying our
// transaction id. Either one means a STUN server is there and speaking.
export function isStunAnswer(bytes, txid) {
  if (!bytes || bytes.length < 20) return false;
  const type = (bytes[0] << 8) | bytes[1];
  if (type !== 0x0101 && type !== 0x0111) return false;
  for (let i = 0; i < 4; i++) if (bytes[4 + i] !== STUN_MAGIC[i]) return false;
  for (let i = 0; i < 12; i++) if (bytes[8 + i] !== txid[i]) return false;
  return true;
}

function classifyError(error) {
  return /refus/i.test(String(error?.message ?? error)) ? 'refused' : 'error';
}

// 'answering' | 'refused' | 'timeout' | 'error'. `connect` is injectable so a test needs no network.
// The workers runtime module is loaded only when a probe really runs: Node's import check (scripts/check-worker-imports.mjs) cannot resolve a cloudflare: specifier.
async function workersConnect(...args) {
  const { connect } = await import('cloudflare:sockets');
  return connect(...args);
}

export async function probeRelay(url, { connect = null, timeoutMs = RELAY_CHECK_TIMEOUT_MS } = {}) {
  const address = parseRelayAddress(url);
  if (!address) return 'error';
  let socket = null;
  let timer = null;
  const work = (async () => {
    const open = connect ?? workersConnect;
    socket = await open({ hostname: address.hostname, port: address.port }, { secureTransport: address.secure ? 'on' : 'off', allowHalfOpen: false });
    await socket.opened;
    const { message, txid } = stunBindingRequest();
    const writer = socket.writable.getWriter();
    await writer.write(message);
    writer.releaseLock();
    const reader = socket.readable.getReader();
    let received = new Uint8Array(0);
    while (received.length < 20) {
      const { value, done } = await reader.read();
      if (done) break;
      const next = new Uint8Array(received.length + value.length);
      next.set(received);
      next.set(value, received.length);
      received = next;
    }
    return isStunAnswer(received, txid) ? 'answering' : 'error';
  })().catch(classifyError);
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
    try { socket?.close(); } catch { /* already closed */ }
  }
}

const groupOf = (state) => (state === 'answering' ? 'answering' : state === 'not_configured' ? 'not_configured' : 'failing');

// One check on the scheduled handler. Skipped when the last one is newer than RELAY_CHECK_MIN_INTERVAL_MS. Keeps the one
// row, and writes one admin log line when the relay goes from answering to not (or back, or becomes configured), so the
// log reads as "stopped answering at, answering again at", never one line per check.
export async function runVoiceRelayCheck(env, { connect, now = Date.now() } = {}) {
  if (!env?.DB) return null;
  const previous = await env.DB.prepare('SELECT checked_at, state, last_ok_at, failing_since FROM voice_relay_health WHERE id = 1').first();
  if (previous && now - Date.parse(previous.checked_at) < RELAY_CHECK_MIN_INTERVAL_MS) return null;
  const state = env.TURN_SERVER_URL ? await probeRelay(env.TURN_SERVER_URL, connect ? { connect } : {}) : 'not_configured';
  const nowIso = new Date(now).toISOString();
  const lastOkAt = state === 'answering' ? nowIso : (previous?.last_ok_at ?? null);
  const failingSince = groupOf(state) === 'failing' ? (previous?.failing_since ?? nowIso) : null;
  const statements = [env.DB.prepare(
    `INSERT INTO voice_relay_health (id, checked_at, state, last_ok_at, failing_since) VALUES (1, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET checked_at = excluded.checked_at, state = excluded.state,
       last_ok_at = excluded.last_ok_at, failing_since = excluded.failing_since`,
  ).bind(nowIso, state, lastOkAt, failingSince)];
  const changed = previous ? groupOf(previous.state) !== groupOf(state) : groupOf(state) === 'failing';
  if (changed) {
    statements.push(adminActionLogStatement(env.DB, null, 'voice_relay_state', 'voice_relay', 'turn', { from: previous?.state ?? null, to: state }));
  }
  await env.DB.batch(statements);
  return state;
}

// GET /api/admin-voice-relay: the one row, for the dashboard's line. A look-only admin may read it (nothing here is personal).
export async function handleAdminVoiceRelay(request, env, db) {
  await requireAdminOrViewer(request, db);
  if (request.method !== 'GET') throw new HttpError('Method not allowed', 405);
  const row = await db.prepare('SELECT checked_at, state, last_ok_at, failing_since FROM voice_relay_health WHERE id = 1').first();
  return json({
    configured: Boolean(env?.TURN_SERVER_URL),
    state: row?.state ?? null,
    checkedAt: row?.checked_at ?? null,
    lastOkAt: row?.last_ok_at ?? null,
    failingSince: row?.failing_since ?? null,
  });
}
