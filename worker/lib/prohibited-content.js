import { HttpError } from './http.js';

// #921: the baseline prohibited-content check, shared by catalog templates
// (worker/lib/catalog.js) and bundle names (worker/lib/auctions.js) so the
// phrase list can never drift between the two community-visible surfaces.
// Baseline prohibited-content policy (docs/SPEC.md §4: "Prohibited
// categories (baseline, eBay/Etsy-referenced): weapons capable of serious
// harm, controlled substances/paraphernalia, adult content,
// counterfeit/unauthorized trademarked goods, live animals."). A plain
// phrase blocklist checked against name/category/subcategory — not real
// content moderation (no image/AI review exists anywhere in this dev-mode
// backend), just the same "honest simplest form" baseline this project
// applies elsewhere. Deliberately phrase-based rather than single loose
// words ("firearm," not "gun" alone) to keep false positives low against a
// catalog that's mostly ordinary placeholder/furniture names.
// #6030: the categories in the words a seller reads (public/terms.html "Products that may not be sold", pinned to this list by
// worker/legal-pages.test.js), each with the phrases the check looks for. One list, so the page and the code cannot drift.
export const PROHIBITED_CATEGORIES = [
  { label: 'Weapons capable of serious harm', phrases: ['firearm', 'handgun', 'assault rifle', 'ammunition', 'explosive device'] },
  { label: 'Controlled substances and drug paraphernalia', phrases: ['illegal drug', 'narcotic', 'drug paraphernalia', 'cocaine', 'heroin', 'methamphetamine'] },
  { label: 'Adult content', phrases: ['adult content', 'pornographic', 'explicit sexual content'] },
  { label: 'Counterfeit goods and trademarked goods sold without permission', phrases: ['counterfeit', 'knockoff replica'] },
  { label: 'Live animals', phrases: ['live animal', 'live pet sale'] },
];
const PROHIBITED_CONTENT_PHRASES = PROHIBITED_CATEGORIES.flatMap((category) => category.phrases);

export function assertNotProhibitedContent(template, noun = 'listing') {
  // #5258: what a seller wrote about the product is part of the listing, so the same phrases apply to it.
  const specs = Array.isArray(template.metadata?.specs) ? template.metadata.specs.map((row) => `${row?.label} ${row?.value}`) : [];
  const haystack = [template.name, template.category, template.subcategory, template.metadata?.description, ...specs]
    .filter((part) => typeof part === 'string' && part).join(' ').toLowerCase();
  const match = PROHIBITED_CONTENT_PHRASES.find((phrase) => haystack.includes(phrase));
  if (match) {
    throw new HttpError(`This ${noun} appears to violate higglehaven's prohibited-categories policy (matched "${match}")`, 400);
  }
}
