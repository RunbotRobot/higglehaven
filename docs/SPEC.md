# higglehaven — Specification Document (v20)

*Renamed from Shoplándia (v9) after a full IP clearance check (USPTO, WIPO, WA Secretary of State, domain, social/marketplace platforms) found real collision risk with the "Shoplándia" name and confirmed "higglehaven" clean across all checks. Naming convention unchanged: plain "a" internally (code, files, DB, APIs — `landlet`, with `land_cap_m2`/`LAND_CAP_*` kept as the one deliberate exception), á reserved for customer-facing display only. "Lánd" itself is retired as of v18 — "lándlet" is now the sole umbrella term for a plot of any size (see §3). The currency term (`higgle`/`higgles`, v18) has no "a" at all, so it's spelled identically everywhere.*

*Status: the original spec-completion checklist (7 areas, S31) is functionally complete. Remaining open items are listed in §10 — as of this version: lándlet hosting cost validation and Runbot LLC account ownership (leaning, not final). All other previously-open items have been resolved.*

---

## 0. Origin, Umbrella, and Philosophy

- Operates as a **registered trademark of Runbot LLC**, not a separate entity — chosen for tax-loss-netting (higglehaven's early losses offset Runbot's profit on one consolidated return) and reduced admin overhead. Revisit with a CPA if higglehaven's risk profile grows enough to justify liability separation later.
- **Founding philosophy, stated explicitly on the higglehaven about page, not buried in ToS:** fairness, freedom, equality. No preferential placement for volume or ad spend. Growth is earned through demonstrated performance, never purchased with outside capital.
- **Development philosophy (the "log home parallel"):** built solo, direction and vision entirely yours, using AI coding agents as accelerating tools ("a more capable chainsaw") rather than a technical co-founder who would bring their own taste and priorities. AI agents execute; they don't decide.
- **Competitive positioning:** closest analogues are VRChat (strong social, no commerce) and Decentraland (commerce, poor social, blockchain-speculative land that produced a mostly-empty world because capital could buy land regardless of contribution). higglehaven's no-cash-to-higgle-conversion and performance-earned land cap are a direct, deliberate structural correction to Decentraland's failure mode. Roblox is the closest real precedent for the currency model.

---

## 1. World Architecture & Rendering

**Engine:** Three.js (WebGL) for the prototype/MVP. Designed migration path to Unity WebGL as the platform scales; Unreal+Pixel Streaming rejected as too server-cost-heavy for this stage.

**It's a website, wrapped for app stores later** (Capacitor/Electron-style), not a separate native codebase — same strategy Roblox itself uses.

**Scale (corrected):** 1 virtual unit = 1 real **meter** (not foot). A standard 1,000 m² lándlet plot is roughly 31.6×31.6 m if square (irregular puzzle-piece plots vary). World built on an **Earth-curvature coordinate system from day one** (not a flat plane) — avoids a painful future migration.

