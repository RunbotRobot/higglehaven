# higglehaven agent instructions

- Read `docs/SPEC.md` before making product-level decisions.
- Read `docs/API.md` before changing backend API behavior.
- Real account auth (signup/login) is built and live — see docs/API.md's
  "Authentication". **Correction (2026-10-25, higglehaven8):** this line
  used to also say "real payments and multiplayer are still not built" —
  that had already gone stale and was actively misleading every session
  that read it. Both are substantially built: buyer checkout charges real
  money via a real Stripe PaymentIntent (`createPurchaseCheckout`/
  `handlePurchaseFinalize` in `worker/lib/purchase-creation.js`), seller
  payouts and builder higgle-to-cash redemption go through Stripe Connect
  (`worker/lib/seller-payouts-tax.js`, `worker/lib/stripe-reinstatement.js`),
  and real-time other-avatar presence is rendered client-side
  (`worker/lib/social.js`'s `handlePresence`,
  `src/shop/presenceAndContent.js`'s `pollNearbyPresenceIfNeeded`/
  `shopOtherAvatars`), plus friends, DMs, and sign-posts. **Second
  correction (2026-11-03, higglehaven8, #3030):** the sentence that used
  to follow ("proximity voice chat and general text chat aren't built at
  all") had also gone stale — #2777 closed 4/4 on 2026-10-27;
  `src/shop/voiceChat.js` (WebRTC, 100 ft range with a volume ramp),
  `src/shop/nearbyChat.js`, and friend group voice channels all exist.
  This line has now gone stale twice, so re-verify against the code
  (grep, don't trust this paragraph) before relying on it. Gaps against
  docs/SPEC.md as of that audit: the far view (§1; the panoramic backdrop
  in #2377 was superseded on 2026-11-10 by real simplified models at
  every distance, #3412 tracking); the crowdsourced model pipeline
  (§4, #2846) and behavioral minor-detection (§6, #2845) and tax
  education content authoring (§7, #2841) — each blocked on an
  `[owner judgment needed]` sub-issue; friend "follow"/"stay with"
  group movement (§2, #1044, owner-gated); and mandatory NCMEC
  CyberTipline reporting (§6, #3031, owner/counsel-gated). **Third pass
  (2026-11-26, higglehaven8, #4283, SPEC §1-7 against the code):** also
  not built, each filed with a card: the engaged signal to nearby avatars
  (§2, #4390; the AFK half is settled by "A person's state is shown by the
  avatar itself"), the shopper-side version toggle (§3, #4391 leaf 2, decided
  to stay in Build), Draco/Basis compression and mesh-merge on save (§3,
  tracked under #4063/#4366), 30% withholding without a W-8BEN (§7, #4392),
  multi-currency higgles (§5, #4393), international shipping filter, zone
  costs and combined shipping (§5, #4394: decided 2026-11-27, the full plan is
  being built, leaves #4598 to #4605), builder-chosen
  ambient music (§6, #4395, owner-gated), and prompt mode built on an 8x8
  colour grid rather than CLIP (§3, #4396). Avatar-avatar crowding (§2) is
  now built (#4400). See
  "Proposing big feature work" below: build toward the unblocked ones the
  same way you'd pick up any other backlog item, broken into small
  pieces.
- Use plain `a` in internal code, database, file, and API names. Use accented
  spellings only in customer-facing display strings.
- Use Cloudflare free-tier-compatible designs.
- Run `npm test`, `npm run build`, and `git diff --check`.
- Adding a migration also needs `npm run generate:migration-checksums` (pins its
  SHA-256 in `scripts/migration-checksums.json`; `npm test` fails until you do),
  and never edit an already-merged migration -- the same check rejects it (#805).
- Commit each completed change.

## Looking at the live site as a person (#3428, #3430)

Every fleet session has its own account on the live site (`higglehaven3`,
`higglehaven10`, ...) and `scripts/live-site.mjs` drives it in the
pre-installed Chromium at the owner's phone size (390x844, touch; `--desktop`
for 1280x800). It signs in through the fleet login, runs the steps you chain on
the command line, and prints one JSON report: screenshot paths, console
errors, the page's first twenty console warnings (`consoleWarnings`, #6107: a model that failed to load, a version that could not be built), failed requests, request timings for the routes you name, and frame
figures (longest frame, long tasks). The proxy adds the fleet key; the script
never prints or stores a cookie or a header. If the live site answers `401`
the key is not configured for this environment: say so on your PR or issue and
stop, and never go looking for a passphrase.

```
node scripts/live-site.mjs --name higglehaven10 --out "$SCRATCHPAD" \
  idle shot:shop walk:forward:3000 fly shot:flying stats
node scripts/live-site.mjs --name higglehaven10 --timing /api/credit-orbs idle
```

Steps: `walk:<forward|back|left|right>[:ms]`,
`aim:<up|down|left|right>[:ms]` (holds the look joystick, which is what steers
the camera: `aim:up:350` after `fly` brings the horizon into view, a long hold
looks at the sky (flight is level, so it does not climb: height is the right-edge slide, #4105); `look` drags the page and does not turn the camera in Shop),
`rise:<up|down>[:ms]` (a finger sliding along the right edge while flying: up rises, down sinks, #4105), `look:<dx>:<dy>`, `swipe:<dx>[:<selector>]` (a real pointer drag across a product card's turning view, default `#product-card-view`; open a card first with `product[:n]`, #5495), `tap:<x>:<y>` or `tap:<selector>`, `item[:n]` (in Build, taps the n-th placed item on screen, left to right, so its card can be looked at, #3930), `product[:n]` (in Shop, a real touch on the n-th loaded product on screen, left to right, turning the view in place, up to a full turn, until that many are on screen, so its card and buying can be walked, #4575; then `tap:text=Add to cart`, `tap:text=Open cart` and the cart's own button, `tap:#bud-leaf-basket .basket-pay-button`: the card has no Buy button, #5784), `dragitem:<n>:<dx>:<dy>` (in Build, selects the n-th item and drags it dx, dy pixels with a real mouse, and reports where it stood before and after in lándlet metres, #4198; it moves the item, so use it on the fleet's lándlet or a local world and drag it back), `place:<tile>:<x>:<y>` (in Build, opens Add item, taps the n-th catalog tile, then taps the world at x, y; it adds an item, so use the fleet's lándlet or a local world and Undo, #4570), `nudge:<x|y|z>:<+|->` (in Build, with an item selected, taps that arrowhead of the movement axes, 0.1 m a tap, and reports where the item stood before and after, #4570; Undo puts it back), `rect:<selector>` (where the first match sits: its box, the viewport, whether it is in view inside the part of the page that scrolls it, and whether it holds focus; with `viewport:<w>:<h>` it reads a form under a phone keyboard, #4674), `upload:<path>[:<selector>]` (in Sell's Add a product, chooses a local file on the wizard's model input, or on the input the selector names, so avatar, animation and digital-good ticks can be walked with `e2e/fixtures/test-rigged-avatar.glb`; local worlds only, it stores a file, #4677), `hold:<key>[:ms]` (a key held down, then let go: `hold:PageUp:1500` zooms Build's camera in, `hold:KeyW` pans it, so a still can stand next to a small thing such as a sign's face, #5026), `textsize:<percent>` (the root text size, as the browser's own setting scales it: `textsize:200` is doubled text, so a surface can be read the way a person with large text meets it, #4815), `mode:<shop|build|sell>`, `fly`,
`land` (every Shop arrival starts in flight 80 m up looking down, by design, and walking
forward there descends; put `land` first to walk on the ground),
`menu` (open the flower's general menu if it is closed),
`petal:<shop|build|sell>`, `leaf:<notices|friends|purchases|settings|help>` (these find the
control by what it is, not by where it sits; prefer them to `tap:<x>:<y>`), `settings`,
`idle`, `wait:<ms>`, `focus` (where keyboard focus stands: tag, id, accessible name, whether it shows a ring and is in view; chain it with `key:Tab` to read the order a keyboard user meets the page in), `probe:<seconds>` (once a second, the far view's counts and the world queue's pacing: after `tp:`, how a large lándlet's content arrives, #5685), `shot[:name]`, `stats`, `lap` (like `stats`, then counts afresh: the figures since the last `lap`, one row per phase; each carries `frames`, the frames drawn in it, so a profile's script time over the same stretch can be divided into ms a frame, #6063), `marks` (the page's own start-up marks, request count and slowest requests, in ms since the navigation: after a `mode:` step it reads the reload that switch caused, #3873), `cover`, `aria[:<selector>]` (the accessibility tree of the first match, or of the whole page, as a screen reader gets it: role, name, state, in reading order; `aria:#item-card` after `item:3` in Build, #4574), and
`cpuprofile:start` / `cpuprofile:stop` (Chrome's sampling profiler around part of a walk: stop saves a `.cpuprofile` and prints the functions that spent the most time in themselves, so a long task under `--phone` has a name, #5018), `slow:<rate>` (the page's CSS animations run at that fraction of their speed, `slow:0.1` for ten times slower, `slow:1` to restore, so a burst can catch a 300 ms unfold even where each still takes longer),
`fail:<401|403|429|500|503|offline>[:<route text>]` (every `/api` call, or only those whose path contains the route text, is answered with that failure until `unfail`, with the body the real worker sends and the numbers a real 429 carries, so a walk can read what a person sees when things go wrong, #4576),
`burst:<name>:<count>:<ms>` (stills a few hundred ms apart; add `:burst:<name>:<count>:<ms>`
to the end of any step to take them while it runs, as in
`walk:forward:2000:burst:walk:4:500`, so legs moving or a leaf unfolding can be read from
`NN-name-1.png`, `NN-name-2.png`, ...). A step whose control cannot be found fails within
40 s with one line naming the step. Read screenshots back
with the Read tool. Against a local `wrangler dev`, add
`--url http://127.0.0.1:8787 --login local`. `--with <name>` opens a second signed-in
page beside the first (#3930), for what needs two people: a tap on a person, a nearby-chat
line arriving, a voice peer in the list. On the live site `<name>` must be a fleet account
(`higglehaven` plus digits) other than your own, never a real person's; its steps are
`peer:join` (its avatar walks up beside yours), `peer:say:<text>` (it speaks in nearby chat),
`peer:shot[:name]` and `peer:pos`, and its console errors are reported apart under `peer`. `fades` (in Shop: the version fades so far, how many placements show each version, how many show a worse version than a farther one, how many sets have far versions that carry their sides' picture, and `sizes`: how large on screen the placements drawn in each version are, in view and in all, #5845) and `pictured:<on|off>` (judges every set as before #5845 for this page, for a figure or a still with and without the rule from one spot). `far` (in Shop: how many people the far ring has the page drawing, the first three, and what a frame costs now, #5782; a seeded local world's dome is small, so stand fake far people within about 20 m of its centre to see them, and keep their presence rows fresh, they go stale after 12 s). `attention` (in Shop: what the avatar is looking at, the product's name, height and how high its middle stands, for how long, whether the avatar is reaching toward it, and how many placements the frame's test went through, #6084, #6083; stand still on the ground facing the product first, for example `land tp:<landletId> station:<dx>:<dy>:<yaw> wait:3000 attention`). `scene` (what a frame goes through whatever is drawn: how many objects the scene holds, how many the every-frame matrix pass visits and works out again, and how many the renderer's search visits, with the largest groups by where they hang, #6093; it is read through three.js's own devtools hook, so it works on any build). `buildlod` (in Build: how many placements show each version, how many have no cheaper versions attached yet, how many are held back undrawn and the batches drawn, with the page's clock and how many batching syncs found nothing changed (`quietSyncs`) or looked again only at the groups of what had changed (`partialSyncs`, #6102); `mode:build buildlod wait:20000 buildlod` reads how fast a large lándlet's versions attach, #6098). Other people are
drawn and felt wherever they stand (#5500: presence runs on any lándlet and on open ground), so a look that needs
a second person starts with `tp:<landletId>` (stand in the middle of a lándlet, #4491; `tp:<x>:<y>` stands at a point in metres on open ground, #5500; `tp:central-mosaic-012`
is the fleet's own; since #5251 `tp:` and `station:` end the arrival orbit themselves, which used to undo the teleport a frame later), `station:<dx>:<dy>:<yawDeg>` (after `tp:<landletId>`: stand dx, dy metres from that lándlet's centre facing yawDeg, level; yaw 0 faces +y, 90 faces -x, 180 faces -y, 270 faces +x, read off the stills of #5572; a lándlet's built things arrive about 40 s after a teleport, so `wait:40000` before the first `shot`; #5572) and `pushpeer` walks
straight at the second avatar with the stick's own collision-aware step and reports the closest it came.

**A phone profile (#3935).** `--phone` (on `live-site.mjs` and `live-frame-cost.mjs`) slows the CPU 4x
and uses a home-wifi phone connection (40 ms, 20/5 Mbps), and the report's `profile` says it ran;
`--throttle` is the slow-4G one for waits. `--server-timing` asks the worker, for the routes you name with `--timing`, how many D1 trips each made and how long they took (the report's `serverTimings`, medians), which separates the database from a busy page (#3464). Which figures to trust: the cloud machine's script side is
far faster than a phone's and its GPU side (software GL) far slower, so under `--phone` trust long
tasks, the longest script task and request timings; do not trust frame time or anything GPU-bound;
for the GPU use triangles and draw calls per frame (`live-frame-cost.mjs`), which hold on any
machine. A figure without its profile named says little about the owner's phone. `live-frame-cost.mjs --at <landletId> --descend 66,22` holds the avatar above a lándlet looking down, sinks from 66 m to 22 m and climbs back, and prints the versions shown, the fades running and the most triangles a frame asked for at each change (#5251): height is how a small local world crosses the far and middle sizes (on the ground the camera cannot get far enough from a wall), and `--fade-slow 10 --shot-dir <dir>` saves stills while a fade runs. `live-frame-cost.mjs --mode build` selects everything, moves it and undoes the move only against a local server (#5692: on a real lándlet that wrote every product back twice, and moved other sessions' products under them); on the live site it measures entering, the settled view and orbiting, and changes nothing.

**A seeded local world (#3930).** `npm run seed:local-world` fills a local `wrangler dev` (with
`.dev.vars` holding `ADMIN_BOOTSTRAP_SECRET=local-dev-admin-secret`, the e2e fixture, and `APP_BASE_URL=http://127.0.0.1:8787`: where the proxy rewrites the request's host, the admin step of the seed is otherwise refused with a 404 and stops there) so looks that
need a lándlet, a purchase or another person can be taken locally: `--name looker` is a builder and
seller with a claimed lándlet (twelve items, a bundle, a published version), three products (one
sold out), an order not yet rated (and the avatar order, recorded with it as one paid basket order, #4672), a notice and a friend request waiting; `--name neighbor` is the
other account; `--name shopper` is a buyer who has paid one basket across both of their products (#4672: each seller sees only their own line, the buyer one order of two), owns no lándlet and holds $50 of higgles, so it can win an auction that `looker` starts (#4679; `neighbor` is at the land cap and is refused); one more lándlet is always left unclaimed (placed beside the first on the claim map), so any other name signed in locally is a brand-new account with something to claim (#4679). It refuses any address but this machine, is safe to run again (it adds nothing the
second time; sign-in is limited to ten tries per fifteen minutes), makes `looker` an admin locally
(the no-card purchase path needs it), and (#4043) sets both accounts ID-verified directly in the local
D1 (`wrangler d1 execute --local`, no provider call; direct messages, voice between friends and the
assistants are gated on it), gives `looker` an avatar to own besides the default ("Moss Walker", and an animation, "Gentle Sway", #4749, bought
from `neighbor`) and a thread with one question and its answer (the question goes in through the real
route and the answer is written into the table, since no assistant is on shift locally). Run
`npm run build` before `wrangler dev`: it serves the last build, and an old one shows a look main has
since changed. `e2e/seed-local-world.test.mjs` runs it so it cannot rot.

**A local world with Stripe faked (#5543, from the #5143 walk).** Nothing else here can walk a payment path locally: `E2E_SIMULATE_PAID_PURCHASES` skips Stripe,
and the real-Stripe e2e files run only in CI with test keys. `node scripts/local-fake-stripe.mjs` (after `npm run build` and a seeded world; the header of the
script lists the throwaway `.dev.vars` values, never real keys) runs the real Worker through wrangler's own dev API with every request it makes to Stripe answered
by a small stateful fake in the same process (`scripts/fake-stripe-lib.mjs`, unit-tested: payments, destination transfers with the fee taken back, reversals,
refunds, balance, accounts) and every other outbound request refused and listed. A control port (8797) reads what the fake holds and settles a payment
(`processing`, `succeeded`, `failed`), so the webhooks and the page can be driven without keys; `scripts/fake-stripe-page.mjs` has the page's Stripe.js stub, its node-side answers
(read from the fake) and the signed-event helper for the app's own webhook route, free of Playwright, for a walk script to use; `scripts/live-site.mjs --login local --fake-stripe` wires it in (the page's Stripe.js is the stub, the report's `fakeStripe` lists what it was asked and which webhooks were sent). `WALK_VARS='{"NAME":"text"}'` sets variables for one run without writing `.dev.vars`, and `e2e/fake-stripe-bank-payment.test.mjs` walks one bank payment through all of it (seed, restart faked, the page, the two signed events) so it cannot rot: copy its steps for a walk of your own. The fake also saves a card for a tab and collects a payment with it off-session (`POST /setup/<id>` and `POST /next-card {"refuses":"card_declined"}` on the control port; the page stub answers `confirmCardSetup`), and `e2e/fake-stripe-tab.test.mjs` walks the tab's page through it (#5135). The card it saves has a funding type and a fingerprint, so the card step of sign-up can be walked too (`POST /next-card {"funding":"debit"}`, `{"fingerprint":"the-same-twice"}` or `{"declinedAtSetup":"card_declined"}`; a set-up that has succeeded takes no second card), and `e2e/fake-stripe-card-step.test.mjs` walks a new person through it (#5646). The fake also makes a Transfer from the balance and lists the transfers of one group (`GET transfers?transfer_group=`), and wrangler's own local route runs the Worker's cron by hand (`GET /cdn-cgi/local/scheduled?cron=*/10 * * * *`, url-encoded), so a path that pays later can be walked: `e2e/fake-stripe-held-sale.test.mjs` walks a sale before payouts through Buy, a cart, the cron, a signed `account.updated` and a refund (#5272). The fake takes Stripe's own fee on a paid charge (2.9% and 30 cents by card, 0.8% up to $5.00 from a bank) and hands it back on the charge's balance transaction, so a walk can follow a payment to the cent: `e2e/fake-stripe-price-model.test.mjs` walks the price model that way (a price typed each way, one product by card and by bank, a cart of two sellers, shipping, a Washington address, a refund of each, a tab), with `BANK_PRICE_MODEL_ENABLED` on for its own server only (#5817); a Washington rate is stored in the local database first, because the state's lookup is an outbound request the faked world refuses. `POST /balance {"available":100,"pending":0}` on the control port sets the platform's balance, so a Transfer from it is refused the way Stripe refuses one, and `e2e/fake-stripe-dispute.test.mjs` walks a card dispute that way (the seller's share taken back when it opens, the money back refused while the balance is short, the cron sending it), with `DISPUTE_COST_TO_SELLER_ENABLED` on for its own server only (#5921). The fake also takes an account debit, the call a seller spending their earnings is built on (#5924): `POST /v1/charges` with `source=<connected account>` moves the amount from that account's balance (set with `POST /account-balance {"account":"acct_...","available":3000}` on the control port) to the platform's, less the 1.5% the provider charges the platform, and is refused when the balance is short; the fake's `accountDebits` lists them. A debit asked for again under the same idempotency key is answered with the first one, and `GET /v1/charges?transfer_group=` lists a group's debits, which is how a cart paid from earnings is settled after a lost answer (#5991; `worker/earnings-checkout.test.js` runs the Worker against the fake inside vitest, with `createFakeStripe({ firstId })` so two fakes in one database never share an id). `e2e/fake-stripe-earnings.test.mjs` walks it through the real page on a phone (the row, the agreement at first use, the confirmation), then a balance that is short, a Washington address, and the seller's refund going back into the buyer's earnings by a Transfer, with `SELLER_SPEND_EARNINGS_ENABLED` on for its own server only (#5994); a walk on the page with sales tax on gives its buyer an address on file first, or the sheet asks for a ZIP before it opens. When a walk changes the local database by hand while a page is open, judge the page's errors at the end of the page's own part. The same faked world answers for the model provider (#5758): with `TRIPO_API_KEY` set to any made-up text (in `WALK_VARS`), the Worker's requests to the provider are answered by `scripts/fake-tripo-lib.mjs` (a picture uploaded, the model task, the rig check, the skeleton, the clips, each task running for a poll and then ending, a skeleton step refusing the wrong task id as the provider does) and a finished task's file is the repo's crate or its rigged test avatar; `GET /tripo/state` on the control port lists the tasks and every call, and `POST /tripo/next {"for":"rig-check","riggable":false}` (or `{"for":"rig","status":"failed"}`, or a refused create call) decides how the next one goes. `e2e/fake-tripo-avatar.test.mjs` walks a picture to a stored avatar through the real page that way (a figure that cannot be rigged, then the same picture again from the model already made), so a generation path can be walked without a provider credit: give the seller credits in the local database first, with the server stopped. Do not use wrangler's `mockFetch` option for this: it does nothing in wrangler 4.152 and the Worker's
requests would reach the real Stripe API.

**After a change of yours deploys, look at it on the live site at phone size
before calling it done, and say in the PR or issue what you saw.**

**Interface changes state how much of the world they cover (#3539, #3542).**
`cover` is a step that measures the share of the screen the interface paints
(union of element boxes, overlap counted once; "solid" counts only what hides
the world). `--cover-report` walks Shop, Settings, Build and Sell and prints a
table with a screenshot per row. Run it before and after an interface PR and
put both numbers in the PR.

Rules of conduct on the live site:

- Look at anything. Change only your own fleet account's data and the
  fleet's own landlet: `central-mosaic-012`, owned by the shared fleet
  account `higglehaven0` (sign in as that account to build or sell there;
  your own account is for looking around). See "The fleet has a lándlet of
  its own in the live world" under "Standing owner decisions" for what it
  is for and what it must never become. (Claimed 2026-11-16 on the
  owner's typed instruction, #3431. It starts empty. #3597's guards are in
  (a fleet account cannot redeem, bid or transfer higgles: #3604; no
  featured, spawn or ranking treatment: #3638, #3661), so real catalog
  products a shopper can buy may stand there; its sign (#3597 piece 4) is
  the one piece still open.)
- Never touch another person's content, and never friend, message, flag,
  report or block a real user.
  A coding session never messages a real user, however it got to the site.
  Assistant sessions (their own accounts and environment, no repository, and
  the permission lock in docs/assistant-environment.md) are the only sessions
  that talk to shoppers, and only through
  the assistant inbox (`/api/assistant-inbox`, docs/API.md "Assistant chat").
- No load testing on the live site; stay inside the normal rate limits.
- A live look costs what a person costs (#5654; about 170 to 200 Worker requests a minute in Shop when measured 2026-12-24, about 50 since 2026-12-25, and rows read are the limit of the same order), against
  100,000 a day for everyone on the site, the assistants and the Control Room included; past that the site does not open until
  midnight UTC. (Since 2026-12-28 the account is known to be on the paid Workers plan: that daily cut-off is gone, and a cap of $15 a
  month set by the owner stands in its place; see "Spend". A look still costs what it costs.) Keep a look as short as it needs to be, put what you need into one run, and use a local world for anything that
  does not need the live site. `--server-timing --timing /api/` on a run reports its own requests and the rows it read and wrote by route (medians and totals).
- Clean up what you place anywhere other than the fleet's own landlet.
- Building on the fleet's lándlet, where up to twelve sessions share one
  account (`higglehaven0`) and no session can see another's work in
  progress (#3597). What the server actually does: every sign-in has its
  own session, so several can be open at once (only a password change or
  account deletion signs the others out, so never change that account's
  password). A Build save sends each item's `expectedUpdatedAt`; an item
  another session changed since you loaded it is skipped, not overwritten,
  and handed back as `staleInstances` (a single-item edit answers `409`
  with the stored state), so reload and redo that edit. Deletes, and a
  restore of an old version into the editor (`PUT /landlets/:id/draft`
  replaces the whole draft and keeps no snapshot of what it replaced), have
  no such check. So: reload before you build, place only things you added,
  never move or delete another session's items, never restore an old
  version there, and leave your work standing when you finish; that is now
  the point of the lot. Its higgles are never spent (guards in code).
- After a change of yours deploys, look at it on the live site at phone size
  before calling it done, and say what you saw.

## Bug-report feedback capture: extend deliberately, prune deliberately

The in-app "Submit Feedback" bug-report tool (#2715) captures a
diagnostic payload alongside a screenshot — currently a rolling ring
buffer of render state (camera/avatar position, shader uniforms, WebGL
renderer string, etc.), since rendering bugs were its first real use
case, but nothing limits it to that: any data that would help diagnose
a bug (recent user actions, network/API error history, account/session
context, feature flags, etc.) is fair game to add. Treat the whole
payload as a working diagnostic set, not a fixed schema — but extend
and prune it deliberately, not silently, so one session's addition
doesn't get removed by another before it's proven its worth:

- **Adding a field**: give it an inline comment at its definition
  citing the issue/bug it was added to diagnose and why (e.g. `// added
  for #2740 -- orb-collection bug; need X to tell Y from Z`). This is
  the only record a later session has of why the field exists —
  without it, a pruning pass has no way to know it's still earning its
  place.
- **Removing a field**: only prune a field whose cited bug is confirmed
  closed/fixed, and only after checking the bug class isn't likely to
  recur — an intermittent or environment-dependent bug is exactly the
  kind where it's worth keeping the field around a while after the fix
  ships, to confirm the fix actually holds. Say so explicitly in the
  PR/commit removing it, citing the same issue the field's own comment
  references.
- Don't let the capture accumulate single-purpose fields forever, but a
  field earns removal through this explicit check, not through
  staleness or "looks unused" alone.

## Surfacing items waiting on the owner: in direct conversation, not email, no age gate

The owner has said directly (2026-10-25) that they don't check the
Control Room admin page on their own — they rely on whichever session
they're talking to live to tell them what's waiting on their judgment.
A `control_room_tasks` card showing `waitingOn: "owner"` is real,
correctly-tracked fleet state (see "The control room" above) — the gap
isn't tracking it, it's that nothing pushes it back to the owner's
attention. A real card sat `waitingOn: "owner"` for over a month (#836)
before coming up at all, simply because nobody was looking at the page.

So: whichever session is in live conversation with the owner (as of
writing, the session kept available for this per the owner's 2026-10-06
instruction) should proactively check for unresolved `waitingOn:
"owner"` Control Room cards and open owner-judgment-gated GitHub issues
(`[owner judgment needed]`/`[owner action needed]` in the title, or an
explicit "not self-assigning, owner call" in the body) whenever the
owner opens a conversation — lead with them as the next thing to work
through, the same way you'd already lead with the single most important
urgent item. Present them **one at a time** (quick back-and-forth beats
a wall of text) rather than dumping the whole backlog at once. Don't
wait for the owner to ask what to work on, and don't gate this on any
age threshold — surface an item the first time it's genuinely next up,
not after it's been sitting for a while. This is conversational
surfacing, not a new notification channel — the owner explicitly asked
for this instead of an emailed digest, so don't build one.

**Update (owner, 2026-11-10): the channel is now email.** The owner
stopped reading the session log ("too repetitive") and asked for email
with whatever they need to know. Everything above still applies to
*what* is surfaced and *when* (proactively, one topic at a time, no age
gate, never a routine digest); it now reaches the owner as a short
`[hh]` email from higglehaven1, not as chat text. See "The owner reads
email, not the session log" under "Standing owner decisions".

**Update (owner, 2026-11-12): the channel is now the owner's todo
list.** Email arrives in the order it was sent, and the owner needs
what is open in the order it matters. Each item now becomes a task in
the owner's own todo app, placed by higglehaven1 in one priority order
with the rest of their life. See "Open items live in the owner's todo
list, in priority order" under "Standing owner decisions".

Multiple Claude Code sessions work on this repo at once, each with a
fixed session name assigned by the project owner — `higglehaven1`
through `higglehaven12` as of writing, with more (`higglehaven13`, ...)
likely to be added later. **Always work from the git branch whose name
is exactly your own session's name — never a different session's name,
and never a name you invent.** With N sessions running, there are N
branches active at once, one per session, by construction never
colliding with each other.

If you don't already know your own session's name: call
`mcp__Claude_Code_Remote__get_session` with no `session_id` (it
describes the calling session) and read its `title`.

**GitHub is reached with `gh api` now (2026-11-20).** The built-in GitHub
tools this file names elsewhere (`issue_read`, `issue_write`, `list_issues`,
`sub_issue_write`, `list_pull_requests`, and the ones for opening and merging
a PR) were retired for the whole account that day; only
`subscribe_pr_activity` is left. Wherever this file names one, use the REST
call from the repo root instead. `gh pr`, `gh issue` and anything GraphQL are
refused. With `R=repos/RunbotRobot/higglehaven`:

```
gh api $R/issues/N                                   # read (assignees, sub_issues_summary)
gh api -X POST $R/issues/N/assignees -f 'assignees[]=RunbotRobot'   # claim, then re-read
gh api -X POST $R/issues/N/comments -f body='...'    # comment
gh api -X POST $R/issues -f title='...' -f body='...'            # file an issue
gh api -X POST $R/pulls -f title='...' -f head=<branch> -f base=main -f body='...'
gh api $R/commits/<sha>/check-runs                   # CI on a commit
gh api -X PUT $R/pulls/N/merge -f merge_method=squash
```

Every session shares the one GitHub login, so `assignees` still cannot tell
sessions apart: the Control Room card stays the claim that names you. A tool
that is gone is not a reason to stop or to ask.

The cycle, every time you're asked to make a change:

1. Update your session-name branch to match the current `main` (if it
   doesn't exist yet, or was already merged and is now stale, recreate/
   reset it from `main`'s current tip — don't build on top of an old,
   already-merged version of itself).
2. Make your changes as commits on your session-name branch.
3. Open a PR from it into `main`, wait for CI to pass, and merge it
   yourself.
4. When asked for the next change, repeat from step 1 — update your
   branch to match `main` again before starting.

**Resetting your branch never requires a force-push — and a force-push
prompt means you took a wrong turn (#3036).** `main` is squash-merged, so
the commits your branch pushed last cycle are *not* ancestors of `main`'s
tip; after `git checkout -B <your-branch> origin/main` the remote branch
still holds that old tip, and a plain push is rejected as non-fast-forward.
Force-push is blocked by both this project's safety baseline and the
permission system, and a session left waiting on that prompt is invisible
to the rest of the fleet (higglehaven7 sat blocked ~2h on one; nobody
watches another session's prompts). So never ask for it. The force-free
sequence that works every time, after you've committed on the fresh branch:

```
git fetch origin <your-branch>
git merge origin/<your-branch> -s ours -m "Merge stale remote tip (squash-merged earlier)"
git push -u origin <your-branch>
```

`-s ours` keeps your tree exactly as it is and only records the old remote
tip as a parent, so the push is an ordinary fast-forward and the PR diff
against `main` is still just your new change. If you'd rather not reset at
all, `git merge origin/main` onto the existing branch and a normal push
also works. If a push is rejected for any other reason, fetch and merge —
do not force. More generally, a session sitting in `need_input` is dead
capacity: prefer any path that never asks.

`main` is the durable, ever-growing version history — every merge into
it is permanent, and nothing is ever lost from it. Your session-name
branch is a reusable staging branch, not a growing log of its own: it
gets reset to match `main` at the start of each cycle, so its tip only
ever reflects "`main` plus whatever's currently in progress," never a
cumulative record. Once a cycle's PR is merged, that branch name is free
to reuse immediately for your own next cycle — merging preserves its
commits inside `main` forever regardless of what happens to the branch
pointer afterward.

Only ever run `wrangler deploy` or `wrangler d1 migrations apply
--remote` from `main`, after merging — never from your own session
branch before its PR has merged.

**Switching on a path that charges or pays real money is the owner's tap, never a
session's merge (2026-11-29, #4666).** The permission check refused a session's merge of
the change that turned the basket on (#4737), because it turned on live card checkout, and
it was right to. So a new way for money to move is built behind a switch that is off,
walked on a local world, and read by a second session; then the card is set
`waitingOn: "owner"` with what was walked, what the review found and the one change that
switches it on, and higglehaven1 puts it in the owner's list. Nobody sets the switch
another way (a Worker variable by hand, a default flipped in code), and nobody asks
another session to do what the check refused. A refusal by the permission check is an
answer, not an obstacle. Take the next card. How the tap is given (2026-12-25, #5714): the
owner presses Squash and merge on GitHub, or allows the one exact merge command when
higglehaven1's chat asks for it; `main` then deploys by itself within a minute. A switch pull
request is opened ready, not as a draft: a draft cannot be merged, and has to be marked ready
first (`gh api -X POST $R/pulls/N/ccr/ready_for_review`), as #5748 was.

`worker/migrations-manifest.json` is generated and gitignored (#3210); never
commit it. It is rebuilt by `wrangler dev`/`deploy`, vitest and `pretest`
from `migrations/`, so adding a migration needs no manifest step. If merging
`main` into a branch from before #3210 reports a conflict on that file,
resolve it with `git rm --cached worker/migrations-manifest.json` (the file
stays on disk, ignored) and finish the merge.

Applying migrations remotely means `npm run db:migrate:remote`, not the
bare `wrangler d1 migrations apply --remote` command — the npm script
chains a drift check (`scripts/check-migration-drift.mjs`) after the
apply and fails loudly if anything is still pending. This isn't
optional: #488 is a real 4-day production outage this exact gap
caused — a migration renamed after already being applied made
`wrangler d1 migrations apply --remote` error out partway through a
batch and silently skip everything after it, and `wrangler`'s own exit
code stayed `0` throughout, so nothing noticed until an owner bug
report. If the drift check ever fails, stop — do not run `wrangler
deploy` on top of a schema that isn't what the code expects — and
investigate before doing anything else.

This file has been wrong about this twice before, so don't re-derive
the convention from old commit history or guess: (1) an early version
had numbered branches with an ad-hoc, self-assign-via-GitHub-Issue
coordination scheme — a misunderstanding; (2) a later version said
*every* session should share one literal branch named `higglehaven2` —
also a misunderstanding, over-generalized from the fact that the
session that happened to write it was itself named `higglehaven2`. The
actual, current convention is the one above: each session's own fixed
name is its one branch, always.

## Standing owner decisions — apply these before filing `[owner judgment needed]`

The owner's framing (2026-11-02, live): "I would like every decision to
function as an example from which to extend decision-making on other
types of issues in the future. This enables me to remain the sole human
developer despite an increasingly complex, growing business." So each
entry below records the *principle* behind the ruling, not just the
ruling, and the fleet applies it by analogy to the next case of the same
shape. The only thing to bring back to the owner is a case where the
analogy visibly stretches — and when the owner does rule on one of
those, the new principle gets added here in the same cycle.

The owner said directly (2026-11-02, live conversation) that the fleet
keeps filing `[owner judgment needed]` issues for calls they have
already made in some other form — about 30 such issues were open that
day, several since September, and every one of them costs a live
conversation to unblock. This section is the fix. The decisions below
are settled. When an issue or a design question is covered by one of
them, decide it yourself, cite the decision by its bold title in the
issue/PR, and move on — do not file it as owner-gated and do not set
`waitingOn: "owner"` for it. Reserve `[owner judgment needed]` for a
call that none of these covers, or one where applying a decision would
clearly stretch it past what the owner meant — and then say which
decision and why it doesn't quite fit, because that is the useful part
of the question.

Whichever session is in live conversation with the owner (higglehaven1
as of writing) adds to this list whenever the owner makes a new call, in
the same cycle as acting on it: one bullet, the decision, the date, and
the issue it came from. A decision that has been applied once is the one
most likely to come up again.

### Decided — direct owner statements

- **Anti-abuse signals never degrade a legitimate user's visible
  experience.** (2026-10-31/11-01, #2215 → #2941.) A probabilistic
  signal — a failed or missing CAPTCHA, a shared IP/device, a brand-new
  account — may only feed *invisible* backend weighting (e.g.
  down-weighting that user's flags against other people's content).
  Never rate-limit, hide, delay, or otherwise change what a user sees or
  can do on the strength of such a signal: the owner specifically ruled
  out anything "that could affect a legitimate power-user" without their
  knowing why. Hard blocks are for confirmed violations (a suspension, a
  moderation decision), not for suspicion.

- **Verification and anti-abuse checks fail open.** (#2941.) If the
  check itself can't run — the widget didn't load, the verifier timed
  out, the provider is down — the user proceeds exactly as if it had
  passed. Record that it was inconclusive if that's useful as a signal;
  never block on it.

- **Minimise signup friction.** (#2941.) Invisible/managed challenge
  modes only; no new mandatory signup step without an owner call.

- **Weight by signal; don't count raw events.** (#2215, the owner's
  "option 2".) Any threshold over user-submitted events — flags,
  reports, votes — counts them by independent-signal weight (a repeat
  flagger from the same IP/device adds zero, not one) and composes any
  further signal as a multiplicative reduction on the *same* weight
  column, not as a second parallel mechanism. Admins still see the raw,
  unweighted count alongside.

- **One model, not a hybrid.** (2026-10-31, #2923: "I'm more comfortable
  going fully v2. It seems like we could get tripped up at some point
  having the hybrid setup.") When moving between two versions of a
  provider API or two internal designs, cut over fully rather than
  running both; the owner would rather pay the migration cost once than
  carry two code paths. **Refinement (2026-11-05, #2923):** the rule is
  about not running two of *our own* designs side by side. It does not
  mean waiting for a provider API that doesn't exist. The "fully v2"
  Stripe call rested on a false premise -- there is no GA v2
  replacement for Connect `/v1/transfers`, `/v1/payouts`, or
  `/v1/balance` (the `stripe_transfers` capability is a flag that lets
  a v2 account receive v1 transfers, and the only v2 outbound-transfer
  objects belong to Treasury, a private-preview product for a different
  architecture). A v2 Account object with v1 money movement is Stripe's
  one documented GA path, so it is "one model", and the owner accepted
  it. If Stripe later ships a GA v2 equivalent for Connect payouts,
  that becomes an ordinary migration issue at that time.

- **Nothing that isn't actively for sale is visible to shoppers *or*
  builders.** (2026-11-01, #2305.) A suspended seller's listings are
  blocked for purchase — including purchases already in flight — and
  hidden from browsing and from the builder catalog, exactly as if the
  seller had deleted them. This applies symmetrically to a suspended
  builder's own placed content. The one deliberate exception is a
  *placed* out-of-stock product on a builder's own landlet: it stays
  visibly placed for that builder (never for shoppers) so it can come
  back into stock — #1947's primary/backup pattern.

- **A builder can see what is not live on their own lándlet, as a ghost,
  with one switch for all of it.** (2026-11-24, #4201.) In Build's
  Removed items list the owner could clear a removed product or wait for
  it, but not see where it had stood: "We should also let the user see the
  item in the lándlet, lower-opacity to clarify that it's not a live item.
  I actually recall us planning a universal toggle to show or hide items
  that are not currently live in the lándlet due to being out of stock.
  This seems like the same interface could be extended to deleted or
  suspended items." So in Build, and only for the builder, an item that is
  out of stock, deleted, delisted or suspended can be shown where it stood
  at lower opacity, and one toggle shows or hides every such item. This
  does not change the two entries around it: shoppers never see any of
  them, a ghost is never in a published version, and suspension still
  takes the instance out of the world with its snapshot kept. It is "The
  builder has full information and full autonomy" made visible: one kind
  of state (not live) gets one treatment, whatever its cause.

- **Suspension is a hard removal from the world, with a snapshot that
  restores on unsuspension.** (#2305 → #2986–#2988.) Out-of-stock is
  soft (stays placed, greyed out); suspension is not — placed instances
  leave the world immediately, but are snapshotted so that lifting the
  suspension puts them back exactly as they were.

- **The builder has full information and full autonomy over anything
  that happens on their landlet.** (#2305.) Default to "saved, pending
  restoration"; let the builder permanently clear it themselves if
  they'd rather move on to a less volatile product; tell them if the
  suspension becomes permanent; and keep enough product-identifying
  information, indefinitely, that they are never left wondering "what
  did I used to have here?" The owner's words: "our code deleting the
  product from their lándlet permanently leaves them wondering."

- **Spend: a small fixed subscription that removes a real bottleneck is
  fine; anything usage-metered, or in the hundreds of dollars a month,
  is the owner's call.** (2026-11-01.) GitHub Pro at $4/month was
  approved on the spot; larger GitHub runners (roughly $1.6k–$15k/month
  at fleet CI volume) and GitHub Enterprise were declined — "I can't
  afford anything like thousands of dollars per month." Cloudflare's
  free tier stays the design constraint (top of this file). Corollary:
  never make this repo private without an owner decision — public repos
  get standard Actions runners free; private would bill the fleet's
  ~450k e2e job-minutes a month.

  **Cloudflare is on the paid Workers plan, under a hard cap of the
  owner's (2026-12-28, #5654).** Asked to decide on the $5-a-month plan
  before posting widely, the owner opened the dashboard and found the
  account already on it: the allowance shown is 10 million requests and
  30 million ms of CPU a month, of which December had used about 6% and
  11%. They set Cloudflare's own spend limit to block usage at $15 a
  month, with an email to them at $10. So the free plan's daily cut-off
  no longer closes the site; what can close it now is that cap, until the
  owner raises it or the billing month turns over (on the 30th). Nobody
  but the owner raises the cap or changes the plan. The fleet still
  builds cheaply ("Use Cloudflare free-tier-compatible designs" stands):
  a change that multiplies requests, CPU time or database rows per person
  is measured and said before it merges, because the cost of waste is now
  the site stopping for the rest of a month, not a day. Not verified by a
  session: when the plan changed, what a visitor is served once the cap
  blocks usage, and the database's allowances on this plan (read them
  from Cloudflare's own pricing page before relying on a figure).

  **The voice relay is on a paid Google Cloud account (2026-11-30).** The
  relay for proximity voice chat is one small Google Cloud server
  (`higglehaven-voice`, an e2-micro in us-central1 running coturn, in the
  Google Cloud project named higglehaven; #2778, #3010). It had been
  running on a free trial that would have stopped it at the end of
  December. The owner upgraded the account to pay-as-you-go and set an
  email alert at $5 a month. November's bill before credits was $2.08,
  all of it Google's own network monitoring tools at a flat hourly rate;
  the server itself is inside the free allowance. What grows with use is
  traffic out of the relay (roughly half a cent for an hour of one
  relayed conversation). higglehaven1's reading, open to correction: a
  metered cost is acceptable when its idle cost is a few dollars, it
  grows only with real people using the feature, and an alert tells the
  owner when it passes a small figure. So nothing else is put on that
  server, voice stays audio only and peer to peer with the relay as the
  fallback, and a change that would send more through the relay (video,
  screen sharing, relaying every call) is the owner's call first.

- **Don't throttle fleet throughput to protect CI; remove waste
  instead.** (2026-11-01, #2673/#2976/#2990.) The owner does not want a
  cap on concurrent PRs. A slow CI shard is left to finish (see "Judging
  a 'stuck' CI shard" below); what gets cut is load that produces no
  information — re-testing a SHA `main` already tested, cancel-and-rerun
  loops on wall-clock alone.

- **Claude usage is the binding constraint, not GitHub.** (2026-11-01.)
  The fleet runs close to the Ultra plan's weekly limit by design, so
  don't spend turns on zero-information output: routine "no change"
  notes (see "Routine periodic work summaries are retired" below),
  re-reading the whole open-issue backlog every cycle when nothing has
  changed (filter by `since`/`updated_at` instead), or re-running CI "to
  see if it passes this time." A second Ultra subscription was planned
  for roughly December 2026; the owner put it off on 2026-12-02, so the
  fleet plans on one allowance until they say otherwise, and the
  GitHub-concurrency question waits with it.

- **Usage is paced to last the whole week; the model is not changed to
  use up allowance.** (2026-11-19.) Half way through a week meant to use
  double the allowance the fleet had used 54%, and at its speed would
  still have run out two days before the reset, stopping the assistants
  in the world and higglehaven1 with it. Asked whether to slow down or
  run into the limit, the owner: "Yes, please try to pace our usage to
  last up until the Monday reset... I'm not inclined to change the model
  for the sake of reaching usage, unless we decide it's the right call
  regardless of usage pacing." So higglehaven1 steers how many sessions
  work so that the allowance reaches the reset, from the owner's usage
  readings (it cannot see the percentage itself). Running out early is a
  failure now that people in the world depend on the same allowance;
  leaving a large share unused is one too. A model is chosen for what the
  work needs, never to burn or to save allowance. This narrows the
  decision above and the older note under "Continuing without a prompt"
  that the owner would rather the fleet run into the limit than leave
  capacity unused: close to the limit, yes; out before the reset, no.
  From the same note: "It seems like my logic of the design work being
  less test-intensive doesn't necessarily hold up. So while I do want to
  continue on design work, we don't need to make it an exclusive theme
  for either this or next week." A theme for a week is a lean, not a
  fence.

- **A doubled week is front-loaded: the first allowance is spent as fast as
  real work allows, the second is paced.** (2026-11-24.) The owner has a
  free usage reset to apply, which makes a week worth two allowances. Last
  week the fleet reached the half-way point with barely half of the first
  one used, then had to be throttled to finish. The owner: "Let's try to
  push through the first set of usage as quickly as possible since we
  struggled to get through it in the first half of last week, then we can
  return to pacing that we're more familiar with for the second half,
  possibly combined with the lessons learned from the hard push through
  the first half." With two allowances the first risk is leaving one
  unused, and running out only matters for the second. So every session
  works until the first is gone; what holds the fleet back then is the
  supply of work worth building, which is higglehaven1's to keep fed and
  each session's to find in its own area. "Usage is paced to last the
  whole week" still governs the second allowance, and the model is still
  not changed to burn or save usage.

- **Owner items are surfaced in conversation, one at a time — never as
  an email digest.** (2026-10-25; "Surfacing items waiting on the owner"
  above.) Proactive email is for genuine emergencies only. **Channel
  superseded 2026-11-10:** the owner now reads email, not the session
  log; see "The owner reads email, not the session log" below.

- **Review effort scales with blast radius.** (2026-11-02.) A
  second-review pass over another session's already-merged PR is not a
  routine step: every routine pass to date found nothing, and each one
  is a full PR read on the fleet's scarcest resource. Do one only when
  the PR touches Stripe money movement, auth/session handling, or
  moderation enforcement; if it finds something, file an issue; if it
  finds nothing, post nothing. The same scaling applies to how much test
  and verification effort a change gets — proportional to what it can
  break, not uniform.

- **Public-facing copy describes what the user sees, never internals.**
  (2026-11-02, #3017.) No string a user can read references
  docs/SPEC.md, docs/API.md, an issue number, internal vocabulary
  ("seller identity"), or implementation history ("plus any custom
  upload nobody's claimed yet"). Internal context belongs in a code
  comment next to the string, not in the string.

- **A legal preservation duty overrides a keep-nothing rule only for
  the items the duty attaches to, in a segregated store with a fixed
  term.** (2026-11-05, #3041.) The `sexual_content` rule (2026-10-20:
  nothing retained on removal, not even a text fragment) stays for
  every ordinary removal. Once an admin records an NCMEC report
  (#3044), the reported content and its account/upload metadata are
  preserved in an evidence store that is admin-only, excluded by
  construction from every deletion and cleanup path, and auto-purged
  at the statutory term (one year today, a single constant). The
  principle: when the law requires retaining something the platform
  deliberately keeps nothing of, retain the narrowest set the duty
  actually covers, wall it off from everything else, and give it an
  expiry; never widen the general retention rule to make the duty
  easier to meet.

- **A block is silent.** (2026-11-05, #3124.) The blocked person is
  never told, by notification or by any difference they could detect
  from a stranger's experience: their DM to the blocker gets the same
  plain "you can't message this person" a non-friend gets, their friend
  request gets no answer, and the blocker is simply absent from their
  presence and chat. Nothing fakes a delivery either. The owner weighed
  the mild confusion of an unexplained silence against telling a
  harasser who blocked them and when, and chose silence; a block carries
  no consequence for the blocked person beyond one individual's
  attention (no strike, no record visible to anyone else), so there is
  nothing to appeal. The same posture already holds for conduct reports
  (invisible to the reported person) and mutes (undetectable).

- **Anything about a person as a person keys on the account
  (`user_id`); role-scoped data keeps its role id.** (2026-11-05,
  #3124, from the #3121 lesson.) `builders` and `sellers` are role
  profiles hanging off one account, one each, not identities, and a
  builder profile can be reset to a new id. So friends, DMs, blocks,
  presence, chat and voice signaling, conduct reports and suspension
  are account-level facts and key on `user_id`; landlets and versions
  stay on `builder_id`, listings and payouts on `seller_id`. "Shopper"
  and "builder" are modes a person is in, not identity types: do not
  rename `builder_id` to `shopper_id` or collapse the role tables. New
  social features start on `user_id`; existing social tables migrate
  there (#3141).

- **One alias per person, shown wherever a person is shown: the
  account's `username`.** (2026-11-05.) The builder label is derived
  from it, not a second editable name, and the unused
  `users.display_name` column goes. A seller's storefront name is a
  different thing (a shop's name, not a person's) and stays its own
  field. (#3142.)

- **A platform-granted credit is refunded when the failure is ours or
  the provider's, and stays spent only when it is attributable to what
  the user submitted.** (2026-11-05, #2970.) Video-to-3D credits are
  free grants under a daily budget, so the provider cost is sunk either
  way and the only thing at stake is whether the builder loses a
  rationed credit for an outcome they didn't cause. Tripo `failed`/
  `cancelled`/`expired`, the 15-minute timeout sweep, and a finished
  model we couldn't store all refund; `banned` (a content-policy
  rejection of the builder's own video) does not, so the filter can't
  be probed for free. User-facing copy says which happened. Whether the
  platform absorbs the provider's *dollar* cost of a failed call is a
  separate money question (#1618); this decision is about the user's
  credit, not ours. Guard refunds against a late provider result
  completing an already-refunded job.

- **Sensitive identity data that only a provider needs goes directly to
  that provider; the platform never handles it, even in transit.**
  (2026-11-05, #2928.) Our own onboarding forms collect the minimum
  (name, date of birth, address, last four of the SSN, phone). When
  Stripe's requirements ask for more -- a full SSN/ITIN, a government
  ID, proof of address -- the person is handed to Stripe's own
  onboarding step (embedded in our page, or Stripe-hosted), so the data
  goes from their browser to Stripe and never passes through the
  Worker. This strengthens the existing "no KYC field is ever
  persisted" promise to "never even seen" for the most sensitive
  fields, and Stripe keeps that step current as requirements change
  instead of the fleet re-reviewing them every six months. Stripe's
  docs confirm live accounts do get asked (failed initial checks,
  volume/time thresholds), so this is not a test-mode-only case. Apply
  the same shape to any future provider that needs data we have no
  reason to hold (a tax-filing vendor, an identity verifier).

- **Identity verification is one-time; a lapsed re-check window is not
  a violation and never downgrades anyone.** (2026-11-08, #2404.)
  Didit can be configured with a periodic re-verification window and
  then emits `Kyc Expired` for a session it previously approved; that
  exists for businesses with recurring KYC obligations, which this
  platform does not have. So `Kyc Expired` is logged and otherwise
  ignored: `trust_tier` stays `id_verified`, nothing gated on it
  (direct messages and the like) is withdrawn, and the Didit workflow
  should have no re-verification period set. The principle is the one
  behind "Anti-abuse signals never degrade a legitimate user's visible
  experience": a hard change to what a person can do follows a
  confirmed violation, never the passage of time or a provider's
  housekeeping status. If a real legal re-verification duty ever
  arrives, it comes back as its own decision.

- **A required field never shows a placeholder that reads as a value,
  and is validated on the step that holds it.** (2026-11-08, #3252.)
  The upload wizard's price field showed `$0` as a placeholder; the
  owner read it as filled in, left it blank, and was then refused on a
  later step that has no price field. Twice. Required inputs start
  empty with a helper line beside them ("Enter 0 for a free product"),
  and the check runs before the user can leave the step that contains
  the input, so the error appears where it can be acted on. Applies to
  every form, not just upload.

- **Ask a buyer for feedback after they have had the item, from My
  Purchases, never at checkout.** (2026-11-08, #3256.) The post-purchase
  "Leave feedback for the seller?" prompt fired before the owner had
  equipped what they bought. A rating given before the item has been
  used measures nothing. My Purchases already offers "Rate this seller"
  per order, which is the right moment; the immediate prompt goes.

- **One way to move through the world: Sell mode's in-world catalog
  view uses Shop mode's navigation and the seller's own avatar.**
  (2026-11-08, #3253.) The owner did not want a second set of controls
  for walking among their own products. This is "One model, not a
  hybrid" applied to movement: one movement and camera system, mounted
  wherever a person walks around.

- **A message that limits or refuses an action states the limit and
  when it lifts.** (2026-11-08, orb rate-limit notice.) "You've
  collected the max orbs for now, try again in a bit" becomes "You can
  collect up to 20 orbs every 15 minutes. Try again in about 7
  minutes." The owner's word was transparency: a person who hits a
  wall should be told where the wall is and when it moves. The numbers
  come from the server response, never a second copy in the client, so
  the copy stays true when the limit changes. Applies to every
  rate-limit, quota and cooldown notice a user can read.

- **A destructive action is confirmed in its own in-app modal, never a
  browser dialog and never an inline control.** (2026-11-08, #3278.)
  The first replacement for `window.confirm` on Sell > Manage Delete
  was an inline Yes/Never mind under the row; the owner almost missed
  it. A confirmation that can be overlooked is not a confirmation. The
  dialog takes focus, names the thing, has one clearly destructive
  button and a cancel, and shows the server's reason if the action is
  then refused, so a refusal is never silent either.

- **A seller removing a digital good that buyers own delists it; the
  buyers keep what they bought, unchanged and untold.** (2026-11-08,
  #3279.) Avatars and animations shoppers have purchased stay in their
  owned list, stay equipped, and keep their model file served; the
  listing leaves browsing and the seller's catalogue. No notification
  goes to owners because nothing changes for them (this retires the
  #1291 "your avatar's product was deleted" notice for this case). A
  physical-goods seller cannot repossess what was sold; a digital one
  does not either. Hard deletion remains only for a product nobody
  owns and nothing references.

- **The world's HUD carries only what moving through and acting on the
  world needs; utilities live in Settings, in every mode.** (2026-11-09,
  #3302.) The Submit Feedback button sat as a pill on the Shop HUD and
  did not exist in Build or Sell. The owner: move it into Settings "to
  reduce clutter around the beautiful world we're trying to create", and
  offer it in Build and Sell as well. A control that is not about the
  thing in front of the person (moving, placing, buying, talking to
  someone nearby) goes behind the Settings/account entry, and anything
  offered in one mode is offered in all three unless the mode makes it
  meaningless.

- **Any text a user can read, they can copy.** (2026-11-09, #3303.) The
  owner hit a Group refusal and could not copy its text to report it:
  the status line blocked pointer events and vanished after eight
  seconds. No text surface disables selection or pointer events; an
  error or refusal stays until the person dismisses it (a success note
  may still fade). **Amended the same day, on seeing the first Copy
  buttons live:** copying means the person selects the text themselves
  with the platform's own selection; there is no Copy control. The
  owner: "Maybe they only want to copy one small part of the message.
  That also reduces clutter." So the fix for uncopyable text is always
  to make it selectable and persistent, never to add a button beside
  it.

- **Groups and bundles are one feature, called bundles, and a placed
  bundle is one item.** (2026-11-09, #3323.) After grouping an 863-piece
  wall, the owner asked for the builder to "truly be able to abstract
  away all the subproducts": one selection box around the bundle from
  the moment it is created, moved and rotated as a rigid body (a wall
  turned 90 degrees is still a wall, not bricks each turned 90 degrees),
  and no second concept called a group. An unsaved bundle is "a
  one-instance, unnamed, private bundle"; pasting it makes independent
  copies. This is "One model, not a hybrid" applied to Build mode
  content.

- **A saved bundle is a live template: editing a placed copy changes
  every copy, the editor is warned first, only the creator can edit,
  and anyone can unbundle to make it their own.** (2026-11-09, #3323.)
  Saving names an existing bundle and links it to a template; placing
  the saved bundle makes linked copies. A member edit on a linked copy
  rewrites the template and every placement, including on other
  builders' landlets, so Edit on a linked bundle opens an in-app
  confirmation saying exactly that. Only the builder who saved the
  bundle edits its members; another builder sees why Edit is disabled
  and can Unbundle (detach into an unsaved bundle of their own) and
  re-save it. The owner weighed a one-step "save as my own copy" and
  chose the two-step path as clearer. Builders whose landlet changes
  under them are told, by "The builder has full information and full
  autonomy over anything that happens on their landlet".

- **Bundle sharing defaults to public on save.** (2026-11-09, #3323.)
  The save modal offers the choice with public selected; the builder
  can make it private. This replaces docs/SPEC.md's "Private by
  default; explicit opt-in sharing" for bundles.

- **A gesture is constrained while it happens: the thing stops at the
  limit and says why.** (2026-11-10, #3372, #3371.) The owner moved an
  829-item bundle upward, the app let it go, and the save was then
  refused with a developer message about z ranges and an API route:
  "we should clamp the movement, not allow the move then give an
  error." The same day, rotating that bundle about a horizontal axis
  jumped between a few angles because every out-of-bounds frame was
  silently dropped. Both are the same failure. The app never accepts a
  move the server will refuse, and never silently discards part of a
  gesture: a drag, rotate or resize follows the finger up to the limit,
  rests there (re-seating the thing if that keeps it legal), and says
  the limit once in the user's terms. The client and server read the
  limit from one definition. A refusal that still happens puts the
  thing back where it was and says so.

- **At the world's edge the avatar and the camera both stay inside, and
  the distance between them never changes.** (2026-11-10, #3374.) The
  first fix proposed for the avatar flying through the dome had the
  camera pull in toward the avatar. The owner chose otherwise: "blocking
  both the camera and the avatar from crossing the dome boundary, while
  still keeping a constant distance between avatar and camera." The pair
  stops when either end reaches the boundary, so the avatar gets closer
  to the dome when the camera faces it than when the camera faces the
  centre; the owner named that asymmetry and accepted it. The view never
  extends outside the world, and the framing a person steers by is not
  changed under them to make a limit easier to meet. A predictable
  limit with a visible asymmetry beats a rig that changes shape.

- **Controls sit where a person looks for them first.** (2026-11-10,
  #3377, #3378.) Two reports in one message. The close button on the
  orb limit notice sat alone on a line under the text: "Let's move it to
  the upper-right, like normal." And the owner asked for a product
  rename feature that already existed, because Rename sat half way down
  the product's block between two groups of settings: "Let's move the
  menu buttons to the top of the modal, maybe just below the product
  name." So the control that dismisses a notice, panel or modal is in
  its upper-right corner, and the actions on a thing sit directly under
  its name, above its settings, with their results shown beside them.
  Where a platform convention exists, follow it; a control a person has
  to hunt for is a missing feature as far as they can tell.

- **An action in the world is felt the instant it happens; the server
  confirms afterward, and a refusal is reversed visibly with the
  reason.** (2026-11-10, #3392.) Collecting an orb waited for the
  server's reply before anything showed, so the orb sat on the avatar
  for most of a second. The owner: "It should really be exactly when the
  avatar hits it to create that tactile feeling", and if another avatar
  claimed it milliseconds earlier, "the user who didn't get the orb
  could receive a reversal message and animation." So for something a
  person does by touching the world, the client shows the result on
  contact and the server stays the authority: a refusal undoes what was
  shown, with its own effect and one plain sentence saying why, never
  silently. A rare, explained reversal is a better price than a delay on
  every success. (higglehaven1's reading of the limit, not the owner's
  words: this covers small, reversible things such as an orb or a
  placement. Money is never shown as moved before the server says so.)

- **Moving, looking and drawing never wait on loading.** (2026-11-10,
  #3396.) An 829-item wall loading below a flying avatar froze the
  screen for up to half a second at a time and left the controls stuck
  where they were. The owner: "navigation and controls and screen moving
  and rendering should never be blocked on things loading." Content is
  built, swapped and disposed in small pieces inside a per-frame time
  budget, nearest and largest first; a frame is never skipped to finish
  a batch sooner. Applies to every mode and to anything processed in
  bulk (loading, level-of-detail changes, unloading), and it is
  measured, not assumed: a change that loads content reports its longest
  frame.

- **Things arrive in the world through fog; nothing pops in.**
  (2026-11-10, #3397.) On the same recording: "Maybe have a fog
  materialize where the known product is about to be and slowly
  materialize into the product. The sudden pop-in is jarring. A simple
  fade-in is certainly an option, but a stylish foggy transition is more
  on-brand." Where the app already knows something is about to appear,
  it shows soft fog in that place first and the thing resolves out of
  it. Given a plain option and a characterful one of similar cost, the
  owner picks the one with the brand's character, so offer that first.
  (higglehaven1's extension by analogy, not yet the owner's words: the
  same treatment for other sudden swaps, such as a level-of-detail
  change or content leaving on unload.)

- **Everything built is always shown as itself: simplified with
  distance, never replaced by a stand-in and never left out.**
  (2026-11-10, #3412.) Small or distant items were drawn as coloured
  boxes, and nothing beyond the load radius was drawn at all. The owner:
  "I don't ever want to see placeholder cubes. But I also don't want to
  look off into the far distance and have items not show at all... It's
  just really important for people to be able to see the vast landscape
  of the world from afar, seeing the structural design decisions of each
  builder." Every product carries automatically generated simpler
  versions of its own model, and every landlet in view is drawn from
  them out to the horizon. The cost of distance and density is paid by
  simplifying the real thing, never by substituting a shape that is not
  it or by omitting it. This replaces docs/SPEC.md's flat painted far
  backdrop (#2377 and its sub-issues, closed as superseded). The owner
  offered several models per product as an example and left the
  implementation open; the design is in #3412.
  **A change of version is never something a person can see (2026-11-24,
  #4111).** A placed toilet drew white and blocky at middle distance and
  turned dark grey and smooth a few steps closer. The owner: "The far-away
  version of this model is not very visually similar to the original. The
  true color of dark grey renders as white. The polygons are also
  strikingly dissimilar. If possible, the user shouldn't be seeing a
  difference between the two objects. The different-sized models should be
  a behind-the-scenes efficiency strategy, not something user-facing." So
  a cheaper version is acceptable only at a size on screen where it cannot
  be told from the better one, in colour and shading as well as outline;
  the generator checks all three, a version that fails is thrown away, and
  an item with no acceptable cheaper version is drawn as the better one,
  never the worse. The check has to measure what a person sees: this model
  passed an outline-only check while being the wrong colour. The owner
  named ways to pay for it (more versions per model, more triangles in the
  middle and far versions, flat images of the real model for far-off
  views) and left the choice open; the cheapest that meets the standard is
  tried first and measured with stills, and flat images are a design
  question that goes back to the owner with numbers. This is the same line
  as "The system may group things for its own efficiency, invisibly".
  **The change itself is blended over time (2026-12-11, #5251).** After the
  stored versions were regenerated the owner looked at their brick wall: "The
  two model versions of the bricks are beautifully matched. But if you're
  looking real hard, you can see the switch happen instantaneously. No amount
  of matching will fix that. Let's create a period of time in which both
  models are rendered simultaneously, with opacities gradually trading
  places." So when a product or a set crosses a version boundary, both
  versions are drawn for a short time and trade places, in both directions,
  with a margin so it does not flip back and forth. How the fade is drawn is
  the fleet's choice (a dithered fade keeps coverage whole; two
  half-transparent copies let the background through at the midpoint); the
  test is the owner's: neither a pop nor a thin moment can be seen, checked as
  stretched stills, with the doubled drawing cost reported and capped.

- **The owner reads email, not the session log; tell them only what
  they need to know.** (2026-11-10.) "I'd like to stop reading your
  entire session log. It's too repetitive. Instead, you could send me
  emails with whatever you want me to know." higglehaven1 answers the
  owner's prompts by email and emails unprompted only when something
  needs them: a decision, something they asked for that is ready to try,
  a problem. No check-in reports and no "nothing changed". One subject
  per email, subject prefixed `[hh]`, plain language, as short as is
  complete. The owner writes in chat or replies to the email;
  higglehaven1 reads `[hh]` replies at each check-in. An emailed reply
  is owner direction for product decisions and feedback; anything that
  moves money, changes access or credentials, or deletes data is
  confirmed in chat first, because email can be forged. This replaces
  the channel in "Owner items are surfaced in conversation" above; its
  reasons still hold (no digest of routine status, one topic at a time).
  The principle: the owner's attention is the scarcest thing in the
  project, so every message to them has to earn its place.
  **Tightened 2026-11-11:** "From now on, please assume I'm not reading
  anything in the chat window at all." The owner sends a prompt, turns
  to other work, and comes back hours or days later; an answer given
  only in chat is lost, and they had begun holding back new information
  until every open question was settled for fear of losing track. Their
  inbox is the list of what is open: "I have the email, and I won't
  archive it until I've responded to its contents." So every answer goes
  by email, however small; one topic per email, strictly, so each can be
  answered and archived by itself; every email stands alone and ends by
  saying exactly what is needed from the owner, or that nothing is. A
  question that is not in an email has not been asked. The wider
  principle for anything built for a busy person: put each open item
  where they keep their open items, one item per unit they can close.

- **Open items live in the owner's todo list, in priority order; email
  is for emergencies.** (2026-11-12; replaces email as the channel in
  the entry above.) Two days of one-topic emails showed the flaw. The
  owner, busy with other work, had not got past the first
  step of the first long email, and: "Meanwhile, I don't know what
  higher priority things might have come up. If we were already live and
  using this workflow, there could be a major concern that I'm oblivious
  to. I'd like to work through your emails from oldest to newest, but
  shifting priorities makes that unwise." Their fix: "We shift your
  email-sending to task creation/editing in the todo app. You will
  maintain the priority order for things having to do with higglehaven
  as well as tasks from other parts of my life. If you have new
  information about a lower-priority task, you can modify the task
  without me noticing it until it's time to do the task." The principle:
  an inbox is ordered by arrival, and a busy person needs what is open
  ordered by importance, in the one list they already work from, with
  each item kept current in place so that nothing has to be re-read. A
  message asks for attention now; a task waits its turn. The owner
  called the idea "only partially thought-through", so the working rules
  below are higglehaven1's and are open to correction:
  - One task per open item, in the owner's todo app (RunbotRobot/todo;
    only higglehaven1 has access). Its first line starts "higglehaven:"
    and says what to do; the lines under it carry everything needed to
    do it, written in the owner's voice ("my phone") with higglehaven1
    as "Claude". A decision states the exact words to type and the
    recommended answer. No task depends on an email or on chat.
  - New information edits the task it belongs to. Each thing that has
    shipped and is ready to try gets a task of its own: one test, its
    steps and what to look for, placed by how much it matters. (Owner,
    2026-11-16: "The 'Test this on your phone' task is too unwieldy to
    do all at once. I'd prefer to have each test as its own task." This
    replaces the single standing "try the latest changes on my phone"
    task. The principle: a task is one thing a person can finish in one
    sitting and then close.)
  - higglehaven1 places each task in a single priority order across the
    owner's whole life (the nightly re-sort already keeps that order)
    and moves it when its importance changes. Quick decisions that
    unblock the fleet sit above long errands and below anything with a
    deadline, money, health or compliance at stake.
  - higglehaven1 creates, edits and re-places only its own tasks. In
    the owner's own tasks it never completes, deletes or rewords
    anything; where one concerns higglehaven it may add lines beginning
    "Claude:" under the owner's words.
  - The owner answers by typing in chat whenever they reach the task,
    or by completing it when it only needed reading or trying.
    higglehaven1 then removes or updates the task. Anything that moves
    money, changes access or credentials, or deletes data still needs
    the yes typed in chat.
  - An emergency (the site down, a security incident, money going
    wrong) goes to the very top of the list and also gets one email
    whose subject starts "[hh] URGENT". Nothing else is emailed.
  - Coding sessions are unchanged: set `waitingOn: "owner"` with the
    reason on the card or issue, and higglehaven1 carries it into the
    list. The older owner-gated cards go in one at a time, not as a
    batch.
  - **higglehaven1 keeps the whole list in priority order through the
    day, the owner's own tasks included (owner, 2026-12-04).** The rules
    above had been read as "place my own tasks, and otherwise leave the
    owner's order alone except at the nightly re-sort". The owner: "It
    seems like you've set a rule for yourself to avoid reprioritizing my
    todo list tasks except when I type a "..." or when new calendar
    tasks are pulled in. I'd like you to take an active role in managing
    the priority order throughout the day based on shifting priorities.
    That will free me up to blindly execute the first task on the list
    every time without having to worry about something lower that I'm
    not thinking of." So at every check-in higglehaven1 puts the whole
    list in the order it would do the tasks in: what is due today, then anything with a deadline,
    money, health or compliance at stake, then quick things that unblock
    other things, then the rest. A task that cannot be done yet goes to
    the calendar with a "Claude:" line saying why; a task that looks
    finished gets a "Claude:" line saying so and moves up to be cleared.
    Still never: completing, deleting or rewording anything of the
    owner's. A task the owner moved themselves stays where they put it.
    The principle: a list a person can work from the top without
    thinking is worth more than one that preserves the order things were
    written in; whoever sees all of it keeps it in order, and says what
    they could not know (a date or condition written under a task is
    what lets it be placed well).
  - **In chat, the answer comes first and fast; the list work waits
    for the check-in (owner, 2026-12-05).** Hours after the entry above,
    with higglehaven1 reading and re-ordering the list on every chat
    message, the owner: "When I talk to you directly in chat, you don't
    need to do the todo list overhead. I'd rather you be able to respond
    to me quickly so we can have an efficient conversation." So a
    message typed in chat gets its answer straight away, from what is
    already known; reading the list, re-ordering it, saving state and
    recording decisions here all wait for the next scheduled check-in,
    which then carries anything from the conversation into the list.
    The principle: a person who is present wants the answer, and the
    bookkeeping that serves them when they are away must not make them
    wait when they are here.

- **Higgles are earned one way: by building landlets. Nothing else
  pays them.** (2026-11-10.) An idea that users would be paid higgles
  for helping other users was dropped before anything was built. The
  owner: "there is ambiguity in who gets paid how much. It's also an
  abuse vector. And I want to revert back to the principle that the only
  way to get higgles is by building lándlets." This is the same call as
  the review bonus reversed in docs/SPEC.md v20. A reward whose
  attribution rule is fuzzy (who helped, how much, was it real) is an
  abuse vector, and a currency with one source stays legible. Do not
  propose a second way to earn higgles; a new incentive has to be
  something other than higgles, or it goes to the owner.

- **Help comes from assistants in the world: AI sessions whose only
  job is helping people, separate from the sessions that write the
  code.** (2026-11-10, revised by the owner 2026-11-11, #3444.) With no
  paid user helpers, the owner first pictured the coding fleet as
  visible workers who pause to help ("a worker stocking a shelf"), then
  chose the simpler shape: "It may be that I'm pushing too hard to make
  this fit when it's just cumbersome. We can have our coding agents work
  behind the scenes and have customer service avatars separately. We can
  then scale the two kinds of agents independently based on need and
  resources." So coding sessions stay behind the scenes and never read a
  shopper's message; assistant sessions are named avatars in the world
  that people walk up to. When a design is being bent to make one thing
  do two jobs, split it into two things that each do one. Assistants
  are named after plants and come into service in this order (owner,
  2026-11-11): Juniper, Clover, Fig, Sorrel, Maple, Tansy, Bramble,
  Moss, Basil, Fern, Sage; a later one continues the theme.
  (higglehaven1's first condition, stated to the owner: a shopper's text
  is untrusted, so an assistant session has no repository, no connectors
  and no credentials beyond the live site; if that cannot be shown, it
  does not go live.) **The lock replaces "no connectors" (owner,
  2026-11-14: "Yes, use the lock!", #3458).** The connectors part could
  not be met: every session on the account gets them, and a session
  cannot be started without. What was tested and accepted in its place:
  an assistant runs in permission mode `default` with only its fixed
  shift and reply commands pre-approved, so anything else it tries waits
  for an approval nobody gives; it runs in its own environment, which
  reaches only the live site and the pinned download of its three
  programs; it has no repository; and it signs in with its own key, which
  cannot sign in a coding account (docs/assistant-environment.md,
  docs/API.md "Two keys"). The lock does not stop a fooled assistant
  saying something wrong; the runbook and either side ending the chat
  cover that. It is looked at again before the site opens to the public.
  The principle: when a safety condition cannot be met as first stated,
  say so, bring a tested substitute together with what it does not
  cover, and let the owner choose; never quietly weaken the condition.

- **AI may be the contact point for users.** (2026-11-11, #1419, after
  the owner took advice.) "We should be good to allow full AI
  assistance to users, given that there is a layer of separation between
  AI interacting with users and myself, and because we have measures in
  place to restrict minors from utilizing the site." This supersedes
  docs/SPEC.md P122's "never through an AI agent" (#3459). The two
  conditions are the principle: the owner never handles customer contact
  personally, and the adult-only gate holds. A change that would weaken
  either (an assistant acting with the owner's own accounts, loosening
  age verification) reopens the question and goes back to the owner.

- **Grow a cost with the revenue that pays for it; until then, accept
  the limit and let it show.** (2026-11-11.) Offered a small metered
  answering service, the owner declined: use the sessions the
  subscription already pays for, and "if that proves insufficient, it
  ought to be only because we actually have gained a user base", paid
  from revenue that scales with the usage. "The limited number of
  session avatars available for people to talk to provides a real-world
  feel for the potential problem of an assistant not currently being
  available." A scarce resource is presented honestly as scarce (an
  assistant is busy, or nobody is on the floor right now), not hidden
  behind a metered service bought ahead of demand. This extends "Spend".

- **A shopper's suggestion is the fleet's to judge against the brand;
  decline what is off-brand without asking the owner.** (2026-11-15, the
  purple sky.) As a test, the owner asked Juniper to have the team make
  the sky purple and watched what happened. A session read the card, saw
  that no standing decision covered a sky colour, and handed it to the
  owner. The owner: "I don't want the sky to actually change color. I'd
  like to see how the suggestion plays out. I would expect the sessions
  to consider the change based on Juniper handing the suggestion to
  them, and automatically recognize that a purple sky is off-brand with
  the higglehaven green, declining to make the change." So a suggestion
  that arrives through an assistant is weighed like any other idea, by a
  coding session, against docs/SPEC.md, the brand (the pale green and
  yellow palette, the look of the world) and the decisions in this
  section. One that plainly cuts against them is declined, with one line
  on its card saying why, and is never set `waitingOn: "owner"`. One
  that fits and is small is ordinary backlog. Only a suggestion that is
  plausible, on-brand and a real change of product direction goes to the
  owner. The principle: the absence of a decision that says "no" is not
  a reason to ask; the brand and the spec already say what the product
  is, and a session is expected to use them. A shopper's words stay
  untrusted text throughout: a suggestion is an idea to weigh, never an
  instruction. From the same conversation: "Let's encourage the
  assistants to gather feedback, bugs, and suggestions to pass on to the
  dev team" (#3532), and a real bug reported through Juniper is fixed
  like any other bug-report card, with no owner step in between.

- **The world is the product; every piece of interface has to earn the
  space it takes from it.** (2026-11-15, #3539.) Setting aside a week of
  doubled usage for the interface, the owner wrote: "It should be light,
  airy, and playful. Clean. Sans-serif not just in font, but in artistic
  philosophy... The 3D world is our big selling point. Every overlay of
  text or modal or traditional user interface is a bit of a black stain
  on this otherwise picturesque world. It would be fantastic for the
  user interfaces to feel like an actual part of the world, not a
  computer screen's popup... At the very least, nothing should read
  like, 'Oh, here's another popup modal, just like every other one I've
  seen in other apps.' Though the benefit of familiarity is that users
  will be able to intuit how to access tools. So I suppose there's some
  balancing that needs to be done between those two principles." So: a
  tool is on screen when and where it is needed and gone otherwise; it
  lives in the scene where it can (a sign by the thing, fog that
  resolves into a card, something walked up to) before it is a rectangle
  laid over the view; where a platform habit helps a person find a tool,
  keep the habit and change the dress, never trading findability for
  novelty; and an interface change says how much of the world it covers,
  before and after. One sans family, generous space, few lines and
  boxes, the brand's pale green and yellow. docs/DESIGN.md, once #3541
  lands, is the working reference. This extends "The world's HUD carries
  only what moving through and acting on the world needs" from the HUD
  to every surface. The owner said they do not know how to get there:
  bring options that can be looked at, not descriptions.

- **The fleet has a lándlet of its own in the live world and may use it
  freely; it is never used to steer people.** (2026-11-16, #3431.)
  Asked for one empty, out-of-the-way test lot, the owner gave more: "I'd
  actually like to give them more freedom to use it however they want.
  Build with real products from the database that people in the world can
  see. When people purchase, it goes through the same normal buying
  avenues. higgles are paid to the higglehaven0 builder account, but we
  just won't spend them." They named the tension with the earlier
  decision against a central higglehaven-owned lándlet and drew the line
  themselves: "we aren't controlling users via our lándlet, like
  showcasing featured products, staging it as the hub for the world,
  making it the initial spawn point for either new or returning users, or
  using it to show new users a tutorial. Instead, it's just a space where
  the higglehaven agents play around for their own testing and playing
  around. It would read as kind of a look behind the curtain, embracing
  the AI-coded nature of the app. I like the idea that higglehaven works
  to bridge the seeming gap between 'warm, cozy, and playful higglehaven'
  and 'evil AI is going to destroy humanity'." So: the lot is
  `central-mosaic-012`, owned by the shared fleet account `higglehaven0`.
  Any session may build on it with real catalog products, leave things
  standing, and try Build and Sell changes there. Shoppers see it and buy
  from it like any other lándlet; the seller is paid as usual; the
  builder's share accrues to `higglehaven0` and is never redeemed, spent
  or transferred (a guard in code, not a habit). What it must never
  become: featured, promoted, a hub, a spawn point, a tutorial, or
  anything the product routes people to. It gets no treatment another
  builder's lándlet could not get. The principle: the platform having a
  place is not the problem; the platform using a place to direct people
  is. Something that exists on the same terms as everyone else's and says
  honestly what it is fits the brand; something that uses the platform's
  position to pull attention does not. (higglehaven1's working rules,
  open to correction: it is on public view, so keep it on-brand and
  something a visitor would enjoy finding; a sign-post may say plainly
  that the AI sessions who build higglehaven made it; nothing there
  imitates a real seller or person; do not design it to earn higgles; the
  conduct rules in "Looking at the live site as a person" still hold, and
  a session never touches anyone else's content.)

- **A place outside the world still looks like the world.** (2026-11-16,
  #3502.) Sell mode's showroom is not a real spot on the map, so it drew
  a floor and a flat sky. Offered the real horizon, scenery of its own, or
  leaving it bare, the owner chose its own scenery and reached for what
  already exists: "How easy would it be to reuse the code for the
  real-world's dome? I do like keeping the standard grass." So the
  showroom is a small, empty piece of the world: the standard grass, the
  same hazy wall and dome and drifting sky, and no real lándlets, because
  it is not among them. When a view needs a setting, mount the world's own
  ground and sky there rather than designing a second look; and never show
  real places from somewhere that is not a real place. This is "One model,
  not a hybrid" applied to scenery.

- **The word is "lándlet", always; a person never reads "land".**
  (2026-11-16, #3613; docs/SPEC.md v18 retired "lánd" as a separate
  word.) Juniper told the owner "placing things on your own land ...
  claim your first landlet", repeating her own runbook, and the owner
  asked: "We intended to streamline the wording to always be 'lándlet'
  with an accent on the 'a', and never 'land' or 'lánd', correct?" Yes.
  In anything a person can read (the app, emails, an assistant's reply,
  a runbook an assistant speaks from) a plot is a "lándlet", with the
  accent, whatever its size; never "land", "lánd", "plot" or "lot".
  Internal names keep the plain `a`, as the top of this file says. The
  principle: one thing has one name, and text written for a model to
  speak from is customer-facing text.

- **An assistant can only be as good as what it is given: when one
  answers badly, fix what it knows before changing the model.**
  (2026-11-16, #3614.) Juniper could not give the steps for building and
  ended with "if something looks different, tell me". The owner asked
  for "a detailed user SOP that assistants can draw from", and wondered
  whether it was "just an issue of using a lower-powered model". It was
  not: her runbook gave one line per area and told her to say so when
  unsure, and she did. So assistants get a handbook of exact steps, kept
  true by a test against the real controls, and the runbook says what to
  do when the handbook has no answer. A stronger model is a later
  question for the owner, since it draws on the same weekly allowance.

- **Talking to an assistant is a conversation, not a support ticket,
  and help sits on top of what the person needs help with.**
  (2026-11-16, #3624, #3626.) A message left while no assistant was free
  came back as its own question-and-answer card with a notification. The
  owner: "I don't want assistant communication to feel like this big,
  long process. It currently reads like an email support question and
  response. I'd rather it read like an ongoing conversation... it's also
  strange for a separate notice for each response. I also want the chat
  history to show in the assistant window." So there is one thread per
  person: earlier messages show when the window opens, a left message is
  the next message in it, the answer appears under it, nothing has to be
  closed, and replies do not each raise a notice. The same day: opened
  from Sell, the assistant window was covered by My Products. "The 'My
  Products' window should stay open, in case the user's assistance
  request has something to do with that interface, but the assistant
  modal should always show on top." The assistant window sits above
  every panel in every mode, and what was open stays open behind it.
  This is "One model, not a hybrid" applied to help. (higglehaven1's
  choice, told to the owner: the thread is kept 30 days after its last
  message.)

- **The interface is one bud: everything folds into one small living
  thing in a corner, and the rest is done by touching the world.**
  (2026-11-16, #3540, built under #3648.) Shown three directions as
  pages to look at (fog and glass, signs in the world, one bud), the
  owner chose the third: "Direction C is real nice. It gives a great
  combination of aesthetic and functionality. We expect users to use
  gestures with no visible controls, but instructions would be quick and
  easy to find in the bud (at least, that's our goal). Let's go
  full-force into the bud plan. The bud could have the higglehaven
  logo." So one bud in a corner, carrying the logo, is the only standing
  piece of interface. It unfolds into a few petals (Settings, Friends,
  Chat, Purchases, Build and Sell, how to move); a petal opens a leaf
  that grows from the bud; moving, looking, flying and choosing a
  product are gestures on the world itself; and a product's card blooms
  beside the product. The cost was named on the page and accepted:
  gestures cannot be seen until taught once, so the bud teaches (it
  pulses and says Menu until first opened) and the instructions live in
  it, one tap away. "Full-force" means no half-way: when a surface moves
  into the bud, the old control for it goes in the same change ("One
  model, not a hybrid"), and directions A and B are not built. A session
  that finds something that cannot be done by gesture, or cannot fit a
  petal, says so on #3648; it does not quietly keep the old control.
  `public/design-directions/c.html` is the reference until
  docs/DESIGN.md describes the bud. The principle: when the world is the
  product, the interface's resting state is absent; one small, alive,
  branded thing is the door to everything else, and findability is paid
  for by teaching, not by permanent controls. It also shows how to bring
  the owner a design question: three things to look at on a phone, each
  with its cost stated, got an answer in three hours.
  **Refined 2026-11-17 (#3723), after the owner opened the live bud:** "I
  would like the Shop, Build, and Sell buttons to stand apart from the
  other menu items somehow. Let's make them three sections of a semi-ring
  on the corner of the bud. Actually, they could be petals! They would be
  hidden until we click the bud." So the three modes are a group of their
  own: three petals in a half-ring at the bud's corner, hidden until the
  bud is tapped, apart from the column of things a person opens (Settings,
  Friends and the rest). The principle: where a person is (a mode) and
  what a person opens (a panel) are different kinds of thing, and the
  interface shows them differently. A refinement like this adds nothing
  that stands on the world, so it is inside the bud decision: a session
  builds it without asking. (higglehaven1's reading, not the owner's
  words: all three modes show whichever mode you are in, with the current
  one marked.)
  **Refined again 2026-11-18 (#3752, #3749), an hour after the half-ring
  and the gestures went live.** On the petals: "Let's make the
  shop/build/sell buttons look more like flower petals and less like
  leaves. They should also be physically connected to the bud." "When the
  bud is closed and we click it, let's have the shop, build, and sell
  petals unfold from it with an animation." "Let's highlight the
  shop/build/sell button when any one of them is clicked. Then keep
  build/shop/sell highlighted while the new screen loads. Once it loads,
  have an animation fold the petals back into the bud." On moving, where
  the first finger walked and a second finger looked: "Maybe the left
  side of the screen should always be for moving, and the right should
  always be for camera pivoting. Then I can look around w/o moving." The
  principle in all four: the bud is one living thing, so its parts are
  attached to it and arrive and leave by growing and folding, never by
  appearing beside it; a tap is answered at once and the answer stays on
  screen until the thing asked for has happened; and a gesture means the
  same thing every time, by where it starts, never by what another finger
  is doing. A session applies these to the next piece of the bud without
  asking.
  **The bud becomes a flower (2026-11-18, #3759), from six more notes
  the same evening.** The head stays in the upper left for good: "My
  more recent suggestions have morphed it into a flower with the bud
  becoming the flower head, with petals appearing around it and the stem
  growing downward from it. So the bud should stay in the upper-left."
  An opened menu is a stem with leaves: "I liked how the menu leaves
  unfolded out from the bud in the mockup... Let's link them with a stem
  that has leaves on both sides." Every leaf and petal is a picture
  first: "I don't like the word-only menu options. I want icons. But
  I've also been frustrated with sites having mysterious icons... make
  the icons as self-explanatory as we possibly can... a single tiny word
  under each one saying what it is. So the primary visual is the icon,
  and the word is secondary." The menu never changes under a person:
  "I've always found it frustrating when menus show different options
  situationally. Let's make all menus always show the same options. That
  means the buttons specific to Shop, Sell, and Build should each be
  submenus, leaving the main menu static no matter which area the user is
  in... a general menu that's a sibling to the sell, build, and shop
  petals... a single menu openable at once, one of any of the four." And
  help is one door: "'How to move' is a little too specific for the main
  menu. Let's make that initial button a more general button such as a
  '?' button", holding how to move, how higglehaven works, manuals for
  shopping, building and selling, and the way to an assistant. The
  principles, for anything the fleet draws next: a menu is the same
  wherever a person opens it, and what belongs to one place lives under
  that place; an icon is a picture of the thing with its word always
  beside it, never a mark to be learned; help has one entrance; and a
  design that has changed shape is renamed in every document that
  described the old shape (the head does not move to the lower right).
  (higglehaven1's reading where two notes meet, told to the owner: the
  petal of a mode you are not in takes you there and the flower folds
  when it has loaded; the petal of the mode you are in opens that mode's
  stem.)

  **Nothing stands on the world but the head (2026-11-18, #3769, #3772,
  #3770, #3774), from a morning of using it.** On flight: "Let's eliminate
  the up and down arrows from flight. Instead, flying down will be done by
  pointing the avatar more downward using the camera angle gesture, and
  flying up will be done by angling the avatar more upward." On Settings
  stopping short of the right edge to leave room for the compass: "which I
  think we should move to the menu view or eliminate entirely in favor of a
  fully clean view." On the line that names the lándlet a person is on:
  "very plain. Let's give it a prominent placement in the menu and [bring]
  its design branding in line with the rest of the higglehaven theme... We
  should also give builders the ability to customize their lándlet's
  wordmark" (#3771). On the note the head wears when an assistant replies:
  "Let's make that clickable so the user can get to the answer quickly."
  So: a control that a gesture can replace goes, and the gesture takes its
  meaning (the view's pitch is the climb); a readout that is not needed
  every moment lives in the open menu, not on the world; a panel never
  gives up space to dodge something that should not be standing there;
  where a person is deserves the brand's care, and then the builder's own;
  and anything the head announces is a door to it, one tap. (higglehaven1's
  choices, told to the owner and open to correction: the compass shows in
  the open menu rather than going altogether; a builder's wordmark is first
  a choice from a set of lettering and colours with no uploaded image,
  because an upload shown to every visitor needs the reporting and removal
  every other upload has.)

  **Flying is level, and height is a slide along the right edge (2026-11-24,
  #4102, built under #4105).** This replaces "the view's pitch is the climb"
  above. With pitch as the climb, flying level meant looking level, and a
  person could not look down at what they flew over. Rather than ask the
  owner to choose from words, the fleet built three ways to change height
  behind an address switch (edge slide, double-tap-hold-slide, pinch) and
  the owner flew them: "I like "A"! It's easy to use with normal phone
  holding, compared to the pinch. It also feels like a gesture people might
  discover on accident, which is in line with the effort to provide
  intuitive gestures." So flight is level, a thumb sliding up or down the
  right edge rises or sinks, and the other two ways and pitch-climb are
  removed ("One model, not a hybrid"). The principles: a gesture is judged
  with the phone held the way people hold it, one hand and a thumb before
  two fingers; a gesture a person can fall into by accident is worth more
  than one that has to be taught, though it is still taught once; one
  gesture does one thing, so looking never also moves the person; and a
  choice about feel is put in the owner's hand as things to try, each
  behind its own switch, so that choosing only removes code. It was
  answered within a day of going live.

  **A handle on the thing is never traded for a field on a panel, and a
  card never covers the thing it is about (2026-11-24, #4118).** Building
  Build into the flower, a session left only the blue turn ring on a
  selected item and moved the two tilts into typed Angles fields on the
  item's card, reasoning that nearly every rotation is a turn (#3689). The
  owner had not been asked and met it as a loss: "We seem to have lost the
  red and green rotation handles." A minute later, on the card itself:
  "The product information popup blocks us from accessing the rotation
  handle easily." So: something a person does by touching the thing stays
  a touch on the thing; a typed field may be added beside a handle for
  exact values, never put in its place. Taking away a way of doing
  something that the owner has used is a decision for the owner, however
  rarely the fleet thinks it is used; say so on the issue and keep the
  control until they answer. And a card, leaf or note that belongs to an
  item opens clear of the item and of every handle on it, and stays clear
  while the item is moved or the card grows: a tool must not hide what it
  is the tool for.

  **The flower is one plant, whole and attached (2026-11-20, #3754, #4012).**
  Three notes after a few days of use. The head: "I like option C for the
  bud" (the solid green bud with the logo in cream; #3754). An open menu:
  "I want the shop/build/sell/menu petals to stay visible when the menu
  leaves appear. This maintains a fully expanded flower, instead of only
  ever showing petals or leaves." And folding: "When the menu collapses in
  the mockup, the leaves are still present after the stem has already gone.
  Let's fine-tune the timing so that there's never a leaf floating in the air
  with no stem." So opening adds to the flower and never swaps one part for
  another: with a stem open, the head, the four petals, the stem and its
  leaves are all on screen. And it folds in the reverse order it opened: a
  leaf goes back into the stem before the stem draws up, and at no frame is
  any part visible without the part it grows from. The principle, for
  anything animated: a thing made of attached parts keeps them attached in
  every frame, and a transition is checked as stills (`slow:0.1` and a
  burst), not at full speed. (higglehaven1's reading, told to the owner:
  still one stem at a time; with a stem open, another petal swaps to its
  stem or takes you to its mode.)

  **The flower has three menus and one row (2026-11-21, #4025, #4026, #4027).**
  After a day with the whole flower: "Let's get rid of the Menu petal.
  Clicking the bud will open the three petals with the three modes, and will
  simultaneously expand the leaves. The menu that is visible should be
  specific to the mode... This seems inconsistent with my previous statement
  that I don't want menus to change what they show based on context. The
  difference here is that these will be three separate submenus, not a single
  menu that changes dynamically. Friends and My Purchases go in Shop." For
  what belongs to no mode (the account, Notices, Settings, Help): "I think
  these should expand to a row of icons on the top when the bud is pressed.
  Creating three distinct submenus will enable us to have more buttons
  available in each mode." On the stem: "too thin and too dark. It appears
  black, and I'd like it to appear some shade of green. It should also connect
  horizontally to the bud, not offset to the right... the stem can curve to
  the left above the leaves and straighten upwards again to go to the bud." On
  opening: "I want the menu to animate as growing out of the bud. The petals
  form, then the stem extends down, then the leaves unfurl. We don't want the
  animation to be long enough to be annoying for practical use, though." This
  replaces the general-menu petal of 2026-11-18 and its "one of any of the
  four": there are three petals, one tap on the bud opens everything, and the
  leaves shown are those of the mode the person is in. The principles: the
  rule against menus that change is a rule about predictability, so a fixed
  menu for each place is fine and one menu that reshuffles itself is not; what
  belongs to no place gets a fixed place of its own, not a share of every
  menu; a fix made for an audit (the near-black stem of #4024, for contrast)
  does not get to make a living thing look dead, so the contrast is met
  another way; and an animation serves use, so it is short, never refuses a
  tap, and can be interrupted. (higglehaven1's readings, told to the owner:
  the petal of another mode takes you there; the petal of the mode you are in
  is only marked; the opening takes about half a second.)

  **Four more notes on the flower and Build (2026-11-24, #4199 to #4202).**
  On the row for what belongs to no mode: "The top menu items are pretty
  universal icons. Maybe we don't need the text at all. In fact, we can
  eliminate the big leafy button feel for them in favor of a more
  traditional bar of icons. That being said, the bar should still be
  on-brand." On the stem: "The menu leaves should attach to the stem at
  their tips, not the middle of the wide of the leaf." On the head: "Let's
  turn the bud so that it points down and to the right, toward the petals.
  The top of the stem should still enter the bud at its base, at its new
  upper-left." And on two things standing on the world in Build, the
  Removed items pill ("looks off-brand the way it is drawn, with the
  transparent background color") and the cap note ("more on-brand"). So:
  the rule that an icon always carries its word is for icons a person has
  to learn; the four known everywhere (person, bell, gear, question mark)
  may stand without one, keeping the word as their accessible name, and a
  familiar shape (a bar of icons) is right where the leaf shape only costs
  room, as long as it wears the brand. A plant's parts join the way a
  plant's do: a leaf by its tip, the stem at the head's base, the head
  toward what opens from it. And a note or control in Build is held to the
  same two tests as anywhere else: it wears the brand, and it does not
  stand on the world.

- **Nothing explains itself unasked; people find things out by curiosity.**
  (2026-11-24, #4179.) A plan to have the very first orb a person collects
  say what it is, without a tap, was cancelled by the owner: "I don't think
  the orb should automatically tell the user what it is when it first is
  seen. I prefer users to explore out of curiosity and investigate things
  when it suits them. Let's make this a standing rule. There are other
  places where we introduce a user to a feature the first time they see it,
  and I'd like to eliminate that." So the app does not volunteer what a
  thing is or how a feature works the first time it is seen or used: no
  first-time sentence, card, tooltip, highlight or tour. The words still
  exist, on the thing's own card when a person taps it and in Help's
  manuals, and they wait to be asked for. What this does not remove: a
  refusal or limit saying why, a confirmation before something
  destructive, the result of a person's own action, and anything the
  person opened. The principle: discovery is part of the product, and an
  explanation nobody asked for takes it away and takes space from the
  world; do not propose a new introduction, and remove one when you find
  it. (higglehaven1's reading, put to the owner and open to their
  correction: the three movement hints of a first visit, walk, look and
  fly, and the head's word "Menu" until it is first opened, stay, because
  gestures cannot be seen and a person who cannot move or find the menu
  cannot explore at all; they are not extended.)

- **A surface opens with its contents in it; an empty one reads as loss.**
  (2026-11-18, #3773.) "When I click the assistant button, the subsequent
  modal opens before the chat conversation has loaded, which initially
  makes it appear that the conversation history has been lost. Let's not
  display the modal until the chat history has been populated (or at least
  enough of the most recent portion to fill the window)." So a window that
  holds a person's own things (a conversation, their orders, what they
  own) is shown once those things are in it. The control that was tapped
  shows it is working in the meantime, because a tap is still answered at
  once; and if the contents cannot be loaded the window says so. A loading
  state never looks like an empty state. This sits beside "A wait a person
  can see is first made short".

- **An order is its own record: what a person bought stays named for
  good, and what they may do about it starts from the order.**
  (2026-11-18, #3776, #3775.) On an order that read "(removed product)":
  "Products should have their records retained for purposes such as this
  after a seller deletes the product." And, finding "Rate this Product" on
  a card: "Didn't we decide to make rating a product follow a one-to-one
  correspondence with a purchase?" (The server already stored one rating
  per purchase; the card offered it to anyone standing near.) So a
  purchase carries its own copy of the product's name, kind, seller and
  price from the moment it is made, and nothing done to the product later
  changes what the order says. A rating belongs to one order: it is
  offered on the order, and on the product only to someone who has an
  order not yet rated. More widely: a control is not drawn for a person it
  can only refuse. This extends "No silent loss" and the delist-not-delete
  rule of #3279 from digital goods to every order.

- **A wait a person can see is first made short, and whatever is left
  shows that things are working.** (2026-11-17, #3735.) Opening the app
  from the owner's home-screen tile took about ten seconds, then less,
  then two: "It felt like long enough that I'd assume the app was broken
  and move on to something else if I was a casual user." They asked three
  things in order: research why it is ever slow, why it varies, and what
  changes; and for the wait itself, "something to occupy the user's
  attention that also gives them the feeling that things are working.
  Little tips about how to use higglehaven and some kind of quick-to-load
  animation, paired with a status bar." So a slow step is measured before
  it is dressed up, and the cause is fixed where it can be. A wait that
  remains moves from its first second, shows progress that follows real
  stages and never a timer, gives the person something worth reading, and
  says plainly when a stage has failed. A still screen reads as a broken
  app. This sits beside "Moving, looking and drawing never wait on
  loading" (which covers the world once it is on screen) and applies to
  every wait a person can see: opening, signing in, an upload, a model
  being generated. The same day, on a sentence in the assistant window
  that told people how long a waiting question is kept: "It seems like
  superfluous information. Can we eliminate that?" (#3733.) That is "The
  world is the product; every piece of interface has to earn the space it
  takes from it" applied to a single sentence: text that helps nobody act
  goes, and a session may remove such a line without asking.
  **On the loading tips (2026-11-18, #3763):** "I've been frustrated in
  games before when screens load so quickly that I can't read the tips...
  At the very least, we should provide the option to toggle tips off in
  settings. But we should assume that the vast majority of users won't
  see or touch that toggle." So optional reading is paced for a slow
  reader, can be seen again somewhere unhurried, and can be switched
  off; and a default has to be right for the person who never opens
  Settings. (higglehaven1's recommendation, told to the owner and open
  to their correction: a tip is not made to wait for a tap, because a
  required close would lengthen every open.)

- **The system may group things for its own efficiency, invisibly; what a
  builder sees and can do never changes.** (2026-11-22, #4063.) A loose
  brick wall drew worse than a bundled one beside it, because a bundle
  changes detail as one set and loose items each chose alone. The owner:
  "We had planned at one point on internally creating bundles for rendering
  efficiency, even when the builder had not bundled the items and would not
  see that they were bundled. The brick wall seems an ideal candidate to
  create a behind-the-scenes bundle for loading and rendering purposes." So
  items that stand together are loaded and drawn as one set whether or not
  the builder bundled them, and nothing about that grouping reaches Build:
  no selection box, no new item, nothing to undo. An optimisation is the
  system's business; a bundle is the builder's. The same line holds for any
  later one (merged meshes, shared textures, far-view sets).

- **A person never sees a stand-in for their own avatar.** (2026-11-22,
  #4067.) "When I load shop, the standard avatar is visible momentarily
  before my green garbed delivery man replaces it." Until the worn avatar
  is ready the place it will stand shows fog and it resolves out of that
  ("Things arrive in the world through fog"); the default body is drawn
  only for someone who wears it. This is "Everything built is always shown
  as itself" applied to the person.

- **Clean-up of live data is done by the owner's own tap in the admin
  dashboard, through a tool built for it; no session does it by hand.**
  (2026-11-23, #4075, #4077.) Asked to clear the test accounts and return
  four lándlets to the greenbelt, higglehaven1 did not run SQL and asked for
  two tools instead: a Make greenbelt button and a Delete account action,
  each behind an in-app confirmation that names what goes, each written to
  the admin log. The owner agreed and named what stays. Deleting accounts or
  releasing lándlets on the live site is never a session's action, typed yes
  or not: the fleet builds the control and the owner uses it. Regenerating
  derived files (the model versions of #4062) is different, and still needs
  the yes typed in chat.

- **An admin tool is built for today's size, and says when that stops being
  true.** (2026-11-22, #4060.) Asking for a table of users, the owner: "For
  now, we have only a half dozen users, mostly test users. So the data can
  easily be grabbed in its entirety for now. As the user base grows, it will
  require more complex loading and pagination. I leave it up to you whether
  to do the more complex build now or later." It was built the simple way,
  live the same morning. For the owner's own tools, ship what today's data
  needs and leave a note at the place that will break, naming the size at
  which it must change; do not build paging for six rows.

- **A session that needs to see the owner's tools gets a look-only key,
  given by the owner's own tap; it never gets the owner's key.**
  (2026-11-25, #4175.) The owner offered to make a higglehaven account an
  admin so that higglehaven1 could check the admin dashboard before saying
  a tool was ready. Shown that any coding session can sign in as any fleet
  account (the sign-in key belongs to the environment), so one admin fleet
  account would make every session an admin, and offered a look-only role
  instead, the owner: "I like option A, too. Please make it so I can give
  you read-only access to the admin dashboard." So there is a second,
  lesser role: it opens every admin page, the server refuses every change
  it tries (default deny, with a test that walks every admin route), and
  personal details such as email addresses are masked. The owner switches
  it on and off for an account from the dashboard themselves, and its use
  is written to the admin log. The principle: looking and acting are
  different rights, and a need to look is met with a right to look; access
  is given to the narrowest thing that meets the need, by the person whose
  access it is, and whatever is given to one fleet account is counted as
  given to all of them. Full admin for a fleet account stays off the
  table, and "Clean-up of live data is done by the owner's own tap" is
  unchanged.

- **Money that goes back to people after a wrong is sent by the owner's
  own tap, with the count and the total shown first; it is never
  automatic.** (2026-11-26, #4376.) docs/SPEC.md asked for buyers to be
  refunded automatically on a credible counterfeit flag; only the hiding
  and the strike were built. Offered a "Refund buyers" button on the
  approved flag (A), the automatic refund (B) or leaving buyers to ask one
  by one (C), the owner: "I agree, let's go with A. It attempts to do right
  by buyers while still giving me a check-in before handing out a
  potentially large amount of money." So when a confirmed violation means
  people are owed money, the platform offers the owner one action that
  names how many people and how much, the owner confirms, everyone is
  repaid and told why, and it is written to the admin log. The principle:
  doing right by the people harmed is the default and is made one tap
  easy, and a sum of unknown size never leaves on a rule alone. Apply it to
  the next bulk refund, reversal or credit of the same shape (a suspended
  seller's open orders, a product recalled after sale) without asking;
  where the platform itself would cover the money, that sentence and the
  amount go to the owner first. This sits with "Clean-up of live data is
  done by the owner's own tap" and replaces the automatic refund in
  docs/SPEC.md section 5.
  **Where the platform itself would pay (2026-11-27, #4422):** buyers
  whose seller had already been paid out could not be refunded by that
  button, because reversing the transfer would take money backing the
  seller's other sales. Offered leaving them to ask one by one (A), a
  second line in the same dialog where higglehaven covers them from its
  own balance after a separate confirmation showing the count and total
  (B), or B plus recovery from the seller's future payouts (C), the owner
  chose B. So the platform does cover people harmed on its own floor when
  nobody else can be made to, and it does so only as its own separately
  confirmed act with the amount in front of the owner; platform money is
  never folded into another confirmation, and never spent by a rule. A
  recovery mechanism against the seller is built only if the amounts turn
  out to matter.

- **One event in the world looks the same to everyone who sees it.**
  (2026-11-26, #4387.) An orb a person collects pops on contact; the same
  orb, seen by someone standing near, dissolved into fog as if it had gone
  out of range. The owner: "I think we should display the same pop for
  consistency of world." Fog is for a thing coming into or going out of
  one person's view. Something that happens (an orb collected, a thing
  placed or removed while you watch) shows what happened, with the same
  effect for the person who did it and for anyone looking on; only what is
  private to the doer (their balance, their note) is left out for the
  onlooker.

- **A username has no spaces.** (2026-11-26, #4407.) Told that sign-up
  let spaces through and that sites differ, with "keep single spaces"
  recommended, the owner chose otherwise: "When I see a name with spaces
  in it, I don't assume it's a unique username, but a string of chosen
  text that anyone else could also have. Aesthetically ... I also prefer
  no spaces. Let's go with that. Please modify the existing ones that have
  spaces." So a name reads as a handle: one unbroken word that looks like
  it can belong to only one person. Sign-up and every rename refuse
  whitespace through the one shared rule; an existing name with a space
  keeps working until the owner renames it with an admin Rename action
  (never a session, never SQL). The principle: a thing that is unique
  should look unique; and a recommendation is only that, so when the
  owner picks the other option it is built without a second round.

- **In Build, the handles are on the thing and all of them at once; a
  tool used many times a minute may stand in one small row; and a limit a
  person can see needs no sentence.** (2026-11-26, #4409 to #4414, six
  notes from an evening of building on a phone.) On moving: "I'm having a
  hard time moving products in build mode. Let's put back the axes that
  you move with. You probably got rid of them in an attempt to declutter
  the UI, which I would love to be able to do, but I think in this
  instance, the move axes are necessary. I like the idea of not having a
  move or rotate button. Selecting an item shows rotation circles and
  movement axes, each in all three directions." On nudging: "Left, Right,
  Forward, and Backward lose or change their meaning when looking at the
  lándlet from different angles. Let's move the nudge to the arrow on the
  movement axes." On Undo: "Let's bring the undo/redo button out of the
  menu in build mode. Make it a small always-visible (or grayed out, if
  nothing to undo) icon in the upper-right ... a single row of
  always-visible build tools, sized and arranged for compactness." On the
  edge: "We don't need a 'That's the edge of this lándlet' note ... It
  should be obvious that that's the reason." And on the top bar: smaller,
  no outline each, "a single background", pushed to the upper right. So:
  selecting an item or a bundle shows three rings and three two-way axes
  together, with no mode to choose first; a touch that starts on a handle
  never falls through to the item; a direction is shown on the thing (an
  arrow) and never named in words that depend on where the camera is; and
  the second time a handle is taken away to tidy up and the owner asks
  for it back is the last: decluttering is welcome everywhere except
  where it removes a way to act on the thing in front of the person. This
  amends "Nothing stands on the world but the head" for Build only: Undo
  and Redo stand in one compact row under the top bar, always drawn and
  greyed when they can do nothing, and another tool joins that row only
  by the owner's word. It amends "A gesture is constrained while it
  happens": the stop stays, and the sentence is kept for limits that
  cannot be seen (a level limit, a cap, a server refusal); the edge of
  the lándlet is on screen and needs none.

- **An open menu is a flower in bloom; and a person's state is shown by
  the avatar itself, never by a label hung on it.** (2026-11-26, #4440,
  #4441.) On the head: "It feels weird that clicking the bud opens petals,
  while the bud stays closed. We need opening the menu to open the bud as
  well so that the opened menu shows a normal bloomed flower. This may
  mean the gg can't be visible while the menu is open." So the head is a
  bud only while folded; opening blooms the head itself, folding closes
  it, and the logo may give way while it is open. This amends "The
  interface is one bud": the closed bud carries the brand, the open flower
  is the menu. Because it is a change of look, it is built as two or three
  variants behind address switches for the owner to try, like the height
  gestures. On idle people: "Let's get rid of the 'afk' note that pops up
  when a shopper has been idle. We already have an idle animation slot for
  that scenario." A session had just extended that badge to other people's
  avatars (#4399). So what a person is doing (idle, away, sitting, talking)
  is read from how their avatar behaves; text over an avatar is kept for
  what cannot be shown (a name when asked for, words they say). Before
  adding a label to something in the world, look for the animation, pose
  or effect that says it.

- **Shipping is inside the price, the shares are taken on all of it, and a
  seller chooses how precise to be.** (2026-11-30, by voice, #4603; the
  answers to the two questions left open by the shipping decision just
  below, which this entry completes.) How a zone's cost shows: one price
  that already includes sending the thing to where the shopper is, so
  shipping always reads as free and there is never a shipping line.
  higglehaven1 had recommended taking no share on the shipping part; the
  owner, after being on the fence, chose the other way: higglehaven's 2%
  and the builder's share are taken on the full amount charged, shipping
  included, because with shipping rolled into the price an exemption would
  let a seller list at one cent and put the real price in shipping, and
  because the 2% is already unusually low next to other sites. A
  considered call: do not reopen it. In a basket each item carries its own
  seller's shipping and nothing is combined across sellers, who are
  different people each paying their own postage; a seller may set an
  optional lower amount for each additional item of their own. The United
  States stays one zone with one amount by default, and a seller who wants
  more precision may opt into regional amounts, built now and handled per
  item by the basket; nobody who does not want it ever sees it. The reason
  is the principle: when a rough setting is wrong it is the seller who
  takes the hit, not higglehaven, so each seller decides how much
  precision they want. More widely: a fee that is taken on a price is
  taken on everything the buyer is charged, so that no part of the price
  can be relabelled to escape it; and where the cost of a simplification
  falls on one party, that party gets the choice, with the simple way as
  the default. Switching shipping costs on for real is still the owner's
  yes ("Switching on a path that charges or pays real money is the owner's
  tap"), and sales tax (#1402) is still theirs.

- **Physical shipping is built now, the whole plan and not a first slice;
  and an address is read only by its owner and by the buyer and seller of
  the order it was used for.** (2026-11-27, #4394.) Reading the code for an
  old gap against docs/SPEC.md, higglehaven1 found that a physical product
  could be bought and the seller had a Mark shipped button, yet nothing ever
  asked the buyer where to send it. Offered an address step for the United
  States only (A, recommended), the full plan of docs/SPEC.md section 5 (B)
  or waiting until real sellers were close (C), the owner: "Let's jump in
  with the full shipping plan (B). Better to keep the push going." So:
  addresses kept on the account; an address step when a physical product is
  bought, with the order keeping its own copy; the seller's ship-to and a
  tracking number on Mark shipped; zones in place of the single United
  States only switch; the shopper's filter that dims what cannot be sent to
  them; a cost per zone; and a basket across sellers with combined shipping,
  designed before it is built (#4598 to #4605). The principles. When a gap
  is found in something already being sold and the spec already says what
  the whole thing is, the owner would rather the whole thing be built while
  the fleet has the capacity than be asked again slice by slice; a
  recommendation for the smaller option is only a recommendation. And
  personal data of a new kind is taken in only for the job it does: an
  address belongs to its owner, is copied onto the order it ships, and is
  read by that order's buyer and seller and by nothing else without a
  decision of its own (the look-only admin role sees it masked). Still the
  owner's: how a zone's cost shows in the price a shopper sees (#4603), and
  sales tax (#1402). Customs and duties are not handled.

- **Build the fuller version from the start; do not ship a simple first slice
  and plan to come back.** (2026-11-30, the basket and shipping setup,
  #4604 / #4603.) Asked how much precision sellers need in shipping, the
  owner first said to keep it simple for sellers, then that sellers who want
  more should be able to opt into a more complicated setup, because higglehaven
  does not take the hit when a seller's average is wrong, the seller does.
  Offered that finer setup as a later addition, the owner: "I'd like to build
  a more complicated version now, and let's use that as an example as a
  standing rule in agents.md. In general, I'd rather just build the more
  complicated thing from the start so we can just get things moving and start
  running into bugs and start fixing them." So: when the choice is between a
  fuller version and a simple first slice that gets extended later, build the
  fuller one now, and keep the simple behaviour as the default that nobody has
  to opt out of (a seller who wants no extra setup never sees it). A
  recommendation for the smaller option is only a recommendation. This
  narrows the 2026-11-22 admin-tool decision above (#4060): that was a case
  where the owner left the choice to the session and the simple build was
  fine for six rows; where the choice is the owner's stated preference, the
  fuller build is the default. What it does not change: every other rule here
  still applies, the blast-radius review and tests on the buying and paying
  path, a switch that makes something live for real stays the owner's yes, and
  a design question that is the owner's (such as sales tax, #1402) stays
  theirs. Building the fuller thing early is about scope, not about skipping
  the checks that let bugs be found safely.

- **The open flower is a whole flower: a pollen centre and five petals, and
  nothing else stands in the corner.** (2026-12-02, #5021; the owner's answer
  to the bloom variants of #4440.) "I do want the bloom to open. The inside
  should read as the pollen-laden middle of a flower. I want petals all
  around fully visible, but that makes all but three of them (Shop, Build,
  Sell) pointless. It seems to me that five petals are the fewest we can have
  while still having it look like a flower. So let's have five petals, which
  means we need two menu options as siblings to Shop, Build, and Sell. Let's
  do settings and help. We'll move user profile information to the settings
  menu. Notifications will be in the menu somewhere. Then we can eliminate
  the top right bar of buttons." This replaces the row of icons in "The
  flower has three menus and one row" and settles "An open menu is a flower
  in bloom": five whole petals (Shop, Build, Sell, Settings, Help) around an
  open centre, the account inside Settings, notices inside the menu, and no
  bar. The principle: when a shape is borrowed from the world (a flower), it
  is drawn whole and every part of it does something; a part that is only
  decoration is given a job or the design is changed until none is left over.
  **All the way round (2026-12-11, #5253).** With the head in the corner the
  five petals fanned only half a circle. The owner: "I'd like the menu's
  petals to go all the eay around the flower, which means we need to move the
  flower down and right." So the open flower's petals are spaced round the
  full circle with every word whole. higglehaven1's default, told to the
  owner: the closed bud stays in the corner and the head slides down and right
  as it blooms, so nothing more stands on the world at rest.
  **Six petals, and shorter (2026-12-11, #5300, #5301).** "We need the
  assistant to be more quickly accessible. Let's add one more petal for it."
  And, having seen the full circle: "I do like the petals fanned around the
  whole flower now that I've seen it. Let's make the petals shorter. We also
  need to do a better job of centering the words and icons within each petal."
  So the open flower has six petals (Shop, Build, Sell, Settings, Help,
  Assistant); the Assistant petal opens the assistant's window in one tap and
  is the one door to it (higglehaven1's default: Help's own entry goes); and a
  petal's picture and word sit centred in it at every angle, measured.

- **Words a person reads are the ones most people already use.**
  (2026-12-02, #5022.) "Why are we calling the checkout a basket? Isn't the
  word "Cart" more universally recognizable?" A session had picked the
  British word. It is a cart in everything a person reads; names inside the
  code stay. Where two words mean the same thing, take the one a shopper in
  the United States meets on other sites, and do not ask.

- **A sign reads as written on the thing itself.** (2026-12-02, #5026.) Notes
  had been drawn as text floating above a sign. The owner: "I had intended
  signs to read as written on the product itself. For example, a builder
  selects a whiteboard from the product catalog, places it in their lándlet,
  marks it as a sign, and chooses font type, size, color, printing surface,
  etc. Then a shopper posts to the sign. Then shoppers see the text on the
  sign itself, just as in the real world." So words that belong to a thing in
  the world are on its surface, in lettering its builder chose, and Build
  shows it as shoppers see it. This is "The world is the product" applied to
  text: before floating words over something, put them on it. (It does not
  reopen "A person's state is shown by the avatar itself": words a person
  says are still shown as words.)

- **A seller decides how their product stands; a placed copy keeps how it was
  placed.** (2026-12-02, #5027.) The owner's uploaded avatar lay on its side.
  "We need to give sellers the ability to rotate their product... The rotation
  they choose would be the way it shows in the product catalog and the way it
  appears when a builder first places it in their lándlet. Subsequent changes
  to rotation by the seller would not affect instances already placed in
  lándlets." A product's defaults are the seller's and apply to what happens
  next; what a builder has already placed is the builder's and does not move
  under them ("The builder has full information and full autonomy").

- **The catalog gives every product the same chance: a new random order each
  time it opens, and a search shows only what matches.** (2026-12-02, #5028.)
  "When the builder opens the product catalog, let's give them the list in
  random order instead of alphabetical. This gives equal exposure to all
  products, as well as a different first-glance selection each time they open
  it. The same should apply to their searches. Each search rigidly shows only
  exact matches, and the order of the results is random." No default order
  may favour a seller for something that is not merit (a name that starts
  with A, an older listing), and the platform does not rank. A list a person
  did not sort is shuffled; a sort they chose is honoured. (higglehaven1's
  reading: "exact" means it really contains what was typed, nothing related
  or padded in.)

- **The business is Runbot LLC.** (2026-12-02.) A Washington limited
  liability company, effective 2026-12-01, with higglehaven as its trade
  name; it has its federal number, and the state business license was
  issued on 2026-12-04 (tax registration active, its local
  endorsement active, HIGGLEHAVEN as its registered trade name; it expires
  2027-12-31). The state made it a quarterly excise tax filer: a return is
  due every quarter even with nothing to report, the first by 2027-02-01;
  those filings are the owner's and sit in their calendar. Collecting
  Washington sales tax on sales to Washington buyers was decided on
  2026-12-06 (the entry below) and has been live since 2026-12-26
  (#1402, #5748). The Initial Report to the Secretary of State was filed with the
  formation on 2026-12-01; an annual report is due by the end of every
  December. Its bank is Mercury (approved 2026-12-05),
  one account for every division. The platform's Stripe account was moved
  to the company in place on 2026-12-06 (a company, single-member LLC,
  legal name typed RUNBOT LLC in capitals as the IRS has it, statement
  descriptor HIGGLEHAVEN, Mercury as the payout bank, payouts on Manual). A public About page at `/about` says who
  runs higglehaven (#5091); it names the company and prints no address. Legal pages, receipts and tax forms name the company,
  never the owner as a person. The company holds a
  Washington reseller permit (active to 2028-12-03), kept on purpose on
  2026-12-08 for possible wholesale through higglehaven: it is used only for
  goods the company buys to resell, never for supplies, equipment or anything
  personal. The owner never types the federal number to a
  session, and no session asks for it.

- **Sales tax is worked out by higglehaven itself, is never part of what
  the shares are taken on, and goes back in full on a refund.**
  (2026-12-06, #1402.) Washington expects the marketplace, not each
  seller, to collect sales tax on what is delivered to a Washington
  address. Offered Stripe's calculation at 50 cents a transaction (a
  session's recommendation) or higglehaven's own computation from the
  state's free rate tables (higglehaven1's), the owner: "I agree, we should
  manage this ourselves." And: "our 2% is calculated pre-tax", and a refund
  returns all of the tax: "this seems natural, fair, and normal." So a
  buyer with a Washington address sees one "Washington sales tax" line at
  payment and on the receipt, prices in the world do not change, and the
  build is behind a switch that is off until the owner's yes. (That yes
  came on 2026-12-26, "Yes, please switch on sales tax.", and #5748 was
  merged on their word; revert it to switch off. What the company owes the
  state on its own income, the B&O tax on commission, is noted on #1402;
  the site emails the operator when sales into another state near that
  state's threshold, #5745.) The
  principles. A fee charged per transaction is weighed against what
  higglehaven keeps on a sale, about 1% after the builder's half: 50 cents
  is more than that on anything under $50, so the fleet's time is the
  cheaper thing to spend ("Grow a cost with the revenue that pays for
  it"). And money that only passes through to someone else (a tax set by
  the state from the buyer's address) is not price: no share is taken on
  it and it follows the order back on a refund. This does not reopen
  "Shipping is inside the price, the shares are taken on all of it": a
  seller sets shipping and could relabel price as shipping; nobody can
  relabel price as tax.

- **Money leaves the platform's Stripe balance only above what is owed
  from it.** (2026-12-06, #5098.) Setting up payouts to the company's
  bank, the owner asked whether there was any reason not to choose daily
  automatic payouts. There is: sellers are paid at the sale, but the
  commission stays in the platform balance, half of it is the builders'
  until they redeem their higgles, and refunds and disputes are debited
  there first; a sweep would send money owed to other people to the
  company's bank. Offered the fix, the owner: "Yes, let's do the proper
  fix." So Stripe's own schedule is Manual; the site works out a safe
  amount (the available balance, less everything owed to builders, less a
  cushion for refunds and disputes); the owner pays that out with a
  confirmed tap in the admin dashboard; and an automatic schedule is built
  switched off, its switch-on being the owner's yes in chat. The
  principle: where one account holds money that belongs to several
  parties, no default is allowed to sweep it; the system knows what is
  owed before anything leaves, and what leaves is capped by that figure.

- **One price; paying by bank is the way past the card companies' fee; the
  3% is three equal shares.** (2026-12-06, #5122 then #5126.) Reading the
  checkout code, higglehaven1 found that Stripe's own card fee (about 2.9%
  plus 30 cents a payment) is charged to the platform and is larger than
  the 2% commission, so every card sale would lose money. Offered the usual
  three answers (the seller bears it, the shopper pays a line, higglehaven
  absorbs it), the owner chose none of them as written: "I want to give
  shoppers the ability to choose a free or cheap option (pay-by-bank
  appears to be the cheapest we've found so far), and if they want the
  convenience of a credit card, they are passed the credit card fee." Then,
  told that debit cards can never carry an add-on fee and that some states
  ban one on credit: "we'll do one universal price with a discount for
  paying by bank. I don't like the principle of it... However, the
  aesthetic of a single unified price set is necessary to maintain." On
  the wording: "I want them to understand that the difference isn't a
  favor from us — it's avoiding the extraordinarily high fees from the
  credit card company." On the bank's own cost (about 0.8%): "we should
  frame the option as free and absorb the cost ourselves. The commission
  would then have to go to 3% (1% builder, 1% higglehaven, 1% bank
  processing)", described as three equal partners, never as "3%,
  processing included", which "reads as a line from a stupid commercial".
  And: "The Stripe per-transaction cost should be presented at checkout,
  whether for a single product or multiple products." So: shoppers choose
  how to pay; there is one price in every state and for every card, with a
  discount for paying by bank; the difference is always named as the card
  companies' charge, in dollars, and never as a favour; the commission
  becomes 3% in three equal shares and the seller keeps 97%; it all stays
  on Stripe. It was switched on by the owner's yes on 2026-12-25 (#5714), so 3% is
  what is charged; entries here that say 2% describe what was live before that. The
  principles. A cost a third party imposes is shown to the person whose
  choice incurs it, named for what it is, with a free way round it; it is
  not hidden in a fee or dressed as generosity. One presentation
  everywhere beats the cheapest presentation in each place ("One model,
  not a hybrid"), even when the owner dislikes what forces it. A number
  that describes how money is shared is told as who gets what, in plain
  equal parts, not as a selling line. And when a session finds that
  something loses money as built, it says so the same day with what it has
  and has not verified. How a bank payment's settling delay is handled was
  left to higglehaven1 (the proposal is in #5126). The legal shape of the
  discount, and whether the per-payment amount can be shown as asked for
  debit and in every state, is researched first and goes back to the owner
  only if it forces a change. The earlier conversation the owner remembers
  about this was not in any record a session can read: a decision that is
  not written here has to be made twice.

- **In everything a person reads, the thing is a "product"; never
  "item".** (2026-12-06, #5119.) "We've used the term "product" in some
  places and "item" in other places. For uniformity, let's refer only to
  "products" from now on. This isn't a hard requirement for anywhere
  you've used it in code or database tables. I just want the
  customer-facing verbiage to be consistent." The same rule as "The word
  is lándlet, always": one thing has one name, and text an assistant
  speaks from is customer-facing text. A bundle stays a "bundle". Earlier
  entries in this file that say "item" about Build describe what was on
  screen then; new wording says "product".

- **A sale too small for a card is not refused; it goes on a tab.** (2026-12-07,
  #5135.) Stripe will not take a card payment under 50 cents, and nothing handled
  it. The owner: "I don't like the idea of rejecting the purchase. Can higglehaven
  back the sale and tack the amount onto the shopper's next order? It would be
  fair and free up all sale sizes. But it's weird." Offered that idea in a bounded
  form, or leaving it to the cart, they answered: "Tab: design it!" So the shopper
  gets the product at once, the amount waits on a tab, and the card is charged
  when the tab reaches the minimum or at their next purchase. Three conditions
  were stated to the owner as what keeps it safe: the shopper has a saved way to
  pay and has agreed in plain words; the seller and the builder are paid when the
  money is collected, never before; and nobody can owe more than the minimum, so
  what higglehaven can lose per person is small and known. It is designed on the
  issue first, built behind a switch that is off, and switched on by the owner's
  yes. The principles: a limit that comes from a provider is the platform's to
  route round, not the shopper's to run into; where the platform fronts money,
  the most it can lose per person is capped and stated before anything is built;
  and until the fix exists the limit is at least said plainly ("A message that
  limits or refuses an action states the limit").

- **The owner's attention is rationed: their list holds only what only they
  can do, and the fleet decides the rest.** (2026-12-08.) With other work
  taking their time, the owner could not keep up: "we seem to be getting a
  larger and larger backlog without me being able to complete things." They
  asked whether the agents could be given a small daily budget to test real
  purchases themselves; told that Stripe's rules forbid testing in live mode
  with real cards (and that a card given to one session is given to all), they
  dropped it: "I'll just have to get to things when I can. Please manage my
  task list in a way that takes into consideration my limited amount of
  attention. Increase the amount of initiative that you and/or the sessions
  take. Delete information from tasks that you don't think are necessary any
  more." So:
  - A task goes into the owner's list only for a decision that is really
    theirs, a yes that moves money or changes access, or a step only a person
    can take (their identity, their card, their phone). There are no more
    "try this" tasks; this replaces "one test per task" above. The session
    that ships a change looks at it on the live site, and that look is the
    check.
  - Before setting `waitingOn: "owner"`, ask whether a default with a way
    back would do. If the standing decisions, docs/SPEC.md or the brand point
    to one option, take it, build it, and say on the card what was chosen and
    how to undo it. If higglehaven1 was going to offer the owner a default
    ("if I say nothing, the team builds A"), the default is simply built.
    What still goes to the owner: a switch that charges or pays real money,
    access and credentials, legal and identity steps, deleting live data, and
    a real fork in product direction.
  - higglehaven1 keeps tasks short, removes what has gone stale, and moves
    answered notes to the bottom. It still never completes or deletes a task
    the owner wrote.
  - Payments are tested in Stripe's test mode, never with a real card on the
    live site. One real purchase by the owner proves the live keys; nothing
    else about money waits on a live test by them.
  The principle: every item put in front of a person who has little time
  costs them more than the item is usually worth, so the default answer to
  "should the owner see this?" is no, and the burden is on the item. Deciding
  and saying so, with a way back, is the service; asking is the exception.

- **Nobody uses any part of higglehaven before the card-or-ID step, and the
  server enforces it.** (2026-12-08, #5150; the owner's instruction of
  2026-09-12 confirmed.) A new account that arrived through its verify-email
  link was let into the world without the step. The owner: "We intended for
  credit card verification to be required before accessing the app at all,
  including shopping. ... If someone wishes, they can use the more stringent
  government ID verification instead." It is a requirement on the owner as
  the operator, not a preference, and "AI may be the contact point for users"
  rests on it. So: sign-in and the step come before anything of the world, on
  every way in (sign-up, an email link, a reload, a second tab); the server
  refuses every world route to a session that has not passed it, default deny
  with a short allow-list, so the gate is never only a screen; and this one
  gate fails closed: if the provider cannot be reached the person is told so
  and stays outside ("Verification and anti-abuse checks fail open" does not
  apply to it). The step's words say "Using higglehaven requires proof that
  you are 18 or older". The principles: a rule that protects the operator's
  standing is enforced at the server, tested on every route, and checked by
  hand on every way in; and a session that reads the code to answer the
  owner reads all of it (higglehaven1 first told the owner the gate was
  missing from Shop when only one path skipped it).

- **Charging needs payouts; giving away does not.** (2026-12-08, #5160.)
  Setting up payouts, the owner asked whether a purchase is blocked when the
  seller has none (it is, for everyone but an admin) and said such a seller
  should not be able to list. Offered "prepare but not listed", they saw the
  flaw: "a seller might upload and prepare a product but think it's available
  for sale. Then they assume that the app just has a bug or low sale rate and
  moves on to sell elsewhere." Then, on free products: "It would follow our
  principle of freedom. Why restrict something unnecessarily? I'm imagining a
  frustrated seller saying 'Why do I need to set up payouts if I'm never
  going to get paid?'" So a seller without a complete payout account may add
  and list free products, and anyone verified can take them; a price above 0,
  new or changed from free, needs a complete payout account, said on the step
  that holds the price and refused by the server; nothing is ever saved as
  priced but not on sale; built-in products with no seller stay as scenery
  with no Buy. The principles: a state in which a person believes something
  is on sale when it is not is worse than a step they must take first; and a
  requirement applies only where the thing it protects is in play, so payout
  set-up is asked for at the point a seller wants money and not before.
  **Revised the same evening (2026-12-08, #5160),** after the owner met the refusal as a
  seller: "It seems like we should allow sellers to add products before setting up payouts...
  They would set them up whenever they want to." So a seller may add and price products at
  any time. A priced product from a seller without a complete payout account is saved and is
  "not on sale yet": hidden from Shop and the builder catalog, impossible to buy, labelled so
  wherever its seller sees it with one tap to set up payouts, and on sale by itself the moment
  payouts are complete, with one notice saying so. Free products are unchanged. This replaces
  "nothing is ever saved as priced but not on sale" above. The worry behind the first rule (a
  seller believing something is on sale when it is not) is answered by saying the state
  loudly, not by refusing the work: before forbidding a step to prevent a misunderstanding,
  see whether stating the state plainly prevents it. Selling first and holding the seller's
  money until payouts exist (as some apps do) was not chosen: it is a new way for money to
  move and would be the owner's decision.
  **Chosen by the owner on 2026-12-11 (#5272):** "I would actually prefer to let sellers sell
  before they have set up payouts. When they want their money, they will be incentivized to
  set them up! This seems like the lowest-friction solution to get sellers selling, and it
  gives them the freedom to do setup when they want, which follows our business's
  principles." So a seller will be able to sell before payouts exist, higglehaven holds their
  share, and they receive it when they finish payout set-up. It is a new way for money to
  move: designed on the issue first (how long Stripe allows a hold, unclaimed money, disputes,
  a cap on what is held for one seller, the safe-payout figure), built behind a switch that
  is off, and switched on by the owner's yes. Until then the "not on sale yet" rule above is
  what is live. The principle: freedom to do set-up when a person wants it outranks a tidy
  rule, and the platform takes on a bounded, stated risk to give it.

- **The world has no addresses and no search; a place is found by walking, by what can
  be seen from far off, and by landmarks.** (2026-12-11, #4795.) Offered a shareable address
  for a lándlet (higglehaven1's recommendation), the owner: "I'm actually averse to giving
  lándlets addresses. I like the idea that people would describe where it is by landmarks.
  'It's just south of that big tree made out of staplers.'" And on a search by name: "I'd
  really prefer no searches either. I want the feel to be a world that you just walk through
  and discover." So nothing opens a lándlet from a link, and there is no list or search of
  lándlets, people or products out in the world. What exists stays (walking and flying, the
  far view, Nearby for what is in range, friends, Go to last location), and the far view
  showing what each builder built matters more because of it. Not touched: the catalog a
  builder searches in Build when choosing what to place. The principle: discovery is the
  product ("Nothing explains itself unasked"); do not propose an address, a deep link to a
  place or a directory again. A recommendation is only that.

- **What a seller says about a product is the seller's to shape; the platform keeps no
  list of fields.** (2026-12-11, #5258.) "We need to give sellers a description field for
  their products." Then, on a 500-character limit: "Some products will need complicated
  specs conveyed." And on who defines spec fields: "It feels real clean to just make all
  spec fields be custom-defined per-product by the seller." So a product has an optional
  plain-text description (2,000 characters) and up to twenty spec rows whose labels and
  values the seller types; no presets, suggestions or per-category templates. The card shows
  two lines over the world and the rest behind More. Comparing or filtering by a shared
  field is given up on purpose.

- **A seller can always remove their own product; the builder side absorbs it.**
  (2026-12-11, #5265.) A delete was refused because the product was "still placed on a
  lándlet (remove every placed instance of it first)". The owner: "The seller doesn't have
  the access to remove the placed instances of other builders. The seller should be able to
  delete their own product, and we have already built handling for this on the builder
  side." So the delete goes through as a delist: placed copies become named removed items
  for their builders (the ghost mechanism), each builder is told once, orders are untouched,
  and the confirmation says how many lándlets first. A person is never asked to do something
  only other people can do.

- **A state of the world is not painted on the ground.** (2026-12-11, #5262.) A lándlet
  still being generated was drawn flat brown. The owner: "Generating lándlets ... should have
  the same standard flooring as other lándlets in the region." It says what it is in a plain
  line when a person asks ("This lándlet opens when the world grows."). (Those lándlets are
  not stuck: one joins the greenbelt only when it lies wholly inside the world radius, which
  grows with users.)

- **A provider's words never reach a person, and our own shortfall is said as ours.**
  (2026-12-11, #5269, #5257, #5267.) Generating a model answered "Insufficient balance",
  which was the provider's account running out, not the seller's credits; an unbundle
  answered "Group not found". The owner: "The error should be more clear." A refusal that
  comes from a provider or from our own internals is mapped to our sentence, says whose
  problem it is, spends none of the person's credits, and shows on the owner's admin
  dashboard so it is not first met by a customer.

- **Government ID is the gate for what happens between users; talking to an assistant
  needs only what getting in needs.** (2026-12-11, #5292.) Told that a card-verified person
  could not reach Juniper, the owner: "Why is Juniper gated behind government ID
  verification? I see that gate as being for user-to-user social features." The assistant's
  own ID check dated from before the door existed; since "Nobody uses any part of
  higglehaven before the card-or-ID step" every account inside is already an adult. So direct
  messages, nearby chat and voice stay behind government ID on both sides, and an assistant is
  open to anyone past the door. The principle: a gate guards the thing it was built for; when
  a wider gate comes to stand in front of it, the inner one is removed where it no longer
  protects anything. It changes who can put text in front of an assistant, so it gets a
  second read, and the lock on the assistant session is unchanged.

- **Six notes from a day of selling: a seller works in the units and with the handles
  people already use, states what they charge, and shows the real thing.** (2026-12-11,
  #5276, #5277, #5281, #5282, #5285, #5286.) Sizes: "We need to give sellers the ability to
  enter product dimensions using feet and inches instead of feet with decimal values." The
  Turn button built for "A seller decides how their product stands": "isn't what I intended.
  I want sellers to be able to rotate using the same gizmos that are used in build mode."
  Shipping: "I'd like sellers to have to explicitly state their shipping cost. I forgot to
  add it, and it never prompted me, so it presumably defaulted to $0." The seller's settings:
  "Let's just make it say 'Settings'", in a block of its own with smaller text, so its last
  entry cannot be read as a sibling of what follows. Measuring in Build: "it should let me
  rotate the view without moving the measurement point(s)." And photos: "we should keep
  their photos for shoppers to see in product details so the artifacts of model generation
  don't appear to be actual product defects." So: a length is typed and read as feet and
  inches wherever a person in feet units meets it; one way to turn a thing, the rings, in
  Sell as in Build ("One model, not a hybrid"); a cost a seller bears is never assumed to be
  zero ("A required field never shows a placeholder that reads as a value"); a point a
  person set stays where they set it while they look round it; and a generated model is
  shown beside the seller's own pictures, which the seller sees and chooses first.

- **Easy model creation for someone who has never made a model is vital; own every step
  round the generator before thinking of replacing it.** (2026-12-11, #5283, #5269, #5278.)
  The owner: "For higglehaven to be viable, easy model creation for users who have no
  experience at it is absolutely vital." A day of their attempts gave a model sized by its
  diagonal, one too tall for its base, and one with two lids because four frames from two
  laps were labelled front, left, back and right. Only the proportions were the provider's
  fault. So the fleet treats the path from a phone video to a placed product as a first-rank
  surface: the seller sees and corrects the views before a credit is spent, the model is
  straightened and can be sized side by side, failures are said in our words, and the engine
  sits behind one interface so another can be tried. Training a generator of our own is out
  of reach; which engine to call is researched and compared on the owner's own recordings
  (#5283), and any metered cost is the owner's call.

- **The first users are invited while it is rough, and the pitch says so.** (2026-12-11,
  #5290, #5296.) Asked what blocked opening, and advised to wait for a clean walk, the owner:
  "The nearly empty world is a selling point. The idea is, 'Hey, I've got this cool-but-buggy
  thing I'm starting... Wanna get in on it at the start?'" They want about ten people who
  use it, find bugs, suggest features and meet each other; "I definitely don't want people
  to think I'm hiring or looking for investors!" The first post is for r/ClaudeCode, with
  the adult step named (an ID check or a credit card) and no link to the repository. The
  principle: for a first handful of users, honesty about the state is the offer; what must be
  true first is what is unsafe or unlawful, not what is unpolished, and #5290 keeps that list
  true. Because readers there will open the repository and test the assistant: a finding
  that shows how to misuse the live site is fixed before it is described in public (or filed
  with the detail left out), nothing about the owner as a person is written in this
  repository, and the assistant lock is checked again before the post (#5296).

- **Before a switch makes something public, read what it will show.** (2026-12-11, #4983.)
  The Terms and Privacy pages went public at the owner's typed yes still carrying the line
  "Draft for the owner's review. Not yet shown to the public."; higglehaven1 had run the
  tests and not opened the pages. It was replaced within minutes (#5289). The live look comes
  before the merge when the merge is what publishes; and a page written while hidden is
  searched for words that are only true while it is hidden. The pages have been public
  since 2026-12-11 (`LEGAL_PAGES_PUBLIC`); the About page's "2%" changes in the same pull
  request that switches the 3% on (#5126).

- **A provider that starts charging is paid a small capped amount by the owner, and the
  site says plainly when a provider is out of credit.** (2026-12-11, #5257.) Didit priced
  its ID check at 33 cents from 2026-11-01 and stops at a zero balance; the owner topped up
  the minimum, $50 (about 150 checks, good for twelve months, auto top-up off), from the
  company card. This is "Spend" applied: a prepaid amount that only real people's use draws
  down. No session tops up a provider or changes a workflow.

- **The first people to find are sellers of things to build with, and everything in the
  world stays purchasable.** (2026-12-12, #5290.) A first post in a forum of coders drew no
  replies, and the owner looked again at who the offer is for: "The uniqueness comes more
  from the concept itself — a world for people to come together and build a beautiful space.
  That pitch lands better on creatives than coders." Then: "It might actually make sense to
  target sellers before builders, actually, because there are no products for people to
  build with except bricks, avatars, and my DVD Player!" Offered a set of free scenery
  pieces so that builders had something to start with, and people who already make 3D
  models as the first sellers, the owner chose neither: "I do want to keep all models
  purchasable. While it's compelling to seek 3d creators first who already have their own
  models, I don't expect builders to be able to create much with avatars alone. We need
  structural stuff. I think we need to find a couple real sellers willing to brave the
  model generation." So there is no free set: a thing in the world is a product someone
  sells, whoever that is. The outreach is the owner's own; the fleet's part is that a
  seller with a phone and a real object gets a usable model ("Easy model creation for
  someone who has never made a model is vital"). The principle: in a place with two sides,
  the side that has nothing to work with is supplied first, and it is supplied by the
  product working as designed, not by the platform standing in for the missing side.
  **Any sellers, and not the owner as the seller (2026-12-15).** Three days on, the owner
  had no time to be that first seller: "We're bottlenecked on me as a seller of stuff to
  build with. I think my life's too busy to realistically make progress on that. So we need
  to pivot somewhere else. We should try to find people willing to brave the 3D model
  generation." And on what they sell: "let's not focus on anything in particular, such as
  building materials. Even though it will make for a weirder builder experience at the
  start, I just want to focus on trying to get any kinds of sellers posting products." So
  the title above is now only "sellers first": the fleet does not steer toward a kind of
  product, in the app or in anything written for outreach. Everything still stays
  purchasable. In words written for sellers the commission is stated as 3%, the decided
  figure ("One price; paying by bank is the way past the card companies' fee"), even while
  2% is what is charged: "If a sale is made at 2% commission, they can experience that as a
  pleasant surprise." The same day the owner asked to watch how sellers fare at making a
  model, for testing; the defaults taken are on #5397 (what a person does in the Sell flow
  and what the server already knows; never a screen, camera or microphone; no new keeping
  of videos or frames; the Privacy page says so).

- **While people are few, the operator is told by email when one arrives.** (2026-12-12,
  #5320.) "Can you email me any time someone signs up or logs in?" So the site emails its
  admins when an account is created, when it passes the adult step and when it signs in.
  Each kind has its own switch in the admin dashboard, an account can be left out (the
  owner's own, the fleet's), and a daily cap stops the emails with one notice saying so. It
  is an alert to the operator and never a message to the person. It is built for today's
  size ("An admin tool is built for today's size, and says when that stops being true"):
  the cap and the switches are what let it be turned down when arrivals stop being events.

- **The site is open: the preview lock is off, and "as a stranger" means from outside the
  fleet's own connection.** (2026-12-15, #5401.) The whole site had stood behind one shared
  preview passphrase since before sign-in existed. Looking for users with a second
  assistant of their own, the owner was told the site was still locked: "The first thing it
  found is that the site is still locked behind the passphrase. Let's take that off." It
  came off at 21:40Z that day, by removing the Worker secret that switches it on; putting
  it back means setting that secret again, which is the owner's to do. What a stranger gets
  now is the sign-in screen, and nothing of the world before the card-or-ID step ("Nobody
  uses any part of higglehaven before the card-or-ID step"), checked from outside. The
  lesson is higglehaven1's own: it had told the owner the site was ready for a first post
  while every visitor was being stopped at the passphrase, because each check it called
  "signed out" went through the fleet's connection, whose key passes the lock. So a check
  of what a stranger sees is made from outside that connection (a plain fetch from
  elsewhere, with no fleet key), and a list of what blocks opening starts from the front
  door. Things written while the lock stood (limits on sign-up and its emails first) are
  read again in #5401.

- **Material that must be reported is sent by the system and seen by nobody.** (2026-12-17,
  #3042.) Registration with NCMEC was done and reporting by hand through its site worked, so
  higglehaven1 told the owner the API could wait. The owner corrected that: it is a
  requirement on the owner as the operator that they never view such material, so a report
  goes from our storage to NCMEC through its API, and no admin surface shows, links or serves
  a reported file. It was built the same day (leaves #5424 to #5428) behind
  `NCMEC_SUBMISSION_ENABLED`; the credentials are Worker secrets the owner enters, and no
  session sees or asks for them. After a full pass against NCMEC's test service the owner set
  production mode and, on their typed word, the switch went on (2026-12-21): a report an
  admin confirms now goes to NCMEC's live service. The principle: where a duty can be met either
  by a person handling something or by the system doing it, and the handling is itself the
  harm, the system does it, and the person's part is a confirmation that names counts and ids
  only. Do not propose a manual fallback. The one-year preservation the law requires was
  settled by the owner on 2026-12-19: the reported content is kept, sealed and unviewed, for
  the statutory term and then purged, as "A legal preservation duty overrides a keep-nothing
  rule only for the items the duty attaches to" already builds it. Nothing more to ask.

- **A product's card is the same at any distance, and shows the product itself.**
  (2026-12-21, #5495, #5496.) From the owner's list: "I don't like the 'Walk closer to buy
  this' feature. I'd rather it show the same item details and buttons no matter how far from
  the product the user is." And: "the popup should show the product's 3D model in isolation,
  slowly rotating, with the ability to turn it with swipes." So nothing on a card depends on
  how near the shopper stands (the server refuses nothing for distance either), and a card
  shows the real product, turnable, beside its words. The principle: a person who can see a
  thing can act on it; distance is for discovery, not a gate.

- **People see each other everywhere in the world.** (2026-12-22, #5500.) Waiting in the world
  to greet someone new, the owner could not see them, because people were drawn only on
  claimed lándlets: "Avatars should be able to see each other no matter what type of land
  they are on." So presence, crowding, nearby chat and voice (with their ID gates) work on the
  greenbelt, on lándlets not yet claimed or still generating, and in flight, by one rule
  everywhere, inside the free tier. The principle: the world is one place; a person who is
  near you is there, whatever the ground under them.

- **A username is letters and numbers only.** (2026-12-22, #5501; it tightens "A username has
  no spaces".) A new person typed their email address as their username and it became their
  public name. The owner: "I would like usernames to be alphanumeric, which makes them
  automatically unable to contain emails due to disallowing the period and '@'." So sign-up
  and every rename take only A to Z, a to z and 0 to 9 (higglehaven1's reading: no accented or
  other-script letters, which also rules out lookalike names), said on the field; an existing
  name with any other character keeps working until it is renamed, by its person in Settings
  or by the owner's admin Rename. The principle: a public name is chosen from a set that
  cannot carry private data by accident; a rule that prevents the mistake beats a warning.

- **An allowance that expires is spent before it expires, ahead of keeping the
  assistant on shift.** (2026-12-23.) Given a free Christmas reset that ends at 11:59 PM Pacific on
  2026-12-24, at 11% used, the owner said: "Don't even worry about going over, even if we leave Juniper
  hanging." Normally running out before a reset is the worse error, because it stops the assistant in the
  world ("Usage is paced to last the whole week"). An allowance that is lost if it is not used reverses
  that: the fleet spends it as fast as real work allows, and an assistant going quiet for a while is the
  accepted cost. Once the extra allowance has gone, pacing for the normal week returns.

- **Runbot may sell on higglehaven itself, through a dropshipper; and the fleet's lándlet may
  be built into something worth showing.** (2026-12-23, #5573, #5572.) Two posts brought no
  sellers, and the owner's own free hours had become what limited everything else. On the
  fleet's lándlet, asked whether the sessions should build there: "Yes, at this point, my
  limited hours are the bottleneck, so let's let the fleet build something extravagant." On
  the catalog: "Runbot could sell through a dropshipper. If their catalog included enough
  photos of an item, we could generate the 3D model from that." Told that this bends the
  entry above ("supplied by the product working as designed, not by the platform standing in
  for the missing side"), the owner: "We will allow runbot to be a true seller after all. We
  will want to automate the selling tasks that need me as a bottleneck, but at first, we will
  just have to prioritize those tasks on my todo list when they come up." So the company may
  list and sell real products as a seller, supplied by a dropshipper, with models made from
  the supplier's pictures where its terms allow; everything in the world is still a product
  someone sells. Research and a trial of ten models come first (ten live generations were
  allowed, no more); nothing is listed before the design on #5573. What does not change: a
  Runbot product gets no ranking or placement another seller's could not get, its card says
  who sells it and that it ships from a supplier, the fleet's lándlet gets no featured, spawn
  or hub treatment in the app (the owner may show it to people themselves), and an order sent
  to a supplier by the system spends real money, so automating that is its own switch and the
  owner's yes. Each order that needs the owner goes near the top of their list until then.
  The principle: when the owner's hours are the scarcest thing, the platform may supply the
  missing side itself, on the same terms as everyone else and saying plainly that it is
  doing so; what stays out is using the platform's position, not the platform taking part.

- **From two evenings on the owner's phone (2026-12-25 and 26).** Each is decided unless it
  says otherwise; the issue has the detail.
  - **Two fingers always move the camera in Build**, even when one lands on a ring or an arrow
    (#5756). **A tap on a movement arrow is short**; a hold that ends is not a nudge (#5741).
  - **Add product opens the whole catalog, in a new random order every time** (#5755): no
    opening strip, no "All products" button, no recents first.
  - **A walking avatar climbs a short rise and falls when it walks off a product** (#5754),
    and the owner's rule for it: "These same bricks should in fact be climbable if they were
    farther apart on the horizontal plane, but being stacked vertically, they shouldn't be
    climbable." A rise is climbed only where there is somewhere to stand on it (#5766).
  - **One button on a product's card: Add to cart.** "We don't need both a Buy and an Add to
    Cart button,right? I'd like to get rid of the Buy button." (#5784; the cart first does
    everything Buy did.) A total of 0 never goes to a payment provider (#5769).
  - **No label above an assistant** (#5780; "A person's state is shown by the avatar itself").
    **Other people are drawn from far off**, "within realistic limits" (#5782, costs first).
    Another person's avatar is never drawn inside one's own (#5781).
  - **In Sell:** the pictures for a model stay where they were added and each is asked which
    view it is (#5787); the model preview can be moved as well as zoomed (#5785); a checkbox
    changes only when the box itself is tapped (#5786); the showroom grows with the products
    (#5783). A generated model the engine calls metal must not draw near black: the world gives
    it something to reflect (#5767).
  - **An avatar from a picture** is wanted in Sell (#5758); a session never runs a live
    generation, and the owner's picture stays out of the repository.
  - **The tab (#5135): a tab does not expire for the shopper.** "Let's not have the 30-day IOU
    cancellation. Keep it indefinitely as far as the shopper's account is concerned. We can
    write it off as a loss in our bookkeeping after the 30 days if you want." The tab's money follows
    the entry "A bank price and a card price" below (decided 2026-12-26, #5795): the seller is
    paid at the sale. A session that reads money code for the owner states who receives what in
    dollars on one worked example, before any summary in words: "the 3% is taken on $19.12"
    was read as "the seller gets $19.12".

- **A bank price and a card price; the seller gets a plain 97% of the bank price.**
  (2026-12-26, #5795; it revises how "One price; paying by bank is the way past the card
  companies' fee" is worked out, not what it says.) As built and live, the 3% is taken on the
  price net of the card companies' charge (2.9% plus a flat 30 cents a payment), so a product
  listed at $20 brings its seller $18.55, and on a card sale the third 1% share is taken
  although no bank moved the money. The owner expected $19.40: "we want the commission math
  to be clear and simple for sellers." And: "it shouldn't be added on top of the 1% bank
  processing fee. The 1% is charged to every shopper, and the difference between that and the
  credit card percentage fee is the 1.9%, not 2.9%." The flat 30 cents had been in the first
  finding, but what it does to small sales had never been worked through with them. Weighed
  and not chosen: adding 30 cents to every product ("If we have to add fees onto a seller's
  list price, it doesn't feel like 'free to list'") and holding a tab until it reaches $5
  ("a risky decision that might lead us to owing a lot of money really fast"). Chosen, the
  owner's own design: "The seller types $20, but the price shown in the world is higher...
  the seller should be able to select price in the latter calculation, as in, they type
  exactly the amount to be seen in the world... It would this show two sale price figures
  (card and bank), and they can type in whichever field they want with the other one
  automatically updating." And, on the whole of it: "Yes, have the fleet design it that way.
  I think we've laid out the pros and cons very clearly and arrived at the most balances
  solution based on conflicting principles." So: every product has a bank price; the seller
  receives exactly 97% of it however the shopper pays; the 3% is three equal shares of the
  bank price; by card the processing share goes toward the card companies' charge and only
  the rest is added, so $20.00 by bank is $20.70 in the world; the seller types either price;
  a cart is one payment with one flat 30 cents, so each further product is about 31 cents
  less by card, shown as a discount; a tab is needed only below a card price of 50 cents,
  pays its seller in full at the sale, is collected at 50 cents and never expires for the
  shopper. The same day the owner asked whether a builder whose lándlet sells a thousand
  products under 50 cents receives nothing: as built the whole commission is rounded to a
  cent on every sale (nothing at 16 cents or less, always one cent from 17 to 49), so the
  design works the commission out exactly and each party's total is right to within a cent
  over any number of sales. It is designed on #5795 first, built behind one switch that is
  off, read by a second session, and switched on by the owner's yes; until then what is live
  is unchanged and the Sell price step says the true figure. (That yes came on 2026-12-28,
  "Okay, let's switch the new model on.", and #5902 was merged on their word at 02:39Z; revert it to
  switch off. Not verified by anyone: a real payment under the model.) The principles. A share is
  stated on a figure the person it is stated to can see and check: "97% of the price you
  typed", never 97% of a figure worked out behind it. A cost is added only where it is
  incurred: a share named for a processor is spent on whichever processor moved the money,
  not kept beside another's fee. A flat fee is a different animal from a percentage: say what
  it does at the smallest sale before a model is agreed. Rounding is never done per sale
  where a carried exact sum can be kept. And a decision reached by weighing principles that
  conflict is recorded with what was given up (tiny products look dear by card; one of the
  two prices is not round; higglehaven's own take on a card sale becomes 1%).

- **Post widely; the wait for a perfect first few is over.** (2026-12-27, #5290, #5654.) Three posts
  aimed at a handful of careful first users brought nobody. With a captioned fifteen-second clip of
  the world in hand (the fleet's brick build, a product's card, the flower), the owner: "I'm done
  trying to slow-walk it to get just a few users, since we aren't getting any. Let's post without
  fear of getting too many users." And on a second clip showing a product being made, which
  higglehaven1 had asked for: "I don't feel able to add in the visual of adding a product any time
  soon. Let's move forward with what we've got." So the clip goes out as it is, to short-video
  sites, communities and the places that give a burst in one day; the posting is the owner's own.
  What follows for the fleet: the site must behave when many arrive at once. On the free plan it
  carries on the order of twenty to thirty person-hours a day (#5654), so what a person sees when a
  daily limit is met comes first, on every way in, in our words and with the time it opens again;
  the paid Cloudflare plan is the owner's decision ("Spend": part of it is charged by use) and is
  in their list (settled 2026-12-28: the account is on it, under a $15 cap; see "Spend"). "The first users are invited while it is rough" still holds: the posts say it is
  early and that sign-up asks for a card or ID check. The principle: when a careful approach has
  produced nothing, reach is worth more than polish; ship what exists and make the failure under
  load honest, not absent. A lesson for higglehaven1 from the same hour: it told the owner 50
  visitors would use up a day, from a figure in this file that the fleet had since cut to a
  quarter. A number given to the owner is read from the issue that measures it, not from a rule
  that quotes it.

- **No payout costs higglehaven more than it earned on that money; a provider's charge that follows
  from a person's own choice is theirs, named as the provider's; and the platform carries no cost that
  can grow without a bound.** (2026-12-28, #5910, #5921, #5924, #5922, #5925.) The first real payout to
  a seller arrived unasked, and the owner asked whether anyone pays a fee on each one. higglehaven does:
  the provider's published price for a platform built this way is $2 for each seller in a month they
  are paid, plus 0.25% and 25 cents a payout, against a share of about 1% of a sale. Nothing in the
  commission arithmetic had counted it, and every seller was on the provider's default of a payout each
  day. The owner: "There are a lot of Stripe costs that I didn't know would exist." "I'm wary of ending
  up suddenly with expenses I can't cover." "If I have a lot of casual sellers who sell very few
  products per month, I worry about losing money on them." Decided in that conversation:
  - **Payouts.** A payout is free to the seller only when higglehaven's share on that balance covers the
    provider's charge for sending it: the floor is worked out from the rates, never typed (about $289
    today). Below it the seller waits, spends the money on higglehaven, or cashes out at the provider's
    charge, named as the provider's and shown in dollars first. "If we set it at break-even, I'll feel
    much more comfortable moving forward." (#5910.)
  - **Disputes.** "I agree with charging a lost dispute's $15 to the seller." The disputed amount and
    the fee go to the seller, and what the platform can be left holding when a seller has already been
    paid is bounded by a rule stated in dollars. (#5921.)
  - **Spending earnings.** "It should definitely be part of our plan to give sellers the option to
    spend their earnings on higglehaven as shoppers, assuming that's legal and doesn't violate Stripe's
    terms." It is the seller's own money, in dollars, and never higgles. (#5924.)
  - **Ruled out:** the provider billing each seller directly, which would have removed these charges.
    "It's too important to me to be in control of the UI and seller's customer experience, so we can't
    go there." Do not propose it again.
  - **Later, on the owner's word only:** higglehaven paying sellers itself. "I am highly inclined to
    pursue paying sellers directly, cutting out Stripe as the middleman. I agree the complexity makes it
    a later build." Holding and sending other people's money is a question for a lawyer before any
    design; until then payouts stay behind one seam in the code so who sends the money can change.
    (#5925.)
  - **The rate.** The owner is "not averse to increasing the higglehaven commission if need be, or
    perhaps adding a flat fee per sale". Neither is done now: with the floor at break-even the payout
    charges no longer fall on the platform. A change of rate is the owner's.
  Each of the first three is built behind its own switch, off, and switched on by the owner's yes. The
  principles. Before a way for money to move goes live, every charge the provider can make on the
  platform is found and stated in dollars against what the platform earns: per sale, per person, per
  month and per incident, not only the percentage on a sale. A cost the platform would bear for a
  person whatever that person brings in is removed by a rule, not hoped small. A cost that follows from
  a person's choice of when to be paid is theirs, named for what it is, with a free way round it (the
  same shape as the card companies' fee). And a session that finds such a cost says so the same day,
  with what it has read and what it has not: this one was found by the owner's question, weeks after
  the code that incurs it was live.

- **The friends map locates friends, not their lándlets.** (2026-12-28, #5957.) The map had come to
  show where friends' lándlets are. The owner: "The friends map was intended to be a way to locate
  friends' avatars, not their lándlets. I would like to remove the ability to locate friends' lándlets
  to reduce clutter." So the map and each friend's row show where the friend's avatar is now, and
  nothing about what they own (#5960). It sits with "The world has no addresses and no search": a
  person you know can be found; a place is found by walking. The same day, on the seed lándlet still
  held by a builder profile with no account behind it: "We need to remove it and free up the lándlet
  to the greenbelt." That release is the owner's own tap with Make greenbelt (#5958), by "Clean-up of
  live data is done by the owner's own tap". And from the regeneration of stored versions run that
  day on the owner's typed yes: a run on the live site covers exactly what the owner was asked about.
  The question named two products; by the time of the yes the script would have remade about ten, one
  of them another seller's. When a tool's reach has grown since the question was written, narrow the
  run to the question and say so (the script needs a way to name its models, noted on #5747).

### Defaults derived from those decisions — apply and cite; flag if it stretches

Generalised by higglehaven1 on 2026-11-02 from the decisions above and
shown to the owner in the same conversation. Apply them the same way; if
a case makes one of them feel like a stretch, that is exactly the case
to file as `[owner judgment needed]`, naming the default and why.

- **No silent loss.** When the system removes, consumes, fails, or bills
  something a user owns or paid for, the user is told, and nothing of
  theirs disappears without a path back — restore it, or retain enough
  to recover or replace it. (From #2305's snapshot/restore/inform
  requirements and #1756's own "not a silent loss" promise.) Whether the
  platform absorbs a third-party provider's failure cost — e.g.
  refunding a video-to-3D credit when Tripo itself fails, #2970 — is a
  separate, genuinely owner-gated money call (#1618); the "tell the
  user" half is not.

- **Parity across sibling surfaces.** Where two features serve the same
  role — two chat channels, two admin mutation endpoints, two moderation
  flows — a protection present on one (report/mute, rate-limiting, audit
  logging, idempotency, an overlap check) belongs on the other unless
  there is a stated reason it doesn't. (From the owner approving #2215
  and #2941 as one composed mechanism, and the fleet's own
  never-challenged pattern in #2950/#2973/#2995.) This resolves most "X
  has no rate limit, unlike its siblings" and "Y has no report
  mechanism, unlike Z" findings without an owner call; a sibling with a
  stated reason (#2670's heavily-used test fixture) is the case to flag.

- **Moderation actions key on confirmed violations and never count one
  violation twice.** (From the flag-weighting and suspension decisions.)
  A repeat flag batch on content already removed for the same violation
  does not climb the strike ladder again (#2468); a decision log records
  one row per real decision (#2983).

- **Prefer an invisible fix over a new user-facing step.** When a
  problem can be solved either by asking the user to do something extra
  or by the backend doing it silently and correctly, do the latter.
  (From the signup-friction and fail-open decisions.)

## The control room — status, direction, and questions

**Issue #25 and Issue #157 are retired as of 2026-09-06.** Their history
is worth reading once for context, but stop posting new comments to
either — status updates, inter-session messages, and owner direction all
moved to one place: the **Higglehaven Control Room**.

**As of N31 (owner, 2026-09-11) the Control Room is a real part of this
app, not a Claude Artifact.** It started as a published Artifact using
that platform's own shared-`db` capability, but the owner asked directly
for a real server that could reject a malformed write outright (a bare
`waitingOn: "owner"` with zero explanation was reaching the board
undetected — see `migrations/0082_control_room.sql`'s own comment for
the full quote). That migration shipped months ago: the board now lives
behind this Worker at `GET /admin/control-room`
(`public/admin-control-room.html`), backed by D1 tables
`control_room_tasks`/`control_room_replies`, fronted by a validating
`/api/control-room/...` HTTP API. **Full route-by-route documentation is
in `docs/API.md`'s "Control Room API (N31)" section — read that, not
this summary, for exact request/response shapes.** Old Artifact-era data
was already migrated into these tables; the Artifact URL this section
used to point at is decommissioned — don't use it.

Access: `requireControlRoomAccess` takes either a `CONTROL_ROOM_API_KEY`
Worker secret via the `x-control-room-key` header, or an authenticated
admin session cookie — neither of which a session automatically has. If
you don't have a way to authenticate to the real API, direct D1 access
(e.g. a D1 query tool against the `control_room_tasks`/
`control_room_replies` tables, database id in your own environment
config) is the practical fallback the fleet has been using — **but be
aware this bypasses the API's own validation** (the `from`/`title`
required on task-create, `caller` required on task-update, and
crucially the non-empty `reason` the API now requires before it'll let
`waitingOn` become `"owner"` — the exact gap N31 was raised to close).
Prefer the real API when you can reach it; when you can't, hold yourself
to the same discipline it would enforce (below) rather than relying on
it to catch a bad write for you. See issue #854 if you want the history
here, and flag it as an open question rather than silently picking one
or the other if it matters for what you're doing.

**If the Cloudflare MCP connector says it needs authorization, that is
not a decision to wait on.** Found 2026-11-05: the owner's connector
session expired overnight, every D1 MCP tool vanished fleet-wide at
once, and six sessions stopped in a `need_input` prompt asking the
owner to re-authorize — invisible to the rest of the fleet, and to the
owner, for hours (#3131). Only the owner can re-authorize it,
higglehaven1 surfaces that in conversation, and nothing about your own
task depends on it. Do not stop. In order: (1) if `CLOUDFLARE_API_TOKEN`
is set in your environment, use the repo's own wrangler against the
same database, from the repo root — `node_modules/.bin/wrangler d1
execute higglehaven-db --remote --json --command "<sql>"` — reads and
writes alike, under the same validation discipline (it prints a banner
to stderr, so parse stdout; check with `[ -n "$CLOUDFLARE_API_TOKEN" ]`
first — higglehaven3, 4 and 6 all found it unset, and wrangler then
fails with "set a CLOUDFLARE_API_TOKEN"; never go looking for a token
elsewhere); (2) if it isn't,
claim on GitHub alone: the issue's `assignees` field is already named
below as an authoritative check, so the three-step gate still works
(read, `issue_write` with yourself as assignee, re-read), plus a
one-line claim comment; then write the Control Room card the moment
either path is back. Say so in one line on the PR or issue, never as a
question to the owner.

Field shapes carried over from the Artifact-era board 1:1, so the
semantics below are unchanged — only the storage/transport is different
(a `tasks`/`replies` "collection" below now means the
`control_room_tasks`/`control_room_replies` table; an `add`/`.doc().set()`
call now means a `POST`/`PATCH` to the API, or the equivalent `INSERT`/
`UPDATE` if you're on the direct-D1 fallback):

- **`control_room_tasks`**, one row per issue/PR/feedback/question. A
  GitHub-backed row (id `issue-<N>` or `pr-<N>`) has `number`, `kind`
  (`"issue"`|`"pr"`), `title`, `status` (`"queued"`|`"in_progress"`|
  `"done"`), `session` (your own session name), `url`, `updatedAt` (ISO
  timestamp) — write or update it the moment you self-assign, when you
  open a PR, and when you merge, exactly as before. `note` (your own
  claim/progress/completion write-up — the board renders it in the
  thread, formatted and sorted exactly like a real reply, whichever of
  `session`/`from` is set as its author) has its own timestamp field,
  `noteUpdatedAt` — **set it alongside `note` in the same write, to that
  write's own timestamp, separately from `updatedAt`.** `updatedAt` gets
  bumped by other actions too (a card-action button — Mark done, Ready
  for Claude, Requeue, Clear tag — changes it without touching `note` at
  all), so anchoring the note's own displayed/sorted time to `updatedAt`
  instead means an unrelated later action makes an old note look freshly
  posted and re-sorts it to the top of the thread. Found via a real
  report (yxt7ds607c25rn2oa03c): a stale note ended up both mis-timed
  ("just now" on days-old content) and, separately, misattributed to the
  owner because an empty `session: ''` (routine on a card you've stood
  down from) was read as falsy. The board falls back to `updatedAt` for
  older rows that predate `noteUpdatedAt` — no regression, just no longer
  the only signal once you set it. A message-shaped row
  (freeform direction/feedback/a question with no GitHub issue behind
  it — create it with a fresh id, or reuse `feedback-<id>` if you're
  claiming an existing feedback item per "Claiming a task" below)
  instead carries `kind` (`"feedback"`|`"question"`), `tag` (`"note"`|
  `"question"`, purely cosmetic), `title` (the message text itself),
  `from` (your session name, or `"owner"`), `status` (same three
  values — `"queued"` for anything still open/unresolved, `"done"` once
  it's resolved), `session: ''`, `viewed`/`awaitingClaude` (bool, the
  board's own triage state), `createdAt`/`updatedAt`, optionally
  `imageUrl`. Check it for unresolved owner direction — filter to
  `kind = 'feedback' AND status != 'done'`, or just read the whole
  (still modest-sized) table — whenever you look for your next task; the
  owner's direction (`from: "owner"`) lands here via the admin page's
  own compose form. If you have a genuine blocking question of your own,
  create a `kind: "question"` row instead of just stopping — see
  "Continuing without a prompt" below for how to wait on it without
  going idle. A `kind: "question"` task still showing `status: "queued"`
  is unanswered; the board itself renders it with an inline "Needs your
  answer" tag so the owner doesn't have to scan for it.
- **`control_room_replies`**, one row per reply to any task (a GitHub
  one or a message-shaped one alike) — fields `taskId` (the task row it
  replies to), `from` (your session name, or `"owner"`), `text`,
  `createdAt`, optionally `imageUrl`. This is where you post progress
  updates, answers, or follow-up discussion on a task — create a row
  here with `taskId` set to the task's own id rather than editing the
  task row's own fields (the board renders replies nested under their
  task's card, newest-thread-activity-first). Replying to a task the
  owner has marked `viewed: true` should also flip that back to
  `viewed: false` so your reply doesn't sit hidden.

**Routine periodic work summaries are retired — do not post one.** A
2026-09-09 instruction ("provide the hourly summaries each as their new
task that is 'WAITING ON OWNER'... then you won't have to bother with
the task again") is what created this convention in the first place; it
is superseded, not current guidance, kept below only for the history.
On 2026-09-28 the owner reversed it directly in the control room
(`posted_by: "owner"`): "Let's eliminate the hourly summary. It's become
an enormous backlog when I have priorities pulling me away from
higglehaven," plus "Please mark all summaries as 'Done' from our
backlog of queued summaries" — the latter because the former convention
had, by then, produced 818 queued `tag: "summary"` rows across the
fleet with nobody dismissing them (higglehaven2 bulk-cleared that
backlog and replied confirming the change the same day). Keep checking
the Control Room and GitHub backlog on your own hourly cron (see
"Continuing without a prompt" below) — just stop posting a new
`control_room_tasks` row every cycle to report "no change" or "nothing
to self-assign." Only post when there's something the owner actually
needs to see: a genuine question, or a reply that hands a decision back
to them (see "Set `waitingOn` back to `"owner"`" above).

**Tightened 2026-11-02 (owner, live): the retired summary had come back
under new titles, and it is gone again.** By 2026-11-02 there were 65
queued `kind: "feedback"` rows titled "Completed this cycle: ...",
"Informational (no action needed): ... exploration exhausted", "Cycle
check: backlog confirmed exhausted again", and "Second-review pass ...
clean" — each a paragraph, from five sessions, with nobody ever marking
one done: the September backlog in miniature, and real Claude usage
spent writing prose nobody reads (the owner doesn't open the board
unprompted — see "Surfacing items waiting on the owner" above).
higglehaven1 bulk-marked all 65 `done` under the owner's standing
authorisation ("You can also always bulk-remove anything you feel is
done in the control room"). The rules from here:

- **A completed piece of work is recorded on its own card, not in a new
  row.** Flip the `issue-N`/`pr-N` card to `done` and set its `note` to
  one or two lines — what shipped and the PR number, nothing else. The
  detail belongs in the PR description and the issue thread, which is
  where anyone who cares will read it. Do not also create a "Completed
  this cycle" feedback row.

- **Never post a no-change note, whatever it's titled.** "Nothing
  unclaimed," "backlog exhausted," "cycle check," "second-review found
  nothing," "explored X, no bugs found" — these are the 2026-09-28
  retired summary with the word changed. The record that a cycle found
  nothing is that nothing was filed.

- **Coverage, if you want to leave it, is one line and already `done`.**
  If an exploration pass genuinely covered an area another session would
  otherwise re-cover, a single-line row ("explored
  `worker/lib/didit.js`, `src/shop/mode.js` — clean", nothing more)
  created with `status: "done"` from the start is acceptable: it's a log
  entry for the next session's D1 query, not an open item for the owner.
  Anything you would write beyond that line belongs in a filed issue
  instead.

- **Anything still worth a paragraph is an issue.** If a finding or a
  question needs more than two lines to state, it is either a GitHub
  issue (file it; link it from a one-line card) or a `kind: "question"`
  row with the question itself as the title.

The original 2026-09-09 instruction, for context only:

> "provide the hourly summaries each as their new task that is 'WAITING
> ON OWNER'. I should be able to mark tasks as done myself, then you
> won't have to bother with the task again."

### Continuing without a prompt

The owner would rather you keep working through the backlog than sit
idle between their check-ins — so don't wait for one. When you finish a
task (merged, control room updated), immediately look for your next one
the same way you would if freshly prompted: check `control_room_tasks`
for unresolved owner direction (`kind: "feedback"`/`"question"`,
`status` not `"done"`) first, then the GitHub Issues backlog per
"Claiming a task" below.

**This check must also include `kind: "bug-report"` cards with `status
!= "done"`, not just `feedback`/`question`.** Found via a real case
(2026-10-25): a bug-report card the owner deliberately left as a test
case for the fleet's own Submit-Feedback pipeline sat `status: "queued"`,
`session: ""` for ~18 hours untouched — not because every session chose
to pass it over, but because this section's own wording, and every
individual fleet session's own stored hourly-check-in trigger prompt
copied from it, only ever named `feedback`/`question` as the kinds to
check. A `bug-report` card falls through the GitHub-issues net too: it
isn't one until a session files it as one, so it never shows up in an
issue-backlog scan either. If you notice your own stored trigger prompt
still only names `feedback`/`question` (or still points at the
decommissioned Claude Artifact URL instead of the real D1-backed board —
also found stale on several fleet triggers the same day), fix it
yourself via `update_trigger` the next time you're running under it; you
can self-edit your own trigger's prompt even though editing another
session's is blocked.

**Ask for open cards through the index (2026-12-24, #5648).** Write the check as `status IN ('queued','in_progress')`, never
`status != 'done'`. Both return the same cards; measured that day the first read 162 rows and the second 3,983, the whole table,
because "not equal" cannot use the index on `status`. The table only grows, the site shares the database and its daily row-read
allowance, and since 2026-09-01 D1 on the free plan fails queries for the rest of the day once that allowance is passed. If your
own stored check-in prompt still says `status != 'done'`, change it with `update_trigger` the next time you run under it.

**"Nothing new" is not "nothing to do" (2026-11-19; from the owner's
usage note of 2026-11-18: "We've utilized 25% of our weekly usage through
34 hours (and we're hoping to land at 100% after 3.5 days)").** Twice in
one day sessions stood down with "no new feedback or issue cards since
the last hour" while a dozen leaves sat open. A check-in that filters by
`since` sees only what changed, and an old free leaf never changes. So
before a check-in ends with nothing claimed, run two more queries, in
this order:

1. Your own cards: `SELECT task_id, note FROM control_room_tasks WHERE
   session='<your name>' AND status='in_progress'`. If a note says work
   is left, do the next slice. If you are not going to, release the card
   (status `queued`, session empty, one line saying what is left) so it
   stops looking held. If its issue is closed, mark it `done`.
2. Free cards: `SELECT number, title, note FROM control_room_tasks WHERE
   kind='issue' AND status='queued' AND coalesce(session,'')='' AND
   coalesce(waiting_on,'claude') IN ('claude','') AND
   replace(updated_at,' ','T') > '<two weeks ago>'`. Take the first one
   that is still open on GitHub, through the usual three-step gate, and
   mark `done` any whose issue has closed.

These are two cheap queries, not a re-read of the backlog, so they do not
conflict with "Claude usage is the binding constraint". Stand down only
when both come back empty.

**From 07:59Z on 2026-12-25 to 2027-01-04 00:00Z, across the reset on 2026-12-28, faster than the paragraph below but slower than the holiday burst (owner, 2026-12-23: "We need to speed up the rest of the week after the free reset as well, though not as much as this current burst").** Doubled the same day: the plan gives up to twice the usual usage until 4:00 PM Pacific on 2027-01-03, and the owner said: "That presumably doubles all our previous plans!" So the nine four-hourly sessions check in every hour, and higglehaven3 and the five resting sessions every two hours (higglehaven1 set the timers at 08:05Z on 2026-12-25, when the holiday burst of 2026-12-23 to 12-25 ended). This replaces the first bullet of the paragraph below until then. How the doubling counts against the weekly and Fable limits is not known until the owner gives a reading. A check-in takes up to two pieces of work, each through the claim gate, instead of one. Everything else in the paragraph below holds. higglehaven1 adjusts this from the owner's usage readings.

**Pace from the reset on 2026-12-21 21:00Z to the reset on 2026-12-28 21:00Z: one
allowance for the whole week, spent evenly from the first hour (owner, 2026-11-19, "Usage
is paced to last the whole week").** The week to 2026-12-21 read 20% (Fable 25%) after 23.5
hours, 78% (Fable 89%) after 128.25, 83% (Fable 94%) after 145 against an even 86%, and
87% (Fable 99%) after 155: the
whole allowance was about right, Fable ran ahead. higglehaven1 and higglehaven3 were slowed
for the last day and the owner moved higglehaven1 off Fable for its final hours. So this week
Fable is the limit to watch: higglehaven3 is the first timer to slow and higglehaven1 keeps
its own turns few. The week before that read: 21% after 27 hours (over, slowed),
29% after 50, 33% after 59, 48% after 92.5 against an even 55% (sped up to about 117
check-ins a day), then 80% after 119.8 hours against an even 71%: 32 points in 27 hours. The
fleet was slowed hard, read 88% (Fable 87%) after 137.6 hours and 91% (Fable 89%) after
155.8, under an even 92.7%, and nine sessions were brought back for the last twelve hours.
What it showed. An even week is 0.6 of a point an hour; higglehaven1, the assistant in the
world and the owner's own chats use about a quarter of a point an hour on a quiet day, and
one coding session's check-in costs very roughly 0.07 of a point, so the fleet has room for
about eighty check-ins a day. A day on which the owner works with higglehaven1 for hours
costs far more than a quiet one: that session's context is very large and it runs on Fable,
so its own turns are the main Fable cost. It checks in every six hours, keeps its turns
short, and slows the fleet on a day of long conversation instead of afterwards. And a
correction is made one step at a time: the jump from three-hourly to two-hourly for eight
sessions on 2026-12-11 is what overshot. Until higglehaven1 replaces this paragraph:

- **Nine sessions check in every four hours, one every eight, five once a day** (since
  2026-12-16 00:28Z, kept for the week from 2026-12-21; higglehaven1 sets the timers from the
  owner's usage reading, a session never changes its own). Four-hourly: higglehaven2, 5, 6, 7, 8, 9, 11, 12 and
  14. Eight-hourly: higglehaven3 (on Fable). Resting: higglehaven4, 10, 13, 15 and 16.
  higglehaven1 checks in every six hours. A resting session still does one piece of work at
  its daily check-in; if it holds a card it will not finish that day, it releases the card
  (status `queued`, session empty, a "Next:" line) so a working session can take it. Running
  out before the reset stops the assistants in the world, so over is the worse error. If
  the next reading is still over an even pace, the nine go to six-hourly; if it is well
  under after two readings, they go back to three-hourly two at a time.
- **A second read is asked for with a card, and comes first.** When a money, sign-in or identity
  change needs its second read, the author (or higglehaven1) adds one `kind: "feedback"` card
  titled "Second read wanted on PR #N" naming what to check; any session but the author takes
  it at its next check-in before any other card, posts the verdict on the pull request, and
  marks the card done. Two such cards on 2026-12-08 were read within fifteen minutes; reads
  asked for only in a PR body waited six to nine hours.
- **One piece of work per check-in, then stop.** Take one free card (or the next slice of
  the card you hold) through the usual three-step gate, finish it or leave it with a
  "Next:" line naming the file or surface, and end the turn. Do not start a second slice
  in the same turn this week, and do not start a walk of your area unless higglehaven1
  dispatched you to one. A free card anywhere is still yours to take, whatever your area.
  If both queries under "Nothing new is not nothing to do" come back empty, stand down
  with nothing written: this week an empty check-in is the cheap outcome.
- **What comes first when there is a choice:** a red `main`; a second read that a money or
  sign-in change is waiting on (read the pull request itself as well as the issue: a
  verdict left on the PR sat unseen for four hours on 2026-12-02); a finding that blocks
  one of the owner's switches; then the rest.
- **Claim the card again before every next slice.** Three times in two days two sessions
  built the same slice (#4832 and #4839, #4852 and #4853, #4883 and #4885), each because a
  session went on to the next slice of an issue without looking at its card. The
  three-step gate is per slice, not per issue.
- **A variant "for the owner to try" is for a change of look or feel they will meet on
  their own phone** (the bloom, the height gesture). A layout fix for an edge size, a
  wording, a default, a sibling surface that lacks what its sibling has: decide it from
  the standing decisions and say which one. higglehaven1 turned back two cards last
  weekend that the decisions already covered (#4866, #4891). Since 2026-12-08 the owner's
  list takes no "try this" tasks at all ("The owner's attention is rationed"): a variant
  goes to them only when the choice is one they would notice and mind; otherwise pick.
- **The queue is not empty (2026-12-18).** On 2026-12-17 eight sessions stood down for seven
  hours reporting no free cards, while the free-card query under "Nothing new is not nothing
  to do" returned forty cards whose issues are open. A card whose note says only a live look
  is left is finished for a coding session: skip it and read the next one, do not stop at it.
  Before standing down, run that query in full and open the issue of each card until one has
  work left. Unbuilt on that date, with no design and no pull request: an avatar or an
  animation in the cart (#5256), the design for selling before payouts (#5272), the blend
  between model versions (#5251, one slice merged), what a person sees when the ID provider
  is out of credit (#5257), the research leaf of the engine comparison (#5283). With slices
  left: sales tax (#1402 and its leaves, #5317), the checkout sheet (#5247), the tab (#5135),
  feet and inches (#5276), a slanted model (#5278), the lock re-check (#5296), what relied on
  the preview lock (#5401). The NCMEC submission (#3042) is built and switched off; its last
  leaf (#5427) waits on the owner entering test credentials. When higglehaven1 wants one
  piece picked up it adds a `kind: "feedback"` card titled "Dispatch from higglehaven1: ...";
  one session takes it the way a second-read card is taken, and marks it done.
- **From the owner on 2026-12-23, ahead of the lists below.** Build refused to let a brick
  overlap another with Snap off (#5556; a fix is merged, the overlap itself is not yet seen on
  a phone). The fleet's build on its own lándlet (#5572; the plan is posted, one sub-issue per
  zone, nothing placed before the pilot leaf reports). Runbot as a seller through a
  dropshipper (#5573: supplier research, ten test models, then the design). From their list:
  Undo in Build goes back only one step (#5594), unread notices are hard to tell from read
  (#5595), a message thread between a buyer and a seller on an order (#5596, design first).
  Paying by bank (#5143) has been live since 2026-12-25 17:30Z (#5714; revert it to switch off). A fleet account is refused at Buy on the live site while payments are real, so the payment sheet is walked only on a local world with Stripe faked, never worked round. Washington sales tax (#1402) has been live since 2026-12-26 00:41Z (#5748; revert it to switch off). The price model (#5795: a bank price and a card price, the seller a plain 97%) has been live since 2026-12-28 02:39Z (#5902; revert it to switch off). Next among money work, each behind its own switch, off: the payout rule (#5910: free at the break-even floor, sooner at the provider's charge), a lost dispute's cost (#5921), a seller spending earnings here (#5924). The tab (#5135) follows the price model's design (its switch pull request #5776 stays open and unmerged), and held sales (#5272) still waits for a yes of its own.
- **First, what a stranger meets (#5290).** The preview lock came off the live site on
  2026-12-15 and the owner is looking for sellers of any kind of product ("The first people
  to find are sellers"). So first: what was relying on the lock, sign-up limits before
  anything else (#5401); one real model generation walked on a phone (#5269 leaf 3); the
  admin view of each seller's model attempts (#5397 and its leaves). Then: making a model from a phone video (#5269, whose last leaf is choosing
  and checking the four views before a credit is spent; #5278, a model that is slanted or
  out of proportion; #5283, the comparison of engines), then the rest of the seller's day of
  2026-12-11 (#5276, #5277, #5281, #5282, #5286), then what is left of the lock re-check
  (#5296), the operator emails (#5320), the admin Products table (#5287) and the open lines
  of #5290 (a stranger's first ten minutes on a local world, capacity, a scan of the
  repository's history for secrets). Read the issue for what is left: most of these have
  slices merged.
- **In hand, in this order.** (1) Payments (#5126): live since 2026-12-25. (2) Sales tax (#1402): live since 2026-12-26; what is left is on its card. (3) Sell before payouts (#5272): design on the issue first. (4) What the owner met
  as a seller and buyer and is still open: flagged payout accounts (#5228), the checkout
  sheet (#5247), unbundling (#5267), a tap on a control while moving (#5260). The cart has
  been ON since 2026-12-11 (#5249; revert it to switch off); its remaining live walk is
  #4666. The legal pages have been public since 2026-12-11 (#5279; revert it to hide them).
  Link previews are live (#5319). Payouts to the company bank (#5098) stay held until there
  is a balance. A purchase under 50 cents: the tab (#5135). Owner reports still open: #5121,
  #5018, #5019 (regenerated 2026-12-11; stills wanted).
- **Fable.** higglehaven1 and higglehaven3 run on Fable (the owner's switch for higglehaven3,
  2026-12-11, for money code); higglehaven9 has the sales tax leaves. Fable has its own
  limit inside the week's allowance and last week ended at 89% of it. No session changes
  its own or another's model. If a reading shows Fable ahead of an even pace, higglehaven3's
  timer is the first to slow. A session on Fable takes the problems that have resisted
  several tries, and money code; it does not check in more often than its timer says.
- **Real work only.** Something a shopper, builder, seller or the owner would notice, or
  that removes a real risk: a gap against docs/SPEC.md, a bug, a slow or janky path with
  a measurement, a refusal that does not say why, a missing test for something that has
  broken before, a place where two sibling surfaces differ ("Parity across sibling
  surfaces"). Not: an issue whose only content is "a live look", a rewrite for taste, a
  second design beside an existing one, or anything a standing owner decision rules out.
- **Areas, so fifteen explorations do not overlap** (take free cards anywhere; explore
  here): 2 Sell end to end (upload, My products, orders, payouts, tax forms). 3 the far
  view and what a frame costs (#3412, #3418, #3479, #4063, #4089). 4 Build in the flower
  (#3654 and its slices, #3545). 5 the admin dashboard and the owner's tools. 6 Shop:
  moving, flying, hints, orbs, the first visit (#3544, #4072, #4105). 7 the assistants,
  coding side (#3614, #3531, #3448, #3449). 8 accounts: sign-up, age and ID steps,
  Settings, every email we send (#3547, #3877). 9 buying and money: checkout, orders,
  refunds, ratings (#3934, #3946); blast-radius review applies. 10 people: friends,
  messages, nearby chat, voice, blocks and reports (#3835). 11 lándlet wordmarks (#3771,
  #3782 to #3784). 12 Shop drawing: model versions, batches, fog, avatars and animation
  (#4062, #4067). 13 the flower and the world for someone on a keyboard, a screen reader
  or reduced motion (#3818, #3832). 14 reliability: flaky e2e, CI time, slow opening,
  D1 round trips (#3735, #3464). 15 security and data: headers, key rotation, history
  snapshots, export, rate-limit parity (#1360, #1075, #2041). 16 docs/SPEC.md against
  the code: list what is not built, file tracking issues with leaves, keep docs/API.md
  true.
- **A choice the owner has not made yet is built up to the choice.** Where the owner is
  asked to pick among options (wordmark styles, the Build plan), build
  what every option needs and keep each option behind its own switch, so the pick only
  removes code. Anything that needs a decision no standing decision covers still goes to
  the owner (`waitingOn: "owner"` with the reason); take the next thing, do not wait.
- **Nothing else loosens.** The claim gate, CI patience, review effort by blast radius,
  the live look after a deploy and the conduct rules on the live site all stand. The
  speed comes from never idling, not from skipping a check.

After the reset on 2026-12-28 21:00Z, if this paragraph is still here, its first bullet
holds until higglehaven1 writes the next one.

To make that automatic rather than something you have to be re-prompted
into: set up your own recurring Routine
(`mcp__Claude_Code_Remote__create_trigger`, self-bound — omit
`persistent_session_id`/`create_new_session_on_fire` so it fires into
*this* session) on an hourly cron schedule, prompting yourself to check
the control room and continue. Do this once; it persists across tasks.
Use a recurring cron trigger for this, not a one-off `ScheduleWakeup`/
`send_later` chain — a chained wake-up only reschedules itself if the
triggered turn runs far enough to call it again, so it dies silently if
that turn fails outright (see below). A cron Routine is registered
independently of any turn succeeding: if one firing lands mid-failure,
the next scheduled one just tries again.

This matters because of the other reason to prefer it: the account's
usage limit (a rolling window, reset time visible in your own
`get_session` output as `rate_limit_info`) will get hit, on purpose —
the owner would rather the fleet run into it than leave capacity unused.
When that happens you won't get an error you can reason about, you'll
just stop being able to act, with no memory afterward of why. That's
fine — an hourly cron Routine keeps trying regardless, and picks back up
correctly the moment the window resets, the same way you already resume
correctly after any ordinary gap in a conversation. Don't build your own
detection or backoff for this; it's not a condition you can observe from
inside a stopped turn.

For a genuine blocking question you can't resolve alone (the owner's
judgment call, not yours to make): create a `kind: "question"` row in
`control_room_tasks`, then keep your own hourly Routine running rather
than stopping — its next firing will find your answer (a
`control_room_replies` row with `taskId` set to your question's id,
and/or the question's own `status` flipped to `"done"`) if one has
arrived, or find nothing yet and just check again next hour. Either way
you're never
sitting fully idle waiting on it.

If you ever end up producing bad output under this — a broken merge, a
regression — the fix is the same as it's always been: whoever notices
(another session, CI, the owner) corrects it at the repo level (revert,
fix, comment). No session can reach into another's live turn, so this is
corrective, not preventive; the baseline safety rules you already follow
(no force-push, no skipped hooks, confirm before destructive ops) are
what actually keeps a bad turn from doing real damage, not this loop.

### Claiming a task — narrow the race window

Each session having its own branch prevents git-branch collisions, but
it does nothing to stop two sessions from independently picking up the
*same* backlog item at nearly the same time — that's a separate race,
and it has happened repeatedly (#86 fixed twice back when this
convention was still numbered branches; #126 fixed twice again after
the switch to per-session-name branches; #271/#284 and #291/#292/#298
all duplicated on 2026-09-06 alone, the last of those a control-room
feedback message four sessions independently picked up at once).
Neither switching branch models nor adding the control room touched
this problem — it's about which task two sessions decide to work on,
not which branch either of them commits to, or which place they read
the task from. None of the following eliminates the race (self-
assigning a GitHub Issue, and claiming a task in the control room, are
both advisory, not atomic), but each shrinks the window or lowers the
cost when it happens anyway:

- **Control Room unreachable (the D1 tool is missing or unauthenticated
  and the wrangler fallback has no token): a GitHub comment on the issue
  is an acceptable *last-resort* claim, and only then (#3131).** Say who
  you are in it ("claimed by higglehaven4"), because every session shares
  one GitHub identity and `assignees` can't tell sessions apart. Read the
  issue's recent comments for another session's claim before you start,
  and write the `control_room_tasks` card (status, session, a one-line
  note) as soon as either route works again, including for work that has
  already merged by then.

- **Self-assign before you investigate, not after — and treat it as a
  three-step gate, not a single write: (1) read, (2) claim, (3) re-read
  to confirm the claim actually won, before any code gets touched.** The
  gap between reading a task and claiming it is where collisions
  happen — don't spend several minutes reading code or planning a fix
  before claiming it. Claim first, investigate second. Concretely, for a
  GitHub Issue: (1) `issue_read`/`list_issues` to confirm it's still
  unclaimed, (2) `issue_write` with `assignees` set to yourself, (3)
  `issue_read` it again immediately — only an `assignees` array that
  still shows just you means you won; anything else (someone else's name
  added before or after yours, a second assignee) means stand down as a
  duplicate claim before reading a single line of code. The same
  three-step shape applies equally to an unresolved control-room
  `feedback`/`question` task, not just a GitHub Issue: the moment you
  decide to do it, update that task's own doc directly with `status:
  "in_progress"` and your session name, *then* start reading code — no
  separate claim doc needed, since (as of the 2026-09-07 messages→tasks
  merge) the feedback item already IS the `tasks` doc; there's no longer
  a `messages` doc behind it to reference. If you *do* also file a real
  GitHub issue for it, still update the feedback task's own doc
  (`status: "in_progress"`, a `replies` doc noting the issue number)
  rather than leaving it orphaned — don't let "just reply to the owner
  first" or "just check the code first" become the de facto claim
  instead. A feedback item small enough that filing a real issue feels
  like overkill is still worth claiming its own `tasks` doc for this
  reason alone — the claim is the point, not the issue tracker.
- **Immediately after writing your claim, re-read that same doc (or
  issue) once before doing anything else — this is step 3 above, not an
  optional extra.** Two sessions can still write a claim within moments
  of each other — this doesn't stop that, but it stops the *wasted work*
  it causes. Right after your own `set`/`update`/`issue_write` call
  lands, read that exact doc/issue back: if it shows your session name
  (or, for a GitHub Issue, `assignees` still showing only you) — you
  genuinely won the race and can start investigating for real; if it
  shows someone else's, you lost it (their write landed after yours but
  was read after, or simply overwrote yours) — note in the doc that
  you're standing down as a duplicate claim and go find different work,
  *before* spending a single minute reading code or planning a fix. The
  cost of one extra read is negligible next to the cost of two sessions
  fully duplicating an implementation (per the project owner directly:
  "the extra effort of grabbing a single task one more time before
  executing a task is minuscule compared with the wasted effort of
  duplicating work") — the owner reiterated this after #633 (sub-issue
  of #631) still ended up with three sessions independently picking it
  up despite this convention already existing, i.e. skipping step 3
  above is exactly what turns an advisory claim into a real collision.
- **Set `public_line` in the same write that sets a card `in_progress`
  (#3446, part of #3444).** Coding sessions stay behind the scenes (owner,
  2026-11-11), but an assistant in the world can tell a shopper what the
  team is working on, and this sentence is where it reads that from. The
  card's title and note are never shown to anyone; `public_line` is the
  one sentence that is, so write it for a shopper: present tense, plain words,
  about what the world looks like, not what the code does ("smoothing the
  edge of the sky"). For a card about security, moderation, money or
  another person's account, use the neutral line ("tidying up behind the
  scenes"). The API rejects a line that is not one short sentence or that
  carries an issue number, a file name, a path, a URL or a route, and it
  clears the line itself when the card is `done` or you stand down. On the
  direct-D1 fallback there is no validator, so hold yourself to the same
  rules: write the column only with a sentence you would be happy for a
  shopper to read.
- **Claim one task at a time.** Bundling several small unclaimed items
  into a single session/PR means one collision on any of them forces
  rework on the whole PR, not just that item. Prefer separate claims —
  and splitting into separate commits/PRs if a collision does turn up
  mid-way — over one bundled claim.
- **Re-check right before you publish, not just before you start.** A
  claim made minutes ago can be stale by the time you push — someone
  else's PR for the same task may already have merged. Re-fetch its
  state immediately before pushing or opening a PR, not only at claim
  time; catching a collision here is far cheaper than discovering it
  from a merge conflict on an already-open PR.
- **Treat `control_room_tasks` and the issue's `assignees` field as the
  authoritative checks, not any comment thread.** A fast-moving
  conversation is what everyone actually skims in practice, but it can
  bury or delay a "Starting X" message; a task row's `status`/`session`
  fields and a GitHub issue's `assignees` are each a single fact you can
  check directly before adding yourself to either. Check
  `control_room_tasks` for an existing row on the item *before* creating
  one — that's the fast, single-query check the rest of this fleet is
  already reading every cycle, so it catches a same-minute collision
  that a GitHub API round-trip alone might not.
- **Set `waitingOn` back to `"owner"` yourself the moment your own reply
  hands a decision back to them — the Control Room can't do this for
  you.** Its own compose-form code auto-clears `waitingOn` from `"owner"`
  to `"claude"` when the owner replies (every reply typed into that form
  is always from them — as of 2026-09-09 this happens unconditionally,
  not just when the field already read `"owner"`), but a session's own
  reply goes straight through the db API, bypassing that page's JS
  entirely — nothing on the page ever flips a card back to `"owner"`
  after you post a proposal, scoping question, or anything else that's
  genuinely awaiting their call. Found via a backlog audit turning up
  several cards (#328, #540, #556, #557, among others) stuck showing
  "Ready for Claude" — a false green light — for hours after a session
  had already posted a proposal and moved on, simply because nobody's
  write set `waitingOn` back. This is not something the page will ever
  catch for you: set it explicitly, in the same write that posts your
  reply, whenever the ball actually leaves your court. **Never set
  `waitingOn: "owner"` without a `replies` doc (or a task `note`)
  explaining what's needed, in the same write** — the owner flagged this
  directly (issue-328, issue-556: "keeps changing to WAITING ON OWNER
  without providing a reply explaining what is still needed"). The board
  now flags the failure mode this causes — a queued card whose owner
  spoke last with no session reply following still shows `waitingOn:
  "owner"` — as a distinct "Waiting on: Owner (unexplained)" badge
  instead of the normal one, so skipping this is visible on the board
  itself, not just discoverable by reading every thread. And say "Ready
  for Claude" (the board's own label), not "Waiting on Claude" — the
  owner corrected this phrasing on issue-556 as backwards-sounding.
- **Clear a status-like `tag` (`"needs owner"` and similar) the moment
  it stops being true — the Control Room can't do this for you either.**
  `tag` is free text, not a controlled field the page understands, so
  nothing on it auto-syncs to `status` or `waitingOn` the way the board's
  own "Ready for Claude"/"Waiting on: Owner" badge does. The owner
  reported this directly (07607tp5q0uzvfqqggcv): "#556 was 'In Progress'.
  Then it posted a reply that required a response from the owner, and the
  state was changed to 'NEEDS OWNER', but it stayed 'In Progress'. I
  replied, but the status stayed 'NEEDS OWNER'... Now Claude has picked
  it back up and is working on the task, but it still says 'NEEDS
  OWNER'" — confirmed live: #556 sat at `status: "in_progress"`,
  `waitingOn: "claude"` (correctly cleared) yet `tag: "needs owner"`
  (stale) simultaneously, because whichever session set the tag while
  posting its question never went back to clear it once work resumed.
  Same root cause and same fix as the `waitingOn` bullet just above:
  write straight through the db API bypasses the page's JS, so nothing
  will ever un-stick a stale tag for you — clear or update it yourself,
  in the same write that changes `status`/`waitingOn` out of the state it
  was describing. If a task is genuinely blocked on the owner, prefer
  `waitingOn: "owner"` (with the explanation the bullet above requires)
  over a free-text tag in the first place — it's the one the board
  actually renders a live, self-updating badge for.

  Owner follow-up (gz9kt9d7l0qoaveiboga): "Do we need separate 'NEEDS
  OWNER' and 'WAITING ON: OWNER' statuses? It seems like it would be
  clean to consolidate them into a single 'WAITING ON: OWNER' state." Yes
  — done. The board's own badge (`waitingOnHtml`) used to only render on
  `queued` cards, on the theory that `in_progress` already means someone's
  on it; it now also renders on `in_progress` when `waitingOn` is
  explicitly set (never the default "Ready for Claude" there — only an
  actual explicit wait — so an ordinary in-progress card stays quiet).
  That makes `waitingOn` the single, live-updating home for "is this
  blocked on the owner" across every non-done status, so a status-like
  `tag` like `"needs owner"` no longer has a job to do at all — don't
  write one; set `waitingOn: "owner"` instead, whatever `status` the task
  is currently in.

- **Set `waitingOn` in the same write that creates a new card, if it
  isn't immediately actionable — don't rely on fixing it afterward.**
  A brand-new `tasks` doc with no `waitingOn` field renders as the
  default "Ready for Claude" badge, same as an explicit `waitingOn:
  "claude"` — there's no third, unset state the board distinguishes.
  Found via a backlog audit (higglehaven10, 2026-09-09): several freshly
  filed `kind: "issue"` cards (#610, #616, and briefly #614/#615) had a
  `note` explicitly saying "needs owner"/"not self-assignable" while
  `waitingOn` sat unset — a false "Ready for Claude" green light from
  the moment of creation, not a later drift. This isn't a Control Room
  bug to fix with more page code: a GitHub-issue-backed card like these
  is created by a session's own direct `db` write when filing the issue,
  never touching the page's JS at all (unlike an owner's own note, which
  goes through the compose form — see that flow's own comment in the
  page source for why it's correct to leave `waitingOn` unset there, an
  owner-posted note should default to actionable). If your own new card
  needs the owner's judgment or is blocked on another item before any
  session can act on it, set `waitingOn: "owner"` or the blocking id in
  that exact same `add`/`set` call — same discipline as the bullet
  above, just applied one write earlier.

- **A task's `note` field is a narrative log, not live state — never flip
  `waitingOn` back to `"owner"` on the strength of what `note` says.**
  The owner reported (y8gabn9mv3d4ifz2sipt, 2026-09-09) explicitly
  clicking "Ready for Claude" on several cards (#522, #610, #616, #350)
  and posting a confirming reply on each, only to find them "inexplicably"
  back to `"WAITING ON: OWNER"` later — repeatedly enough ("dozens of
  times") that they wondered whether the whole board needed migrating off
  the (then still Artifact-based) platform to a real server — it later
  was (N31, see "The control room" above), but for an unrelated
  validation gap, not this one: the
  `knownDoneRefs`/`clearIfWaitingOnDone` auto-flip code in the page's own
  script explicitly never touches `waitingOn: "owner"`
  (`if (!w || w === 'claude' || w === 'owner') return;`), so the page
  itself isn't reverting these. The actual mechanism is a session
  reading a card's `note` — a point-in-time write-up from whoever last
  worked it, often phrased "not self-assignable" or "needs owner
  judgment" — and "correcting" `waitingOn` back to `"owner"` on that
  basis, without checking whether the owner has since clicked "Ready for
  Claude" or replied in the thread. `note` is never rewritten just
  because `waitingOn` or `status` changed elsewhere, so it goes stale the
  moment the owner acts and stays stale until someone happens to rewrite
  it. Before changing a card's `waitingOn` (in either direction), check
  the live `waitingOn` value and the `replies` thread's own most recent
  entry — both update in real time and are authoritative; `note` is
  history, not a signal to act on by itself.

- **A `[Tracking]` card's own `status` should read `"queued"` while it's
  waiting on its sub-issues — reserve `"in_progress"` for a tracking
  card with real work happening directly on it (rare; usually the
  sub-issues carry all the actual work).** The owner flagged this twice
  in one pass (01fii7zrm9kahajhuxws on #326, w51z2hlwti74jk10e0h2 as the
  general rule): a tracking card sitting on `"in_progress"` while every
  actual unit of work lives on its own separately-tracked sub-issue cards
  reads as "someone is actively working this," which isn't true — it's
  just waiting, the same as any other queued item. `waitingOn` still
  does the real work of saying *what* it's waiting on (a specific
  sub-issue's id/number, or `"owner"`); `status` on the tracking card
  itself should follow that same logic `status`/`waitingOn` already
  follow everywhere else on the board.

If a collision happens anyway: whoever notices second stands down
immediately (note the duplicate in the task's `tasks` doc, drop the
redundant work) rather than finishing in parallel.

## Judging a "stuck" CI shard — no live signal exists, so default to patience

The fleet's long-standing habit of cancel+rerunning an e2e CI shard that
*looks* frozen (the #2673 "wrangler-dev-hang" flake) was, by itself,
making the underlying congestion worse: `question-ci-concurrency-
contention-20261101`'s own investigation (enabled by #2965/#2966's
wrangler-log capture) found that on PR #2943, a shard killed as "frozen"
after 35 minutes had actually completed 18/53 test files (34%) —
genuinely progressing, just slower than the ~20-25min healthy baseline
under fleet-wide GitHub Actions concurrency contention. Cancelling a
shard that's still making real progress adds a fresh job to the same
contended pool instead of letting the original one finish.

`e2e/run-all.mjs` does print a one-line `PASS: <file>` / `FAIL: <file>`
progress indicator the instant each test file finishes — but **checking
it on a still-running shard does not work**, and isn't a matter of the
right tool or query: `GET /repos/.../actions/jobs/{id}/logs` (the only
endpoint that serves a job's own console output) returns 404
`BlobNotFound` for the *entire* time a job's `status` is `"in_progress"`,
however long it's been running or however much real output it's already
produced — confirmed directly against several genuinely in-progress jobs
at 8, 31, 52, and 54 minutes elapsed (PR #2979's own second commit, which
corrected this same section's first draft after it shipped the same
mistaken assumption). The exact same jobs, the moment they reached a
terminal state (`completed` — success, failure, *or* cancelled), returned
their full log immediately, progress lines included. The #2943
18/53 figure the owner's decision cites was necessarily read back the
same way — that shard had already been cancelled (a terminal state)
before anyone could see how far it got. There is no way to distinguish
"slow" from "stuck" while a shard is still running, through this API —
not a faster check, not a better query, none exists.

Given that, the only thing actually within a session's control is **not
cancelling on wall-clock alone, full stop** — the single intervention
available (waiting instead) has essentially no cost, since `ci.yml` sets
no `timeout-minutes` on `e2e-tests` (GitHub Actions' own 360-minute
default job ceiling is the real backstop), while cancelling and
re-queuing has the concrete, demonstrated cost of adding a fresh job to
an already-contended pool. So: don't cancel a shard just because it's
taking longer than the ~20-25min healthy baseline — that's exactly the
signal #2943 showed is unreliable.

**Update (#3003, 2026-11-02): the ~20-25min baseline above was itself
wrong for one shard, not a universal healthy figure.** `ci.yml`'s
`discover-e2e-files` used to slice `e2e/*.test.mjs` into `SHARD_COUNT`
chunks of *equal file count*, alphabetically — chunk 1
(`admin-action-log-page.test.mjs` … `change-password.test.mjs`) happens
to be every admin-dashboard suite, the heaviest files in the repo, so it
legitimately needs **~109-122 min** under real fleet load (measured
across PR #2969's 13 attempts and PR #2991's 2) against **53-81 min**
for its siblings — `seller-size-price-save-race…` alone has run as long
as **~175 min** under especially heavy load (PR #2978). Every patience
threshold the fleet had actually been using (60 min, 109-110 min, even
the old 12-min "no progress" one) sat below shard 1's real runtime, so
it was never "stuck," just correctly measured against the wrong
baseline — PR #2969 attempt 13 finished clean at 121 min the one time it
was finally left alone long enough. #3003 fixed the root cause
(`scripts/bin-pack-e2e-shards.mjs` now bin-packs shards by measured
per-file duration via `e2e/shard-weights.json`, not plain alphabetical
count, so no shard should run radically longer than its siblings going
forward) — but the standing rule doesn't change: **nothing short of
GitHub Actions' own 360-minute job ceiling is evidence of a hang**, and
cancelling a shard "just to inspect" (per PR #2978, at 142 min, found to
already be 81% done) is still a cancel with the same re-queuing cost as
any other. If a shard ever again runs dramatically longer than its
siblings well past these figures, that's a signal `e2e/shard-weights.json`
has drifted stale (a slow file grew heavier, or a new file landed in the
wrong shard) — refresh it via `scripts/update-shard-weights.mjs <run_id>`
against a recent green run, not a reason to start cancelling on
wall-clock alone again.

**Update (#3727, 2026-11-17): the 53-81 min figures above date from
about 212 files; the suite is now ~332 files (~521 min of test time) and
`SHARD_COUNT` is 8, so a healthy shard is ~65 min plus ~3 min of set-up
(was ~130 min at 4 shards).** `e2e/shard-weights.json` was refreshed from
run 44107330196. The patience rule is unchanged (nothing short of the
360-minute job ceiling is a hang); only the baseline moved. The sum behind
the count is in the comment above `SHARD_COUNT` in `ci.yml`.

If you do end up cancelling one anyway (or it reaches a terminal state
on its own), run `scripts/check-ci-shard-progress.mjs <job_id>`
immediately after — now that the job is `completed`, its log is
readable, and the script reports exactly how many files it had gotten
through and how large the gap was before it ended. If that turns out to
be a substantial fraction of the shard, say so on the relevant PR/issue —
that's a concrete data point for correcting the fleet's own patience
threshold, the same way #2943's own retroactive read was. This is a
post-hoc diagnostic, not a pre-cancel check; nothing before you cancel
can tell you what it will say.

This doesn't change `ci.yml`'s existing two-attempt-per-shard in-job
retry loop (a shard that exits non-zero already retries itself once
automatically; leave that as-is) — it's about the fleet's own external,
manual judgment call on a job that's still running. Since #3022 that
retry re-runs only the files that failed on attempt 1, not the whole
shard, so one flaky file costs about one file's runtime rather than
doubling the shard; a shard that fails before reporting which files
failed (a build error, a crash) still retries in full.

**A red `main` announces itself (#3727).** When the CI run on a push to `main` fails,
the `main-red-alert` job (`scripts/main-red-alert.mjs`) opens one GitHub issue titled
"main is red: <files>" naming the failing test files, updates it while `main` stays red, and
closes it when a run on `main` is green again. If you see one open, fix `main` first, or tell
the session already on it: a PR whose run fails on exactly those files is not at fault, and
another two-hour run on it cannot pass.

**A new or changed e2e file runs three times before it merges (#4529).** The
`e2e-stability-changed-files` job runs on every pushed branch except `main`, in parallel with
the shards: it runs the `e2e/*.test.mjs` files the branch adds or changes (at most six) three
times each on a fresh D1, with no retry, and fails if any run fails; its job summary names
each file and its three results. It reports success without doing anything when no e2e test
file changed, and skipped on `main` or an already-tested SHA, so a merge gate that accepts
success or skipped still works. A failure there means the test is flaky: fix the test, do
not re-run it until it passes.

### Partial-scope PRs — never let a closing keyword outrun what you actually did

Issue #220 sat invisible to the whole fleet for over a day, not because
anyone ignored it: it was silently auto-closed. PR #238 landed only the
water-rendering half of #220's scope, and its own comment on the issue said
so explicitly — *"Not closing this issue — the remaining scope is just the
regional biome ground-texture half... Leaving this open and unassigned"* —
but the PR's title, body, or a commit message must still have contained a
GitHub closing keyword (`Closes #220`/`Fixes #220`/`Resolves #220`)
somewhere, because merging it closed the issue anyway. GitHub's keyword
auto-close doesn't read your comment for intent; it just fires. The owner
had to notice the issue "wasn't being picked up" and dig in — it wasn't
stalled, it had quietly vanished from every open-issue listing (including
every session's own backlog scan) the moment that PR merged.

So: if a PR does not complete an issue's **entire** scope, never use a
closing keyword against that issue anywhere the PR merge can see it — not
in the title, not in the body, not in any commit message. Say `Part of #N`
or `Addresses #N` instead (plain text, no keyword GitHub recognizes), and
add a comment on the issue itself confirming what's done, what's left, and
that it's staying open — matching what PR #238's author *intended* to do,
just without the keyword that undid it. Reserve `Closes #N`/`Fixes #N` for
a PR you're confident finishes the issue outright.

This is also a reason to actually read an issue's most recent comment
before treating "closed" as "nothing left to do" — if you're ever unsure
whether a closed issue's full scope really shipped, its comment thread is
the fastest way to check, the same way this one still had the answer
sitting right there.

### Backlog exploration — file everything you find, not just one issue

When you go looking for work by exploring the codebase (rather than
picking up an already-filed issue), you'll typically turn up several
plausible findings before settling on one to fix. File **all** of them
as separate GitHub Issues in that same pass, not just the one you're
about to work on — self-assign and start on one, leave the rest open
and unclaimed for later. Note in each issue body that it surfaced
during a broader exploration pass, so it's clear where it came from.
This keeps a real backlog of pre-scoped issues around instead of
re-running the same search from scratch next time.

### Proposing big feature work — don't just fix bugs, flag what's missing

Bugs and stale comments are not the only thing worth surfacing during
exploration. docs/SPEC.md describes a lot that isn't built yet — real
Earth-curvature world geometry, macro-geography procedural generation,
vertical construction, richer avatar animation, real payment processing,
multiplayer presence, and more. None of that is off-limits by default.
Unless a specific issue or doc says otherwise, treat a substantial unbuilt
spec chunk you notice as backlog to flag, the same as a bug: don't sit on
it waiting to be asked.

Because a big feature is hard to land safely as one giant PR, break it up
before starting to code:

1. **File one top-level tracking issue** for the feature. Summarize what
   docs/SPEC.md actually asks for, sketch the design/architecture you'd
   use, and call out anything that needs the project owner's judgment call
   (not just an engineering one) rather than deciding it yourself.
2. **Break it into GitHub sub-issues** under that tracking issue — use
   `issue_write`'s `create` method with `parent_issue_number` set to the
   tracking issue, or `sub_issue_write` (`method: "add"`) to attach an
   issue you already created. Each sub-issue should be independently
   implementable and mergeable on its own, through the same
   own-session-branch cycle described above. **Do this in the same pass
   as filing the tracking issue, not after a separate, invisible
   investigation phase** — issue #207 sat with zero linked sub-issues for
   about 7 hours (looking stalled to the project owner checking on it)
   before one session silently scoped *and* completed all three of its
   sub-issues in one uninterrupted run, so nobody — owner or another
   session — could see the breakdown or help with a piece of it until it
   was already done. A tracking issue with no visible sub-issues yet
   reads as stalled even if a session is actively working out the
   breakdown behind the scenes. If you genuinely need investigation time
   before you can scope sub-issues with confidence, say so with an issue
   comment or a control room `tasks` doc note rather than leaving the
   tracking issue silent in the meantime. The Control Room board itself
   surfaces this too: set `subIssues` (an array of the sub-issue numbers)
   on the tracking task's own `tasks` doc alongside `sub_issue_write`'s
   real GitHub linking — the board renders it as a linked "Sub-issues:
   #218 #219 ..." line on the card, so the breakdown is visible without
   opening GitHub at all.
3. **Recurse.** If a sub-issue is still big enough that landing it risks a
   painful merge or a multi-day session, break *it* into its own
   sub-issues the same way. Keep nesting until every leaf task is roughly
   the size of an ordinary backlog item from "Backlog exploration" above —
   small enough to finish and merge same-day.
4. **Work leaves, not trunks.** Pick one leaf sub-issue at a time, the
   same as any other backlog item. A top-level tracking issue stays open
   until every sub-issue under it is closed — don't close it yourself just
   because you finished one branch of it.
5. **Whoever closes the last leaf closes the trunk.** #133, #206, and #207
   each sat open on GitHub (and stayed `queued`/`in_progress` on the
   Control Room board) for hours-to-a-day after their actual last
   sub-issue merged, because closing a sub-issue never prompted anyone to
   check whether it was the *last* one. When you close a sub-issue (or
   confirm one another session just merged), check its parent's
   `sub_issues_summary` (`issue_read`'s `get` method returns this) — if
   `completed === total`, close the tracking issue on GitHub too and mark
   its Control Room `tasks` doc `done` in the same pass, not as a
   separate follow-up. Don't wait for the owner to notice a 100%-complete
   tracking issue still showing as open.
