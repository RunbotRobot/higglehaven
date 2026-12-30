// #6043 (leaf of #6031): the daily budget for building from a prompt. The provider is faked (a stubbed fetch); no key is ever real.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  reserveConceptImage, CONCEPT_IMAGE_BUILDER_DAILY_MAX, CONCEPT_IMAGE_PLATFORM_DAILY_MAX, CONCEPT_IMAGE_DAILY_CAP_CENTS, CONCEPT_IMAGE_ASSUMED_CENTS,
} from './lib/concept-image-budget.js';
import { api, signupBuilder } from './test-helpers.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; env.OPENAI_API_KEY = undefined; });

const DAY = Date.parse('2027-01-05T12:00:00Z');
const countFor = async (day, scope) => (await env.DB.prepare('SELECT count FROM concept_image_daily WHERE day = ? AND scope = ?').bind(day, scope).first())?.count ?? 0;

describe('the day\'s budget for prompt images', () => {
  it('states the cap in dollars and the count follows from the assumed price', () => {
    expect(CONCEPT_IMAGE_PLATFORM_DAILY_MAX).toBe(Math.floor(CONCEPT_IMAGE_DAILY_CAP_CENTS / CONCEPT_IMAGE_ASSUMED_CENTS));
    expect(CONCEPT_IMAGE_PLATFORM_DAILY_MAX * CONCEPT_IMAGE_ASSUMED_CENTS).toBeLessThanOrEqual(CONCEPT_IMAGE_DAILY_CAP_CENTS);
  });

  it('refuses a builder past their own count, in words with the limit and when it lifts, and takes nothing from the platform for it', async () => {
    for (let n = 0; n < CONCEPT_IMAGE_BUILDER_DAILY_MAX; n += 1) await reserveConceptImage(env.DB, 'builder-own', DAY);
    const before = await countFor('2027-01-05', '*');
    const refused = await reserveConceptImage(env.DB, 'builder-own', DAY).catch((error) => error);
    expect(refused.status).toBe(429);
    expect(refused.extra).toMatchObject({ limit: CONCEPT_IMAGE_BUILDER_DAILY_MAX, windowSeconds: 86400 });
    expect(refused.extra.retryAfterSeconds).toBeGreaterThan(0);
    expect(refused.extra.retryAfterSeconds).toBeLessThanOrEqual(86400);
    expect(await countFor('2027-01-05', '*')).toBe(before);
    // Another builder is not affected, and a new day starts at nothing.
    await expect(reserveConceptImage(env.DB, 'builder-other', DAY)).resolves.toBeTruthy();
    await expect(reserveConceptImage(env.DB, 'builder-own', DAY + 24 * 60 * 60 * 1000)).resolves.toBeTruthy();
  });

  it('refuses everyone once the platform\'s day is spent, and a release gives the image back', async () => {
    const day = Date.parse('2027-02-01T12:00:00Z');
    const held = [];
    for (let n = 0; n < CONCEPT_IMAGE_PLATFORM_DAILY_MAX; n += 1) held.push(await reserveConceptImage(env.DB, `fill-${n}`, day));
    const refused = await reserveConceptImage(env.DB, 'latecomer', day).catch((error) => error);
    expect(refused.status).toBe(503);
    expect(refused.message).toMatch(new RegExp(`${CONCEPT_IMAGE_PLATFORM_DAILY_MAX} of these a day`));
    expect(refused.message).toMatch(/midnight UTC/);
    expect(await countFor('2027-02-01', 'latecomer')).toBe(0);
    await held[0].release();
    await expect(reserveConceptImage(env.DB, 'latecomer', day)).resolves.toBeTruthy();
  });
});

describe('the route takes the budget before the provider is called and gives it back on a failed call', () => {
  const ask = (builder, prompt = 'a cozy wooden bench') => api('/catalog/concept-image', builder.session({ method: 'POST', body: JSON.stringify({ prompt }) }));
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  it('does not use the budget when no key is set, and uses one image of it for each image made', async () => {
    const builder = await signupBuilder('concept-budget-route');
    const today = new Date().toISOString().slice(0, 10);
    expect((await ask(builder)).response.status).toBe(503);
    expect(await countFor(today, builder.builderId)).toBe(0);

    env.OPENAI_API_KEY = 'sk-test-not-real';
    const seen = [];
    globalThis.fetch = async (input, init) => {
      if (String(input).startsWith('https://api.openai.com/')) {
        seen.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ data: [{ b64_json: png }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return originalFetch(input, init);
    };
    const made = await ask(builder, 'a cozy wooden bench one');
    expect(made.response.status).toBe(201);
    expect(seen[0]).toMatchObject({ size: '1024x1024', n: 1 });
    expect(typeof seen[0].model).toBe('string');
    expect(typeof seen[0].quality).toBe('string');
    expect(await countFor(today, builder.builderId)).toBe(1);
  });

  it('gives the image back when the provider fails, and refuses with the limit once the builder\'s own count is spent', async () => {
    const builder = await signupBuilder('concept-budget-refused');
    const today = new Date().toISOString().slice(0, 10);
    env.OPENAI_API_KEY = 'sk-test-not-real';
    globalThis.fetch = async (input, init) => (String(input).startsWith('https://api.openai.com/')
      ? new Response(JSON.stringify({ error: { message: 'The model `gpt-image-1` has been shut down' } }), { status: 404, headers: { 'content-type': 'application/json' } })
      : originalFetch(input, init));
    const failed = await ask(builder);
    expect(failed.response.status).toBe(502);
    expect(JSON.stringify(failed.body)).not.toMatch(/shut down|gpt-image/); // the provider's words never reach a person
    expect(await countFor(today, builder.builderId)).toBe(0);

    globalThis.fetch = async (input, init) => (String(input).startsWith('https://api.openai.com/')
      ? new Response(JSON.stringify({ data: [{ b64_json: png }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      : originalFetch(input, init));
    for (let n = 0; n < CONCEPT_IMAGE_BUILDER_DAILY_MAX; n += 1) expect((await ask(builder, `bench number ${n}`)).response.status).toBe(201);
    const over = await ask(builder, 'one too many');
    expect(over.response.status).toBe(429);
    expect(over.body).toMatchObject({ limit: CONCEPT_IMAGE_BUILDER_DAILY_MAX, windowSeconds: 86400 });
  });
});
