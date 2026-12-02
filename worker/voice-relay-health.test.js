// #4955: the voice relay's health check. A fake TCP socket stands in for coturn so no test needs a network: it answers
// the STUN binding request it is sent, or does not.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin } from './test-helpers.js';
import {
  parseRelayAddress, stunBindingRequest, isStunAnswer, probeRelay, runVoiceRelayCheck, RELAY_CHECK_MIN_INTERVAL_MS,
} from './lib/voice-relay-health.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

// A socket that reads our request and answers with `respond(request)` (bytes), or never answers.
function fakeSocket({ respond, opened = Promise.resolve(), failOpen = null }) {
  let request = null;
  const chunks = [];
  let wake = null;
  return {
    opened: failOpen ? Promise.reject(failOpen) : opened,
    writable: {
      getWriter: () => ({
        write: async (bytes) => {
          request = bytes;
          const answer = respond ? respond(request) : null;
          if (answer) { chunks.push(answer); wake?.(); }
        },
        releaseLock() {},
      }),
    },
    readable: {
      getReader: () => ({
        read: () => new Promise((resolve) => {
          const next = () => (chunks.length ? resolve({ value: chunks.shift(), done: false }) : (wake = next));
          next();
        }),
      }),
    },
    close() { this.closed = true; },
  };
}

// A binding success (or error) response to the request it is given: the same transaction id after the magic cookie.
function answerTo(request, type = 0x0101) {
  const reply = new Uint8Array(20);
  reply[0] = type >> 8;
  reply[1] = type & 0xff;
  reply.set(request.slice(4, 20), 4);
  return reply;
}

const connectTo = (socketOptions) => () => fakeSocket(socketOptions);
const URL = 'turn:relay.example.test:3478?transport=udp';

describe('parseRelayAddress', () => {
  it('reads turn and turns addresses, with the default ports', () => {
    expect(parseRelayAddress('turn:relay.example.test:3478?transport=udp')).toEqual({ hostname: 'relay.example.test', port: 3478, secure: false });
    expect(parseRelayAddress('turn:relay.example.test')).toEqual({ hostname: 'relay.example.test', port: 3478, secure: false });
    expect(parseRelayAddress('turns:relay.example.test')).toEqual({ hostname: 'relay.example.test', port: 5349, secure: true });
    expect(parseRelayAddress('turn:[2001:db8::1]:3479')).toEqual({ hostname: '2001:db8::1', port: 3479, secure: false });
  });
  it('is null for anything else', () => {
    for (const bad of ['', undefined, 'stun:stun.l.google.com:19302', 'https://x.test', 'turn:host:99999', 'turn:']) {
      expect(parseRelayAddress(bad)).toBeNull();
    }
  });
});

describe('the STUN request and answer', () => {
  it('builds a 20-byte binding request with the magic cookie and answers only to its own transaction id', () => {
    const { message, txid } = stunBindingRequest();
    expect(message.length).toBe(20);
    expect([...message.slice(0, 2)]).toEqual([0, 1]);
    expect([...message.slice(4, 8)]).toEqual([0x21, 0x12, 0xa4, 0x42]);
    expect(isStunAnswer(answerTo(message), txid)).toBe(true);
    expect(isStunAnswer(answerTo(message, 0x0111), txid)).toBe(true); // an error response is still a STUN server speaking
    expect(isStunAnswer(answerTo(message, 0x0001), txid)).toBe(false); // not a response
    expect(isStunAnswer(answerTo(stunBindingRequest().message), txid)).toBe(false); // somebody else's transaction
    expect(isStunAnswer(new Uint8Array(5), txid)).toBe(false);
  });
});

describe('probeRelay', () => {
  it('answering: the relay answers the binding request', async () => {
    expect(await probeRelay(URL, { connect: connectTo({ respond: (request) => answerTo(request) }) })).toBe('answering');
  });
  it('error: a server that answers with something that is not STUN', async () => {
    expect(await probeRelay(URL, { connect: connectTo({ respond: () => new Uint8Array(20).fill(7) }) })).toBe('error');
  });
  it('refused: the connection is refused', async () => {
    expect(await probeRelay(URL, { connect: connectTo({ failOpen: new Error('Connection refused') }) })).toBe('refused');
  });
  it('error: any other failure to connect', async () => {
    expect(await probeRelay(URL, { connect: connectTo({ failOpen: new Error('Network connection lost') }) })).toBe('error');
  });
  it('timeout: it connects and then says nothing', async () => {
    expect(await probeRelay(URL, { connect: connectTo({ respond: null }), timeoutMs: 30 })).toBe('timeout');
  });
  it('timeout: it never finishes connecting', async () => {
    expect(await probeRelay(URL, { connect: connectTo({ opened: new Promise(() => {}) }), timeoutMs: 30 })).toBe('timeout');
  });
  it('error: an address that is not a turn address', async () => {
    expect(await probeRelay('https://relay.example.test', { connect: connectTo({}) })).toBe('error');
  });
});

