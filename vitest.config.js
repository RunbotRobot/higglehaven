import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';
import { writeMigrationsManifest } from './scripts/generate-migrations-manifest.mjs';

export default defineConfig(async () => {
  // #3210: the Worker imports worker/migrations-manifest.json, which is
  // generated rather than committed, so make sure it exists (and is current)
  // even when vitest is run directly instead of through `npm test`.
  writeMigrationsManifest();
  const migrations = await readD1Migrations('./migrations');

  return {
    plugins: [
      cloudflareTest({
        main: './worker/index.js',
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          // A fixed, known secret so the test suite can exercise admin-
          // gated endpoints (see migrations/0055_admin_role.sql,
          // handleAdminBootstrap) without ever configuring a real one —
          // same "test env gets its own deterministic value" reasoning
          // this config already uses for TEST_MIGRATIONS.
          // #4603: wrangler.jsonc switches shipping costs on for the live Worker; the tests mean "off unless a test sets it", so the suite starts with it off.
          bindings: { TEST_MIGRATIONS: migrations, ADMIN_BOOTSTRAP_SECRET: 'test-admin-bootstrap-secret', BASKET_CHECKOUT_ENABLED: 'false', SHIPPING_COSTS_ENABLED: 'false', PAYOUTS_REQUIRED_TO_CHARGE: 'false', SIGNED_OUT_WORLD_CLOSED: 'false', SHOP_INSTANCES_CACHE_TTL_S: '0', LEGAL_PAGES_PUBLIC: 'false', LOOSE_TEST_USERNAMES: 'true', PAYMENT_CHOICE_ENABLED: 'false', SALES_TAX_ENABLED: 'false', BANK_PRICE_MODEL_ENABLED: 'false', SELLER_PAYOUT_SCHEDULE_ENABLED: 'false' }, // #5910: wrangler.jsonc switches the seller payout rule on for the live Worker; the suite starts with it off and a file about the rule sets env.SELLER_PAYOUT_SCHEDULE_ENABLED itself; // #5817: the price model's switch is pinned off here before wrangler.jsonc ever turns it on; a file about the model sets env.BANK_PRICE_MODEL_ENABLED itself; // #1402: wrangler.jsonc switches Washington sales tax on for the live Worker; the suite starts with it off and the sales tax files set env.SALES_TAX_ENABLED themselves; // #5143: wrangler.jsonc switches paying by bank (and the 3%) on for the live Worker; the suite starts with it off and the files about it set env.PAYMENT_CHOICE_ENABLED themselves; // #4666: wrangler.jsonc switches paying a cart on for the live Worker; the suite starts with it off and the basket files turn it on themselves; #5160: the many fixtures that price a product for a seller with no payout account; worker/payouts-to-charge.test.js turns the rule on; #5150: most suites read the public routes signed out, worker/signed-out-world.test.js turns the closure on; #4983: the legal pages start hidden, worker/legal-pages.test.js and worker/email-legal-footer.test.js set the switch themselves; #5501: usernames are letters and numbers only on the real site, but the many fixtures sign up under readable labels with dashes, so the suite starts loose (this binding exists only here) and worker/username-rules-routes.test.js turns the real rule on
        },
      }),
    ],
    test: {
      // src/**/*.test.js is for genuinely dependency-free frontend
      // modules only — nothing that loads a model via GLTFLoader/fetch,
      // or otherwise touches WebGL/DOM/network APIs, belongs here, since
      // this pool runs the workerd runtime, not a browser. Plain three.js
      // math classes (BufferGeometry, Vector3, ...) run fine under
      // workerd on their own, as src/meshCrop.test.js (#1463) shows — the
      // constraint is the browser-side model/rendering pipeline, not
      // "imports three.js" itself. That kind of frontend code stays
      // covered by e2e/ (Playwright) or manual verification instead, per
      // this project's established convention (see docs/API.md).
      // scripts/**/*.test.mjs
      // (#560) is a third category: standalone Node-side CLI/build
      // scripts (deliberately .mjs, matching those scripts' own
      // extension, since this whole config already runs under Node's
      // ESM loader regardless of the .js/.mjs split used elsewhere).
      include: ['worker/**/*.test.js', 'src/**/*.test.js', 'shared/**/*.test.js', 'scripts/**/*.test.mjs'], // shared/: found unrun under #5139, three files had never been part of the suite
      // A single worker/*.test.js file shares one D1 instance across its
      // own tests (one instance per test *file*, not per test), so a file
      // with enough tests accumulates real data that can make ordinary,
      // lightweight queries intermittently miss vitest's default 5000ms
      // per-test timeout. This used to be the whole (6683-line) worker/
      // index.test.js at once — see #385, where its ever-growing single
      // shared D1 instance eventually crashed CI outright with "Maximum
      // call stack size exceeded" rather than just timing out, once total
      // suite size crossed some threshold. It's now split into several
      // files by domain (worker-api/land/profiles/commerce/reviews/auth -- reviews-auth
      // was itself split in two by #4520 once its 126 tests had grown to ~650 s with every request
      // slowing as the file went on --
      // sharing worker/test-helpers.js) so each gets its own fresh
      // instance and the accumulation resets at every file boundary —
      // but the raised timeout stays as a global default rather than a
      // scattered per-test override, since a single busy file can still
      // reasonably approach it (one test already carries its own explicit
      // 20000ms override for a genuinely separate reason — a 40-request
      // concurrent burst — this matches that same value for consistency).
      testTimeout: 20000,
      // A file's beforeAll applies every migration to a fresh D1, and there are more each week: under vitest's default of
      // 10 s, three files timed out in set-up on one slow runner and skipped 278 tests between them (#6037).
      hookTimeout: 60000,
    },
  };
});