**Earth model and world-origin anchor (P138, owner decision):** a plain **sphere** (Earth's real, very slightly oblate shape is imperceptible at any near-term realistic scale — not worth the added complexity of a true ellipsoid), using Earth's **IUGG mean radius** (6,371,000 m — `DEFAULT_EARTH_RADIUS_M` in `worker/earthCurvature.js`). The world's local origin `(0, 0)` maps to a real-world anchor point — **2066 McGilvra Blvd E, Seattle, WA 98112** (47.638887°N, 122.280433°W), on the shore of Lake Washington — which is also the pivot §2's 210-degree rotational offset rotates around.

**Coordinates:** floating-point decimal meters (1.0 = 1 meter), not integers.

**Lándlet shape:** irregular, interlocking puzzle-piece tiling with freeform, nature-like curved boundaries; no grid, annular plot bands, or visible border geometry. A boundary is authoritative shared geometry used by both neighbors (never two independently generated approximations), while the visible "border" is purely stylistic contrast between neighbors.

**World boundary — circular expansion model (supersedes earlier "amoeba" adjacency-based growth):**
- The explorable world is a clean **circle**. Radius grows in fixed **10-meter increments** whenever greenbelt-lándlet count falls below **10% of total lándlets**. **(v15 addition) Now built literally, not just conceptually:** a Cloudflare Cron Trigger checks this exact condition on a schedule and grows the world automatically — see docs/API.md's "Automatic world growth." Previously this was only a player-triggered dev-mode stand-in (a "Grow the world" button shown when nothing was claimable); that button is retired now that the real mechanism this section always described actually exists.
- Any lándlet fully enclosed by the circle automatically becomes greenbelt-available, regardless of adjacency to claimed land — eliminates a chaining exploit and the resulting maze-like perimeter.
- The circle is an availability boundary, not a generation or tiling boundary. A lándlet may cross it: its complete puzzle-piece shape is decided and stored, but it cannot be selected until the circle fully encloses it. Expansion therefore promotes already-generated crossing lándlets rather than clipping them to a new ring.
- After each 10-meter expansion, generation fills newly exposed blank space with complete neighboring puzzle pieces. Those pieces may extend beyond the current circle so the next expansion can reveal established shapes without gaps or boundary-dependent reshaping.
- **Generation timing (corrected):** a lándlet begins generating the moment the expanding circle **first partially overlaps** it — not only once fully enclosed. This avoids a real gap in the original "on-demand at full inclusion" design: as the circle grows, lándlets on the advancing edge would otherwise have zero lead time to generate before players reach them. While generating (partially overlapped but not yet fully enclosed), a lándlet displays as **shimmery, walkable/flyable, but not yet claimable** — claimability only activates once the circle fully encloses it. This preserves the "on-demand, not speculative" principle while giving each lándlet real generation lead time.
- World-wall shimmer marks the circle's exterior; this same shimmer treatment applies to any lándlet still mid-generation per the above.

**Chunk loading:** everything built is always shown as itself, simplified with distance, never replaced by a stand-in shape and never left out (owner decision, 2026-11-10; tracked in #3412). Every product carries three models, generated automatically when it is uploaded: the **full** model (what the seller uploaded), a **mid** model (roughly a tenth of the triangles, smaller textures) and a **far** model (a few dozen to a couple of hundred triangles with its colour baked into the vertices and no textures, keeping the item's silhouette and size). Near band = the full model; middle band = the mid model; far band = the far model, drawn for **every landlet in view out to the horizon**, so a person looking across the world sees the structural design decisions of each builder rather than a painted backdrop or empty ground. The tier is chosen **per item by how big it looks on screen**, not by a fixed distance: an item keeps its full model until it is only a few dozen pixels across, so a large item stays detailed where a small one has already simplified, and an item is left out only when it would cover less than about a pixel. When more items want full detail than a phone can draw, the smallest on screen simplify first. Items arrive and change tier through a short dissolve and fog rather than popping in (#3397), and loading and building never block a frame (#3396). Fog remains a supplementary blend, not the anti-pop-in strategy. The earlier plan for a pre-rendered flat panoramic backdrop per region (#2377) is superseded. **Repeated items are drawn together** (#3398): placements of the same product at the same size, uncropped, in groups of four or more, are drawn by one instanced mesh per part of the model, one matrix per placement, so a wall of hundreds of identical bricks costs a handful of draw calls rather than one per brick (measured for the 829-brick wall in view: 164 draw calls and 158 geometries before, 16 and 16 after). Every placement still exists as its own object for collision, sitting and leaning, reviews and tapping; a tap on an instanced mesh resolves to the placement by instance index. A batch keeps one instanced mesh per version of the model (full, mid, far), and each placement is drawn from the version its size on screen calls for, exactly like a single item (#3403): a placement moves between the batch's versions without anything being rebuilt, and the placements that change dissolve from the old version into the new instead of swapping in one frame (#4062; at most four fades at once, one started per frame, sixteen extra draw calls and 1.2 million triangles together, whatever is over swapping at once as before, and the placements beside the avatar always at once; the dissolve covers colour only, so for 0.4 s the shadows of both versions are at full strength), and the cap on full-detail items counts batched placements too. Full detail is also bounded in triangles (about 1.2 million at once, #3920), and the bound counts what is right beside the person too: over it, the placements nearest the avatar keep the real model and the farthest step down, so a wall of a thousand heavy bricks steps down from its far end instead of being drawn whole. Without this a wall of 1,655 bricks was one draw of 8.8 million triangles from any distance (found under #3902). Anything that cannot share a model keeps its own mesh: flooring, signs and calendars, a cropped or cuttable item, and animated (skinned) models.

**Macro-geography:** real, permanent geographic features (lakes, rivers, mountains, biomes) laid out once, early, deliberately. **Water cannot be owned**; shoreline lándlets are highly coveted once circle-exposed (anticipated organic "gold rush," e.g., near the real Lake Washington).

**Geographic authenticity rule:** recreate natural pre-human Earth geology (exclude man-made terraforming like canals/mining pits) but populate with **present-day flora** including non-native species — no historical reconstruction. Canonical example: Lake Washington and Puget Sound render as their actual pre-1916 separate water bodies (before the man-made Montlake Cut) — an intentional discoverable detail.

**Vertical construction — tied to land cap, not a separate resource. Correction (P143): cap consumption is asymmetric, not identical above/below ground.**
- The earlier "below-ground levels count identically to above-ground levels" rule was flat-world thinking and is **wrong at the geometric level** once Earth curvature (already a confirmed §1 world-architecture decision) is taken seriously. A fixed-angular-footprint lándlet extended radially through the Earth is a **cone converging on Earth's center**, not a cylinder.
- **Correct model:** each level **above** ground consumes *increasingly more* land cap per level (cross-sectional area grows moving away from Earth's center); each level **below** ground consumes *increasingly less* land cap per level (area shrinks toward the center).
- The difference is imperceptible at any near-term realistic scale, but the underlying world architecture must be built correctly from the start.
- **Hard depth limit:** Earth's radius — a builder physically cannot dig deeper than the planet's core, though reaching that limit is essentially impossible in practice.
- **Minimum viable footprint:** once a downward level's cross-sectional area would fall below **10 m²**, the builder is blocked from going any deeper (prevents pointless infinitesimal levels).
- No gaps between adjacent lándlets at any given level (including level 10+), and no overlap at deep below-ground levels — the cone geometry must be modeled precisely enough to guarantee this.
- No mechanism exists for a lower ceiling than cap otherwise allows — the earlier line here naming HOA rules as that mechanism predated §3's "No HOA / community-rule governance layer (removed entirely)" and was never updated to match; there is no HOA concept anywhere in this spec now, vertical or otherwise. The land-cap-derived ceiling applies unconditionally.
- Removing a level frees consumed cap immediately.
- Vertical chunk-loading uses the same full/mid/far model tiers as horizontal distance, so a tall build shows its real height from afar.
- **Terminology note:** there is no clean single-word metric equivalent to "square footage" — use "area in square meters" or "minimum floor area of 10 square meters" rather than inventing a "square meterage" term.

**Day-night cycle — removed, at least for now (v11 correction):** the earlier shared, compressed 4-hour cycle (1 hour each: daylight, dusk, night, dawn) is removed. A dark "night" phase read as ominous rather than the lighthearted, bright, whimsical feel this world is going for, and cycling through three different lighting conditions put an unreasonable burden on every builder to make their space look good under all of them. The world is fixed at permanent bright daylight instead. Revisitable later — this is a brand-direction call, not a permanent architectural one.

**Visual brand direction (v11):** lighthearted, whimsical, and very bright — the explicit antidote to anything that reads as ominous or heavy (see the day-night removal above). Primary palette: pale green and pale yellow, with other soft (not saturated/harsh) colors in support. UI chrome is clean, minimalist, and simple, using expanding/collapsing menus to keep persistent on-screen chrome to a minimum — the world itself, not the interface around it, should occupy the screen.

**Login/spawn:** unauthenticated users see a **generic, non-higglehaven-world branded screen** — NOT the in-world aerial rotating view, reserved for *after* age/payment verification (a deliberate child-safety-conscious sequencing choice, §8). Post-verification, both new and returning users see a **slow clockwise rotating aerial shot at a random location** each login. "Last Location" is offered as a choice, not automatic default.

**No portals, ever** — flight is the sole means of long-distance travel.

---

## 2. Avatar System

**Default avatar:** a single, standard, deliberately non-gendered avatar assigned instantly at registration. No forced gender-disclosure step.

**Aesthetic policy — full spectrum, cartoonish to photorealistic**, no enforced house style — a deliberate extension of "variety and self-expression as the actual design language."

**Technical requirement:** unified skeleton/animation rig across all styles regardless of surface mesh/texture. Every avatar has a built-in motion for standing, walking and flying (#3777): the default body swings its limbs, and an avatar with no clips of its own wears a small rigid bob, lean and sway, for the shopper's own avatar and for other players' avatars alike; an avatar's own clips, or an animation the person has applied, replace it. There is no single shared skeleton, so an applied animation only reaches a model whose skeleton signature matches its own. Avatar LOD-at-distance is a post-MVP refinement.

**Custom avatars as sellable products (N53, #679):** a builder can upload and sell a rigged `.glb` as a normal `avatar`-category catalog product; purchasing one grants the buyer equippable ownership, and Shop mode renders whichever one (if any) they've equipped in place of the default avatar above — see docs/API.md's "Avatar ownership + equip endpoint" and "Rendering the equipped avatar in-world." **Avatar rig/animation clip convention:** the "unified skeleton/animation rig" requirement above is satisfied per-model, not by a single shared skeleton — an uploaded avatar's own `AnimationClip`s for `idle`, `walk`, and/or `fly` are picked up automatically and crossfaded to match the same grounded-idle/grounded-moving/airborne state the built-in avatar's own procedural pose already follows. None of the three is required: a model missing some or all of them still renders and moves correctly as a rigid whole via root motion (position/rotation on the model's own group), it just doesn't play the missing state's own limb animation — never a hard failure, and never blocking upload or purchase. Matching is case-insensitive and exact names win (#3287, `src/avatarClipNames.js`, the one function the shopper's avatar, other players' avatars and the upload wizard all use): `idle` also from `Standing` or `Breathing Idle`, `walk` from `Walking` or `Walk Cycle`, `fly` from `Flying`, then any clip whose name contains the word; an armature-prefixed name (`Armature|Walk`) matches on the part after the last `|`; a model's only clip, if it is called `mixamo.com`, counts as `idle`; a clip serves at most one role. When the seller has chosen which clip plays which motion (#3301, for a model whose clip names cannot say, such as a Mixamo export's `mixamo.com`), that choice is used instead of the name rules, for the shopper's own avatar and other players' avatars alike (#3314): each role plays the clip the seller named, and a motion they marked not used plays nothing. It names clips of the avatar's own file, so it does not apply to an applied animation's clips. The upload wizard surfaces which of the three it detected (or that a model has animations under other names) once it has any at all, so a seller doesn't have to equip a model in-world just to discover its clips didn't match (saying which clip each role was recognised from; when none match, it lists the clip names the file does have; and when a model listed as an avatar has no clips at all, it says so, and that the avatar will get a small built-in bob and lean, which a buyer's applied animation replaces). **Avatar facing convention:** a custom avatar's front is its glTF forward axis (+Z in the Y-up file, as Blender and most exporters write it); Shop mode turns the model so that end leads the direction of travel, the way the default body's front already does, rather than trailing toward the follow-camera.

**Idle/interaction animations:** context-aware idle state machine (sit, lean, stand) after inactivity, with randomization. Item-handling animations trigger on sustained view-attention (pick-up-and-turn for small items, walk-around for furniture-scale).

**Movement:**
- Walking: 1.8 m/s. Running: 4.4704 m/s (10 mph, v17 — raised from 2.7 m/s/~6 mph, v16, which still read as a slow walk in practice; prioritizes "feels right" video-game pacing over real-world realism).
- **Flight:** double-tap on the world (touch; the bird button and the on-screen sticks went when the interface became the bud, #3648/#3650), or double-press spacebar (desktop) — both are double gestures because a single tap or press does other things and must never launch the player by accident. Takeoff ~1s lift + ~1s fade to invisible. Landing: ~2s reverse fade; occupied landing spots offset to nearest open space.
- Altitude/speed: **logarithmic** — each doubling of altitude ≈ 50% more max ground speed, diminishing at extremes. ~10x walking speed near building-height, up to ~100x at max altitude (~500m).
- Flying avatars are invisible to other users.
- **One way to move through the world (owner decision, 2026-11-08, #3253):** Sell mode's in-world view of a seller's own products uses this same movement, camera, HUD and compass, with the seller's equipped avatar, instead of a separate set of controls. The seller walks (or flies) among the page of products; there is no presence, chat or voice there.
- **210-degree rotational offset** applied once during real-world-to-higglehaven coordinate mapping — permanent, zero-cost, thematically resonant detail.

**Collision (crowding) — confirmed numbers:** a **2-foot-diameter hard barrier** (avatars cannot overlap closer than this) surrounded by a **1-foot-diameter zone of increasing push-back resistance** as an avatar moves further into it — soft at the outer edge, firmer approaching the hard barrier. (~0.6m hard barrier + ~0.3m soft zone in the platform's internal meter-based units.)

**Voice — confirmed numbers:** **100 feet (~30m) of complete silence** as the outer range, with volume ramping up gradually as avatars get closer — not a hard cutoff, and not full volume at max range either. Deliberately balances realism (a crowded area shouldn't be eerily silent) against practicality (avoiding overwhelming noise in dense areas). Text chat available as an alternative. Group voice channels for friends regardless of proximity. Direct messaging requires the higher (ID-verified) trust tier on both sides, plus an existing accepted friendship between them (#1637) — see docs/API.md's "Direct messages."

**Social presence signals:** sustained attention on an item emits a subtle "engaged" signal to nearby avatars. Stationary-too-long triggers an AFK indicator.

**Group movement:** "follow"/"stay with" toggle — a friend's movement (including flight) auto-tracks near another's position, full manual override at any time.

---

## 3. Builder Tools & Plot Management

**Universal builder status:** every user is automatically a builder — no separate account types. Every signup can claim **one free 1,000 m² lándlet**, at their discretion, **chosen freely by the builder from any available greenbelt lándlet** (corrected from an earlier random-assignment model — no identified downside to letting new builders pick their own starting spot). **(v14 addition) Now built literally, not just conceptually:** signing up for a real account (§6's login) automatically provisions a linked builder profile — see docs/API.md's "Builders." A seller profile stays deliberately lazy/opt-in instead, provisioned only on first entering Sell mode, matching this section's own "quite apart from whichever builder identity is active" framing below. Build and Sell mode both now require a real, logged-in account to enter at all — the old free-text dev-mode identity picker is retired.

**Lándlet size distribution — power-law, confirmed authoritative (supersedes any other stated ratios).** "Lándlet" is the sole umbrella term for a plot of any size (v18 — "lánd" is retired as a separate word, see the header note above); Class 1 is just the free-starter size every new builder gets, not a distinct category of thing from Class 2+:

| Class | Size Range | % of Lándlets |
|---|---|---|
| 1 (starter) | 1,000 m² (exact) | 90% |
| 2 | 1,001–10,000 m² | 9% |
| 3 | 10,001–100,000 m² | 0.9% |
| 4 | 100,001–1,000,000 m² | 0.09% |
| ...continues... | (each class 10x the range, 1/10th the population) | ... |

- Population rounds **down**; leftover allocates to Class 1 (starter) lándlets.
- Within-class size drawn from a **uniform distribution** (not a nested power law).
- Validated math: a single mega-lándlet (1,000 km² class) requires a population near **10 million total lándlets** — a distant, deliberate future milestone.

**Land cap — the growth-gating mechanic (distinct from lándlet acquisition, §5):**
- Per-builder max total m², gating hosting burden.
- Grows via a formula converting **trailing-30-day higgle earnings per 1,000 m² owned** into cap increases.
- **Ratcheting:** once increased, never decreases.
- Conversion ratio adjusts **at most once/month, small increments**.
- **Cascading increases are real, intentional, and uncapped** (corrected — an earlier 5,000 m²/30-day ceiling on cascading cap growth is removed). A builder or auction-savvy trader who genuinely performs exceptionally well should reap the full reward; since cap growth is directly tied to demonstrated higglehaven revenue either way, uncapping this doesn't create a hosting-burden risk independent of what's already been earned.
- Estimated cost basis: ~$0.10–$0.50/month hosting per lándlet; trigger of **$3–$5/month lándlet revenue** gives ~10x cost coverage. [Needs validation against real measured costs once live.]

**Two independent constraints (do not conflate):**
1. **Land cap** — how much total area, grows only via earnings formula.
2. **Higgle balance** — which specific already-claimed lándlets can be acquired via auction (§5). Never purchasable with real cash.

**Coordinate system within a plot:** floating-point meters, origin at plot center (polygon centroid, snapped to nearest interior point for irregular/concave shapes).

**Build tools — both modes, freely combinable:**
- **Prompt mode:** natural-language description → AI generates a concept image → queries product database via **visual embedding similarity search** (CLIP-style) to place real, purchasable items approximating it.
- **Manual mode:** direct search/drag-and-drop with standard 3D manipulation controls (transform gizmo) — replicate conventional Blender/Unity conventions.
- **Alignment assist:** snap-with-escape model — transient guide near an alignment opportunity, continued movement releases it, pausing commits it. Conservative starting threshold, tune via playtesting.
- **Overlap handling:** permissive by default. AI flags only visually *broken*-looking overlaps, not intentional/concealed ones. Builder can dismiss or disable.
- **Item placement physics:** fully permissive (float, embed, rest — builder's discretion). Shopper collision still prevents walking through items.
- **Bundles** (confirmed term; one feature, no separate "groups"): bundle items to move and rotate together as one item. Saving a bundle shares it to the community bundle tab by default (owner ruling 2026-11-09, #3323); the builder can make it private in the save dialog.
- **Draft/publish + version history:** preview from shopper's perspective before publishing. Every save = a version snapshot; active version = a pointer. Toggle between saved versions **from within the live shopping interface**, with explicit confirmation before activating a different version.
- **Version-change transition (shoppers present):** old items fade/shrink into ground, new version's items fade/grow up — ~2–4 second animated transition. **Built so far (#4391 leaf 1):** a shopper who has the lándlet loaded sees the change when their next record refresh (every 20 s) learns the live version changed: items in both versions are not touched; items only in the old version fade out where they stand (about 2.5 s) and are no longer interactive from the start of the fade; items only in the new version (and any whose place, size, crop or label changed, which is the old leaving and the new arriving) arrive through the same fog as a first visit. A change that cannot go piece by piece (a drawn-together batch of identical placements, a community sign or calendar leaving, more than 300 changes, or a load or arrival still in progress) loads the lándlet again plainly instead. Not built: batched placements fading individually. **The switch is not offered from the live shopping interface (decided 2026-11-26, #4391):** changing the live version is a Build action and stays in Build (My lándlets), because a control only the builder can use, standing in Shop, would be a menu that changes by situation and a thing standing on the world.

**Performance budgets (starting hypothesis, validate empirically):**
- ~10–25 MB total model+texture data per average lándlet; density cap ~1–2 MB per cubic meter concentrated.
- **Automated mesh-merging on save:** builder edits fully individual objects; platform auto-generates an optimized merged mesh for delivery (reduces draw calls) — standard "source vs. build" pipeline pattern.
- Standard pipeline: **GLB** format, CDN delivery, Draco geometry + Basis Universal texture compression, automatic multi-LOD generation (the mid and far models described under §1's chunk loading, produced in the seller's browser at upload and stored beside the full model).

**No HOA / community-rule governance layer (removed entirely).** The earlier opt-in HOA-style voting system is eliminated in favor of unqualified creative freedom. If a builder dislikes a neighbor's aesthetic, their recourse is to relocate — not to vote it away. higglehaven explicitly embraces the aesthetic outlier over conformity (the stated internal reference point: an Edward Scissorhands house standing out among a row of uniform 1960s pastel homes is treated as *beautiful*, not a problem to solve). No mechanism exists for majority preference to override an individual builder's creative choices on their own lándlet.

**Ground/flooring as real product:** default grass texture is placeholder; placing a specific real flooring/sod product replaces it within that footprint.

**Founding/pioneer recognition — removed entirely (v19).** A permanent "Pioneer" profile badge and founding-cohort ranking were built, then removed per direct owner decision: the cutoff between "pioneer" and "normal user" was arbitrary (whichever action a builder happened to take first), and the platform treats all users equally rather than rewarding early adopters with a badge. Can be revisited later if wanted.

**No higglehaven-managed central plaza** — superseded by the circular growth model: the platform's own first-ever claimed lándlet (yours) naturally occupies that position organically. New users spawn zoomed-out in flight mode above the world.

---

## 4. Product Database & 3D Model Pipeline

**Prohibited categories (baseline, eBay/Etsy-referenced):** weapons capable of serious harm, controlled substances/paraphernalia, adult content, counterfeit/unauthorized trademarked goods, live animals.

**Digital goods — narrow, conditional exception (supersedes earlier "excluded by default"):** permitted if the listing includes (a) a representative 3D model and (b) a clear higglehaven-controlled disclaimer of what's actually delivered. Examples: digital gift cards to real businesses, digital art/print files, higglehaven-ecosystem software tools.

**Services:** excluded from v1; reconsider for v2.

**Sourcing — hybrid strategy (three-path decision resolved):**
1. **Direct seller upload** (photogrammetry from 4+ photos or 360° video) — cleanest, slowest to bootstrap.
2. **Affiliate/marketplace partnerships with written permission** — critically, **not scraping**. Scraping retailer photos/data without agreement is real legal exposure (ToS violation, potential CFAA issues). Requires the formal **marketplace/reseller API partnership** tier (distinct from a basic consumer affiliate program) — only that tier permits unified-checkout/drop-ship-style fulfillment.
3. **Crowdsourced model generation:** contributors submit 360° video of items they own/have rights to; ~$0.01/model economics, **paid only on passing an automated quality gate**.

Near-term bootstrap: hybrid affiliate-with-permission + selective crowdsourcing, supplemented by **personally modeling urgently-needed infrastructure items** (sod, siding, roofing).

**3D model generation cost (researched):** ~$0.10–$1.00 per model; realistic budget for a first ~10,000-item catalog with iteration: **~$5,000–$8,000**, one-time.

**Legal/IP:** models from direct seller uploads are cleanest. Models from affiliate/scraped retailer photography **without explicit permission are legally murky** — use placeholder primitives until permission/licensing exists.

**Metadata schema (minimum per item):** category, subcategory, color, dimensions, price, seller ID, visual embedding vectors.

---

## 5. Commerce, Lándlet Acquisition & Auctions

**Universal commission formula:**
- higglehaven takes a total fee (2% standard for seller-listed products — undercutting Etsy ~9.5%, Amazon 8–15%, eBay 10–13%; explicit seller-recruitment advantage).
- **Universal 50/50 split** of whatever commission higglehaven receives: 50% higglehaven, 50% Builder — applies identically to seller-fee or affiliate-commission revenue, with a **0.5% floor** protecting builders on low-commission affiliate products.
- Concrete example ($100 sale, 2% total commission): **Seller keeps $98, Builder earns $1, higglehaven retains $1.**

**Checkout — unified, in-app:**
- A single order can span multiple sellers/retailers; higglehaven is merchant-of-record, fulfills behind the scenes via marketplace/API partnerships.
- **Combined shipping savings pass to the seller** (actual combined cost used, not summed estimates) — simple, honest, no incentive to favor large sellers.

**International shipping:**
- **Dimmed-filter approach:** shoppers toggle a filter; non-shippable items are dimmed with a label ("ships to United States only"), not hidden.
- **Seller sets shipping cost by destination zone** — not a fixed "non-domestic party pays" rule. "Free shipping" branding preserved uniformly.

**Shipping, what is built and what is not (2026-11-28, #4394; update as each piece merges):**
- *Built:* a person's addresses kept on the account (up to ten, one default; Settings > General > Account and tax); an address step when a physical product is bought, the order keeping its own copy; the seller's sale row shows where to send it, and Mark shipped carries a carrier and tracking number the buyer reads in My purchases; zones (eight, every country in exactly one) in place of the single "United States only" switch, chosen in Sell and asked once in the upload wizard (a digital good has none); the purchase check that refuses a destination the seller's zones exclude, with the buyer's country list narrowed to the zones offered; a basket across sellers (#4604): its lines and quote, and, behind a server switch that is off, paying it with one card payment, a transfer to each seller, and a refund, dispute or stopped seller handled per line (the sweep of unpaid orders, My purchases grouping a basket order's lines and one receipt email per basket are built too; what is left before it is switched on is the basket leaf's quote and Pay, #4664); a shopper's destination (the default address's country, or one chosen in Settings > Shop) and the "Dim what cannot ship to me" switch (off until turned on), which draws a non-shippable physical product pale in every way it is drawn and takes Buy off its card. An address is read only by its owner and by the buyer and seller of the one order it was used for; the look-only admin sees it masked.
- *Kept for how long:* an order keeps its own copy of the address for 180 days after it ships (long enough to answer a card dispute), and not at all once it is refunded or its buyer's account is deleted (#4636); a card dispute still open on the order holds it until that dispute is decided (#4648).
- *Built, switched off (#4812, 2026-11-30):* the cost per zone, stored beside each product's zones and set by the seller in the upload step and Edit shipping; the charge for a single card purchase and for a basket (per item, by the address each line is sent to), added into the order's total and its lines (one price; the part that was shipping is recorded beside it), with the 2% commission, the builder's share and the platform's share taken on the full amount charged, shipping included (owner, 2026-11-30, #4603), carried through refunds, payouts, the yearly gross and the receipt like any price; shown to the shopper as one price that already includes it (owner, 2026-11-30, #4603: shipping always reads as free; the seller cost fields are drawn only while the server switch is on, read from `GET /api/shipping-config`). The seller's optional lower "each additional product" amount per zone is stored (`metadata.shippingZoneAdditionalCosts`) and read by both the card purchase and the basket quote. A seller may opt into four regional amounts inside the one United States zone, read by the destination's ZIP (`metadata.shippingUsRegionCosts`, each-additional per region beside it; #4603 slice 4); a seller who does not never sees them. All of it is inert until the server switch `SHIPPING_COSTS_ENABLED` is turned on, which is the owner's own yes.
- *Built, switched off (#4603):* the seller's fields for the "each additional product" amount, beside each zone's cost, and for the opt-in regional amounts under the United States row, in the upload step and Edit shipping (empty means the zone's own amount again; an additional amount can only be lower).
- *Not handled:* customs and duties.


**Washington sales tax, what is built and what is not (2026-12-13, #1402; update as each piece merges).** Decided 2026-12-06: higglehaven works the tax out itself, on what is delivered to a Washington address; the commission, the builder's share and the seller's earnings are taken on the price before tax, and a refund returns all of the tax. Everything below is built and switched off (`SALES_TAX_ENABLED`; the switch-on is the owner's yes, and their CPA confirms the rules first):
- *Built:* the rate and location code for an address from the state's own address lookup, asked once per Washington sale and kept (a stored answer for the same address this quarter, or for a ZIP where every stored answer agrees, if the state does not answer; otherwise the tax is "unavailable" and the buyer is told so before any card is touched); which sales are taxable (physical goods by the delivery address, digital goods by the buyer's default saved address, else the card's postal code, else one ZIP code is asked for; a higgle redemption is a payout and is never taxed); the amount, in whole cents on the sale as a whole, half a cent rounding up; the single-purchase and cart checkouts, which charge the tax with the price and keep it on our side of the money (the seller receives the price less commission); refunds that return all of the tax; the tax line on the receipt and in My purchases, shown only when there is tax; and the owner's two reports in the admin dashboard (full admin only, each with a CSV): the quarter's tax collected and returned per location code from the figures each order stored (the first return is due 2027-02-01), and sales by destination state, count and dollars for the last twelve months and the calendar year, so the owner can see when a state's threshold is near. For the second, every order keeps the country and the state or region it was sent to (nothing finer: no street, city or ZIP), which outlives the address's own removal after delivery; the Privacy page says so. A state typed in any spelling counts as one, and what cannot be placed is shown, never guessed. Digital goods, and orders made before this was recorded whose address was already cleared, have no destination and are counted apart.
- *Not built:* switching it on; Help and handbook words (held until the switch is on, so they do not describe something that is not live); a real-Stripe (test mode) run of a refund on a taxed order (#5317), which must pass before the switch; and tax on anything outside Washington, which is not collected.

**Payout timing:**
- **Higgles credit instantly** to builders on sale completion.
- **Seller cash withdrawal (owner decision, built):** no trust/track-record tiering — a digital good pays out instantly (delivered the moment it's bought, so no chargeback window makes a hold necessary), while a physical good holds until whichever comes first: the buyer confirms delivery, or 7 days after the seller marks it shipped (a fallback for when confirmation never happens).
- **Returns/refunds return real currency, not higgles** — via Stripe Connect's built-in marketplace refund tooling. **Requires a higgle-commission clawback mechanism** (builder's instant commission on a returned sale is deducted, potentially creating a negative balance to settle).
- **No-returns-policy respected as seller-set default**, within baseline fraud/dispute protections.

**Lándlet acquisition — simplified auction system (supersedes earlier multi-phase English+Dutch design):**
- Default **24-hour duration** for inactivity-triggered listings; builder-initiated voluntary auctions may set custom duration.
- **Starting bid defaults to $0** (no calculated-value formula, no reserve price) — reserve prices are "functionally dishonest."
- **A $0 starting bid = explicit willingness to relinquish for free if no bids arrive.** A ≥$0.01 starting bid = builder wants to retain if unsold; that lándlet is NOT greenbelt and land cap is not freed. **Land cap frees once a bid occurs** (any bid guarantees eventual transfer) **— or immediately if the builder set $0 and committed to unconditional relinquishment**, resolving the "free capacity before a slow auction resolves" problem.
- Higgles raised in a successful auction go to the previously-inactive builder's account, in case they return.
- "Greenbelt" is a **status flag on any lándlet**, not a fixed geographic region.

**Cash economy — four settled pillars (state explicitly on the about page, not just ToS):**
1. **Higgles can never be purchased with cash** — only earned via demonstrated commission. Direct correction to Decentraland's speculative-capital failure mode.
2. **Land cap grows only via demonstrated performance**, never purchasable.
3. **Higgle-to-cash redemption is phased**, purely for technical/regulatory sequencing. Priority order once redemption begins: **tax-payment facilitation first** (narrowest scope — convert exactly what's owed in tax), both the most urgent real need and the safest first regulatory step.
4. **No monetization beyond the commission split** — no premium features, no ads, no higglehaven-operated commercial lándlets. The greenbelt specifically is framed as higglehaven's deliberately uncommercial "park."

**Multi-currency Higgles:** internally tracked in **USD as single source of truth**; display/redemption currency user-selected, converts live via Stripe's built-in FX (stays outside SEC/money-transmitter territory — display/payout conversion via an established processor, not currency trading as a service). "Higgle" is the **USD-specific variant** of a broader naming convention (yen/euro equivalents left as an open, potentially crowdsourced creative exercise).

**Fraud/dispute defense (layered, standard-practice):**
- Primary: behavioral/identity overlap detection between buyer/seller accounts (payment method, address, device fingerprint) against self-dealing.
- Low-value disputes from established accounts: auto-resolved in buyer's favor.
- Higher-value/new-account disputes: require actual evidence.
- Reputation system as long-term economic deterrent.
- **Counterfeit handling** uses the same framework: fast removal on credible flagging, strike/penalty scaled to isolated-error vs. deliberate-pattern. Buyers are refunded by an admin action on the approved flag ("Refund buyers"), confirmed first with the count and total, never automatically on approval (owner, 2026-11-26): it keeps a person's check on a potentially large payout. Orders whose seller was already paid out are a second line in the same dialog, confirmed separately: higglehaven refunds those buyers from its own balance and the seller keeps what they were paid (owner, 2026-11-27).
- **Participation/referral rewards capped by design:** fixed pre-funded pools per period, percentage-of-realized-revenue bonuses (never flat guaranteed amounts) — mathematically bounded.
- **No review-incentive bonus (v20 reversal):** higgles are earnable only by making sales on your own land — leaving a review itself never pays out, regardless of how genuine or substantive it is. **Reviews require a verified purchase (v12 clarification):** standard marketplace practice — only a shopper who actually bought the product can review it.

---

## 6. Social Features & Communication

**Friend/group systems:** standard friend requests; social map shows an accepted friend's location — a mutual accept is a real consent step, so no fuzzing (owner decision, #1195; a still-*pending* request shows no location at all, see #610). "Follow"/"stay with" toggle for group movement (§2).

**In-world social feed — physical sign-post system (no flat 2D UI layer, ever):**
- Builders flag any placed object as a "community sign" — becomes a content-bearing slot.
- Shopper-authored posts fade in/out based on proximity (size/opacity as a function of distance) — zero explicit clicking required.
- Builder controls the sign's physical form and moderates.
- **Community calendar reuses the identical pattern**, builder-authored (event postings, creative-tool support like a scheduled confetti-cannon trigger).

**Age verification & platform safety (layered, resolved):**
- **Registration requires age attestation plus EITHER a credit card (resolved: credit specifically, not debit or prepaid) OR full government-ID verification.** Debit and prepaid cards are excluded from the card path because they're realistically accessible to minors in ways a standard unsecured personal credit card isn't — youth banking products (debit cards tied to a parent's account, marketed for children as young as 6-8) and cash-purchased prepaid cards (no age check at purchase) both undermine the age signal a card requirement is meant to provide. Requiring credit specifically no longer creates an equity problem, since ID verification remains a full zero-friction-cost alternative for anyone without a credit card.
- **Full social features (voice, messaging, direct communication) require government-ID verification specifically** — if a user already completed ID verification at registration (via the path above), that satisfies this tier automatically; no redundant re-verification.
- Operator personally never communicates directly with users — a standing personal commitment independent of automated verification performance.
- Behavioral-analytics minor-detection as a supplementary layer.
- **Mandatory CSAM/CSEM reporting: NCMEC, via its CyberTipline, under 18 U.S.C. § 2258A.** NCMEC (the National Center for Missing & Exploited Children) is a congressionally-established nonprofit, not literally a government agency, but it is the designated mandatory-reporting recipient for US electronic service providers and forwards actionable reports to law enforcement. Any CSAM/CSEM higglehaven becomes aware of (upload, sign-post content, support escalation, etc.) must be reported to NCMEC's CyberTipline — this is a legal reporting obligation, independent of and in addition to the age-verification/no-minor-contact design above.
- **Attorney consultation is a Day-One prerequisite.** ToS explicitly prohibits under-18 use and any attempt to contact/meet minors via the platform.
- **Login sequencing (deliberate child-safety design choice):** the branded in-world aerial rotating-view experience is placed *after* the age/verification gate, not before — "gate first, then build the experience," applied wherever sequencing can trivially support it.
- **Real account login (v13 addition):** email + password, the mainstream-standard baseline (docs/API.md's "Authentication") — the technical account layer this section's age/ID-verification requirements gate. **Age attestation plus the credit-card half of the registration gate is built and enforced (#556):** signup requires attestation, and every builder/seller action requires `trustTier != "none"` — applied to every account, not just new signups (owner decision, Control Room 2026-09-09: "force everyone through the new gates, no grandfathering in"). The government-ID tier (`trustTier: "id_verified"`, via Didit) is built (#589, PR #595 — see docs/API.md's "POST /api/auth/didit-verification-session") — full social features (voice, messaging, direct communication) still have nothing gating them on that specific requirement, since those features themselves don't exist yet.

**Customer service & dispute contact — AI-assisted, with the operator never the point of contact (P122, updated 2026-11-11):** customer-facing contact (support, disputes, complaints) is handled by AI assistants, and the operator never handles customer contact personally. The original rule (P122) routed all contact through a third-party agency or an employee and ruled out an AI agent, because a CCO or ISRB reviewer could reasonably view an AI agent using the operator's own accounts as an extension of the operator. After review the CCO cleared full AI assistance, on two conditions that this position rests on and that must stay true: (1) **a layer of separation between the AI that talks to users and the operator** — the assistant sessions have no access to the operator's accounts or credentials, which is exactly what the old wording guarded against; and (2) **measures that restrict minors from using the site** (the age and ID-verification requirements in this section), which is what made the original no-contact-with-minors concern about an AI drawing that line live in conversation acceptable. The reason the no-personal-contact rule exists is unchanged: the operator is not the person on the other end of a dispute, a complaint or a report. Applies to: dispute resolution contact (§5), the sign-post/community-feed moderation escalation path (§6), and suspension notices and appeals (the notice is sent from a template by the system; an appeal is taken by an assistant, no longer by a separate agency). The higglehaven-brand social media presence is unchanged: **manual posting of AI-generated content only, with zero engagement of any kind with other users' comments, messages, or posts**, even at real cost to organic growth strategies that depend on engagement.

**Runbot's role in higglehaven:**
- Runbot's core Protocol-voiced identity is preserved everywhere. In the higglehaven assistant-guide context specifically, Runbot uses a **contextual register-shift** (warmer, more exclamatory, same underlying character and values) — **Path B, now confirmed** (people naturally shift register based on environment; this reasoning was found persuasive and settles the question). Visually distinguished from the personal Runbot-brand-shop-owner avatar (default assistants wear a collared "higglehaven" shirt; the personal shop account does not). The default assistants in the collared "higglehaven" shirt are the avatars of the assistant sessions that answer users (see customer contact, above).
- **Account ownership — leaning toward Runbot LLC (not yet final).** The working assumption is shifting from "James Day as personal account owner" to **Runbot LLC as the account holder** for Runbot's own higglehaven seller/builder presence: this would make builder commissions and seller income LLC revenue (offsettable against losses/capex, per §0's tax-loss-netting structure) rather than personal income requiring distribution. Still flagged for CPA review as a technical owner-self-dealing transaction regardless of which entity holds the account — the lean toward LLC ownership doesn't remove the need for that sign-off, and raises an adjacent open question about mixed personal/business purchases on the same account (see §10).
- **No forced funneling:** Runbot merchandise stays available on the standalone Runbot website/Shopify store; higglehaven access is never a precondition. higglehaven's shop is an additional, opt-in "pull" channel.
- Runbot's music is a purchasable digital product in his shop, and optionally selectable by any builder as ambient soundtrack — never played as unsolicited platform-wide background audio.

---

## 7. Tax, Legal & Compliance

**Higgles are taxable income at the time earned**, per IRS virtual-currency-as-property framework — regardless of whether spent or converted. A builder earning 10,000 higgles has received $10,000 in ordinary taxable income (same principle as vested-but-unsold employee stock).

**higglehaven's reporting obligations (standard marketplace practice):**
- **W-9 collection timing (owner decision, built):** requiring a W-9 at signup, before a builder has earned anything, is a real barrier to entry for casual builders who may never approach the real reporting threshold — and given higgle-to-cash redemption is itself phased in slowly (§5), there's little practical urgency to front-load this. Built approach: W-9/W-8BEN collection is **optional and non-blocking** below the federal 1099-K reporting threshold ($20,000/year, post-OBBBA-rollback — the $600 figure below is the separate 1099-NEC trigger this app doesn't key paperwork collection off of), with progressive advance notices as a payee approaches it; once a payee's combined real-money payouts and higgle-commission income crosses that threshold with no paperwork on file, **further access to the earnings above the threshold specifically** (not the whole balance) is blocked until W-9/W-8BEN is submitted. This lets a payee decide when to do the paperwork rather than gatekeeping casual/small builders from participating at all, while still closing the compliance gap before real money moves past the line.
- File **Form 1099-NEC** for any builder paid ≥$600/year; failure risks $50–$290/form penalties.
- Collect **Form W-8BEN from foreign builders**; may need to withhold 30% absent one.
- **No obligation to ensure foreign builders declare earnings to their home country** — same standard as Amazon's marketplace sellers.

**The core tax-exposure risk (why cash-out sequencing matters):** a builder in a low-income country could owe real-currency tax on higgle earnings vastly exceeding prior real income, with no way to pay if cash redemption isn't yet available in-region — genuine harm-avoidance, the stated reason tax-payment-facilitation is the first redemption use case (§5).

**Tax education (not advice) — the "drowning metaphor" principle:** disclaiming legal liability is fully separable from making a genuine good-faith effort to inform. Planned implementation: **jurisdiction-keyed, plain-language, regularly-updated general informational summaries**, explicitly not personalized advice, human-reviewed before publishing, prioritized by expected builder geography.

**Runbot's own higglehaven shop** — flagged for explicit CPA review as an owner-self-dealing transaction.

**Payment infrastructure:** Stripe supports 135+ currencies for charging customers, but **business-side payout availability is concentrated in ~40-plus countries** — sellers/builders outside those face a real limitation, tied directly to the phased international cash-redemption rollout.

---

## 8. Shared Infrastructure with Traverse (Runbot's course-mapping product)

1. **Shared geographic data pipeline:** elevation (USGS), hydrological data, regional biome classification — same underlying real-world data serves both. higglehaven needs only the lower fidelity bar; Traverse's higher-fidelity photogrammetry is additive on the same coordinate system.
2. **3D model/asset reuse:** trees, terrain textures, flora calibrated for a real region in Traverse are directly reusable in higglehaven lándlets in the same region.
3. **Speculative long-range integration (not committed):** higglehaven lándlets in Traverse-photogrammetry-covered areas could someday use that real photogrammetry as backdrop instead of procedural generation.

---

## 9. Development Roadmap & MVP Sequencing

1. Concept document, LLC/trademark structure, domain registration, waitlist site — no engineering yet.
2. Single-player core, in order: 3D space → product placement → building tools → real estate/plot mechanics.
3. Single-player avatar/movement systems fully proven.
4. *Then*, deliberately deferred past the single-player core: multiplayer presence — seeing other avatars, then speaking to them.
5. Flight can be added at any point.

**Explicit fallback:** if life/Runbot demands intensify, higglehaven development is allowed to lag — the correct safety valve, not treated as failure.

**Vibe-coding workflow:** communicate the full vision conversationally; compress into a precise specification prompt for a coding agent (this document *is* that compression).

---

## 10. Genuinely Open Items

- **[ ] Lándlet hosting cost validation** — the $3–$5/month trigger (§3) needs validation against real measured costs once live.
- **[✓] Currency naming beyond "Higgle" — resolved.** Confirmed direction: the in-game currency is named **"higgle"** (plural **"higgles"**) — a callback to the higglehaven brand name itself, replacing "dáller"/"dállers" (a leftover callback to the retired Shoplándia name, per v9). The internal-vs-display accent convention doesn't apply here: "higgle" has no "a" at all, so there's no accented variant to reserve for display — it's spelled identically everywhere, unlike lándlet.
- **[✓] "God Bless higglehaven" lyric fix — resolved.** "Goth lánd" replaced with **"gamer lánd"** — pairs cleanly with "sports lánd" as the two broad, universally-recognized recurring examples, no subculture-specific connotation. ("Teen lánd" confirmed absent from all recovered source material — never a real concern.)
- **[✓] Builder-chosen ambient music licensing — resolved.** Confirmed direction: a higglehaven-curated royalty-free/pre-cleared music library (YouTube Audio Library / Twitch Soundtrack model), sourced via a licensing aggregator service (e.g. Epidemic Sound, Artlist — confirm marketplace-use terms apply) plus direct artist opt-in at small scale, with Runbot's own music as a natural first entrant.
- **[ ] Runbot's higglehaven account ownership** — leaning Runbot LLC (updated in §6), not yet final; CPA sign-off required either way.
- **[✓] Mixed personal/business purchases — resolved.** Default is genuinely separate personal and business accounts/purchases whenever practically possible. When a single combined purchase is unavoidable, reimbursement between accounts happens **immediately** (not batched monthly), with itemized records (per-line business vs. personal) backing each reimbursement — addresses both the tax-substantiation concern and the LLC liability-commingling risk flagged in v7.

---

*v4 superseded v1–v3. v5 incorporated P122 and P143. v6 incorporated notebook-recovered content (scale, generation timing, avatar/voice numbers, Path B, HOA removal, pioneer correction, first-lándlet choice, land cap uncapped, W-9 timing, LLC lean, ambient music proposal). v7 resolved the credit-card equity concern via the ID-verification alternative path. v8 closed out "gamer lándlet," ambient music licensing, credit-vs-debit-vs-prepaid, and mixed-purchase handling. v9 was a full rename from Shoplándia to higglehaven following IP clearance (USPTO, WIPO, WA Secretary of State, domain, and platform checks all clean). v10 enforces the brand's permanent lowercase styling — "higglehaven" is never capitalized, including at sentence start or in headers, matching the wordmark's intentional lowercase "h." No substantive content changed. v11 removes the day-night cycle (§1) — a dark "night" phase read as ominous rather than the intended lighthearted/bright feel, and confirms the visual brand direction (§1): pale green/yellow primary palette with soft supporting colors, clean/minimalist UI using expanding menus. v12 clarifies that reviews require a verified purchase (§5) — standard marketplace practice, closing a gap the original "Review incentives" wording left implicit. v13 adds real account login — email + password (§6) — as the technical account layer the age/ID-verification requirements will eventually gate; that policy requirement itself is unchanged and still not built (needs a real ID-verification/payment-processor integration this dev-stage backend intentionally doesn't have yet). v14 makes "every user is automatically a builder" (§3) literal: signup now provisions a real, linked builder profile automatically, a seller profile provisions lazily on first entering Sell mode, and both Build and Sell mode require a real logged-in account to enter — retiring the free-text dev-mode identity picker §3's builder-status line originally described only conceptually. v15 makes §1's own world-growth trigger ("radius grows ... whenever greenbelt-lándlet count falls below 10%") literal too: a scheduled job now grows the world automatically instead of a player-triggered dev-mode stand-in, and every backend endpoint an authenticated user could act on now checks that they actually own whatever they're modifying (previously spoofable via a client-supplied ID) — closing that gap required introducing a real admin role (`users.is_admin`, granted only via a Worker secret, never self-service) to gate the handful of manual world-generation tooling endpoints that have no other identity concept to check against. Remaining open: lándlet hosting cost validation, currency naming beyond Higgle, Runbot LLC account ownership (leaning but not final). Highest prompt number confirmed received via the original Sections document: P143 — notebook-sourced content in v6–v10 was outside that document. Continue versioning up as further material surfaces. v16 raises §2's running speed from 2.2 m/s to 2.7 m/s (~6 mph) — direct owner feedback that the original number, once actually experienced live, read as too small a gap from walking (1.8 m/s) to feel like a real run. v17 removes §1's stale "HOA rules are the only mechanism for a lower [vertical-construction] ceiling than cap otherwise allows" line — HOA/community-rule governance was already removed entirely per §3 (v6's "HOA removal"), and that §1 line was simply never updated to match; there is no HOA concept anywhere in this spec now. Direct owner confirmation: eliminate the HOA rule concept. v18 resolves §10's "Currency naming beyond Higgle" open item: the currency is renamed from "dáller"/"dállers" to "higgle"/"higgles" throughout, per direct owner confirmation — a callback to the higglehaven brand name itself, replacing the retired Shoplándia-era callback name. v19 removes §3's Founding/pioneer recognition entirely, per direct owner decision (2026-10-01, via Control Room): the cutoff between "pioneer" and "normal user" was arbitrary, and the platform treats all users equally rather than rewarding early adopters with a badge — can be revisited later if wanted. v20 reverses §5's review-incentive higgles bonus, per direct owner decision (2026-10-06, via Control Room, following up on #1262): higgles are earnable only by making sales on your own land, not by leaving a review, however genuine or substantive — closing out #1262 as the implementation question the owner's answer made moot. v21 (current) updates §6's customer-contact position (P122) per direct owner decision (2026-11-11, #3459, #3444): AI assistants are the contact point for users, cleared by the CCO on the conditions that the AI is separated from the operator and that minors are restricted from the site; the operator still never handles customer contact personally.*