describe('runVoiceRelayCheck', () => {
  const row = () => env.DB.prepare('SELECT * FROM voice_relay_health WHERE id = 1').first();
  const logs = async () => (await env.DB.prepare("SELECT detail_json, admin_user_id FROM admin_action_log WHERE action_type = 'voice_relay_state' ORDER BY created_at, rowid").all()).results
    .map((r) => ({ ...JSON.parse(r.detail_json), admin: r.admin_user_id }));
  const answering = { connect: connectTo({ respond: (request) => answerTo(request) }) };
  const refusing = { connect: connectTo({ failOpen: new Error('Connection refused') }) };
  let clock = Date.parse('2026-12-01T00:00:00Z');
  const at = (minutes) => ({ now: clock + minutes * 60_000 });

  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM voice_relay_health').run();
    await env.DB.prepare("DELETE FROM admin_action_log WHERE action_type = 'voice_relay_state'").run();
    env.TURN_SERVER_URL = URL;
  });

  it('is skipped, saying so in the row, when no relay is configured', async () => {
    delete env.TURN_SERVER_URL;
    expect(await runVoiceRelayCheck(env, { ...answering, ...at(0) })).toBe('not_configured');
    expect(await row()).toMatchObject({ state: 'not_configured', last_ok_at: null, failing_since: null });
    expect(await logs()).toEqual([]);
  });

  it('records an answering relay with the time, and logs nothing for a first good check', async () => {
    expect(await runVoiceRelayCheck(env, { ...answering, ...at(0) })).toBe('answering');
    expect(await row()).toMatchObject({ state: 'answering', checked_at: '2026-12-01T00:00:00.000Z', last_ok_at: '2026-12-01T00:00:00.000Z', failing_since: null });
    expect(await logs()).toEqual([]);
  });

  it('never checks more often than every fifteen minutes', async () => {
    await runVoiceRelayCheck(env, { ...answering, ...at(0) });
    expect(await runVoiceRelayCheck(env, { ...refusing, ...at(10) })).toBeNull();
    expect((await row()).state).toBe('answering');
    expect(RELAY_CHECK_MIN_INTERVAL_MS).toBe(15 * 60_000);
    expect(await runVoiceRelayCheck(env, { ...refusing, ...at(15) })).toBe('refused');
  });

  it('logs one line when it stops answering and one when it answers again, and keeps since when it has failed', async () => {
    await runVoiceRelayCheck(env, { ...answering, ...at(0) });
    await runVoiceRelayCheck(env, { ...refusing, ...at(20) });
    expect(await row()).toMatchObject({ state: 'refused', last_ok_at: '2026-12-01T00:00:00.000Z', failing_since: '2026-12-01T00:20:00.000Z' });
    await runVoiceRelayCheck(env, { connect: connectTo({ respond: null }), timeoutMs: 20, ...at(40) });
    expect(await row()).toMatchObject({ state: 'timeout', failing_since: '2026-12-01T00:20:00.000Z' }); // still failing since the first miss
    await runVoiceRelayCheck(env, { ...answering, ...at(60) });
    expect(await row()).toMatchObject({ state: 'answering', last_ok_at: '2026-12-01T01:00:00.000Z', failing_since: null });
    expect(await logs()).toEqual([
      { from: 'answering', to: 'refused', admin: null },
      { from: 'timeout', to: 'answering', admin: null },
    ]);
  });

  it('logs a relay that is already failing the first time it is asked', async () => {
    await runVoiceRelayCheck(env, { ...refusing, ...at(0) });
    expect(await logs()).toEqual([{ from: null, to: 'refused', admin: null }]);
  });
});

describe('GET /api/admin-voice-relay', () => {
  it('is for admins only', async () => {
    const builder = await signupBuilder('relay-line-builder');
    expect((await api('/admin-voice-relay')).response.status).toBeGreaterThanOrEqual(401);
    expect((await api('/admin-voice-relay', builder.session())).response.status).toBeGreaterThanOrEqual(401);
  });
  it('gives the row for the dashboard line, or says nothing has been checked', async () => {
    const admin = await signupAdmin('relay-line-admin');
    await env.DB.prepare('DELETE FROM voice_relay_health').run();
    env.TURN_SERVER_URL = URL;
    expect((await api('/admin-voice-relay', admin.session())).body).toEqual({ configured: true, state: null, checkedAt: null, lastOkAt: null, failingSince: null });
    await env.DB.prepare("INSERT INTO voice_relay_health (id, checked_at, state, last_ok_at, failing_since) VALUES (1, '2026-12-01T00:20:00.000Z', 'refused', '2026-12-01T00:00:00.000Z', '2026-12-01T00:20:00.000Z')").run();
    expect((await api('/admin-voice-relay', admin.session())).body).toEqual({
      configured: true, state: 'refused', checkedAt: '2026-12-01T00:20:00.000Z', lastOkAt: '2026-12-01T00:00:00.000Z', failingSince: '2026-12-01T00:20:00.000Z',
    });
    delete env.TURN_SERVER_URL;
    expect((await api('/admin-voice-relay', admin.session())).body.configured).toBe(false);
  });
});
