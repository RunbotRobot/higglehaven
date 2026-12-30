// #6043 (leaf of #6031): the daily budget for building from a prompt, and the one place the route's model and quality are named.
//
// Building from a prompt (POST /api/catalog/concept-image) is a metered provider call. Before this, the only limit was ten a builder
// every fifteen minutes: up to 960 a day for one builder and no ceiling for the platform. A cost that can grow without a bound is the one
// thing the money decisions rule out, so the platform now has a day's cap, stated in dollars, and each builder a share of it.
//
// The dollar figure is an ASSUMED price per image. No current price was readable from the provider's pages on 2026-12-30 (the model the
// route asked for was shut down on 2026-10-23 and the replacement's page gives none), so the assumption is the highest published tier of
// the old model at 1024x1024 (17 cents), which can only make the cap stricter than the real spend. Whoever switches this on reads the
// provider's current price and sets CONCEPT_IMAGE_ASSUMED_CENTS; the day's count then follows. Nothing here changes who can switch
// the provider on: that is the owner's (a key, and the model).
import { HttpError } from './http.js';
import { dailyQuotaRefusal } from './rate-limit.js';

// The model and quality the route asks for. One constant each, so a provider's change of model is one line. gpt-image-1 is the name the
// route has always used; the provider reports it shut down on 2026-10-23, so it must be replaced from the provider's page when the owner
// picks the model. Quality is named (it was left to the provider's default, which no page states): the concept image only has to be matched
// against the catalog by colour, so a middle tier is enough.
export const CONCEPT_IMAGE_MODEL = 'gpt-image-1';
export const CONCEPT_IMAGE_QUALITY = 'medium';

export const CONCEPT_IMAGE_ASSUMED_CENTS = 17; // per image, see above
export const CONCEPT_IMAGE_DAILY_CAP_CENTS = 500; // the platform's day: $5.00
export const CONCEPT_IMAGE_PLATFORM_DAILY_MAX = Math.floor(CONCEPT_IMAGE_DAILY_CAP_CENTS / CONCEPT_IMAGE_ASSUMED_CENTS); // 29
export const CONCEPT_IMAGE_BUILDER_DAILY_MAX = 5;

const PLATFORM_SCOPE = '*';
const dayOf = (now) => new Date(now).toISOString().slice(0, 10);

// One more image for `scope` today, unless that would pass `max`. D1 returns no row when the conflict clause's WHERE is false.
async function takeOne(db, day, scope, max) {
  const { results } = await db.prepare(`
    INSERT INTO concept_image_daily (day, scope, count) VALUES (?1, ?2, 1)
    ON CONFLICT (day, scope) DO UPDATE SET count = count + 1 WHERE count < ?3
    RETURNING count
  `).bind(day, scope, max).all();
  return results.length > 0;
}

async function giveBack(db, day, scope) {
  await db.prepare('UPDATE concept_image_daily SET count = count - 1 WHERE day = ? AND scope = ? AND count > 0').bind(day, scope).run();
}

// Reserves one image for this builder before the provider is called. Refuses in our words, with the limit and when it lifts.
// Returns a `release` to call when the provider did not produce an image, so a failed call does not use up anyone's day.
export async function reserveConceptImage(db, builderId, now = Date.now()) {
  const day = dayOf(now);
  if (!(await takeOne(db, day, PLATFORM_SCOPE, CONCEPT_IMAGE_PLATFORM_DAILY_MAX))) {
    // Not a 429 (that is one person's limit, worded from its numbers): the service itself is used up for the day, in our sentence.
    throw new HttpError(`Building from a prompt is used up for today: higglehaven makes ${CONCEPT_IMAGE_PLATFORM_DAILY_MAX} of these a day between everyone. It opens again at midnight UTC.`, 503);
  }
  if (!(await takeOne(db, day, builderId, CONCEPT_IMAGE_BUILDER_DAILY_MAX))) {
    await giveBack(db, day, PLATFORM_SCOPE);
    dailyQuotaRefusal(CONCEPT_IMAGE_BUILDER_DAILY_MAX, now); // a 429 carrying { limit, windowSeconds: 86400, retryAfterSeconds }
  }
  return {
    release: async () => {
      await giveBack(db, day, builderId);
      await giveBack(db, day, PLATFORM_SCOPE);
    },
  };
}
