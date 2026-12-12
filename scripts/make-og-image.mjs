// #5319: the picture a link to higglehaven.com shows (public/og-image.jpg, 1200 x 630). A real still of the world with no
// interface in it, taken from the arrival view as a fleet account with scripts/live-site.mjs (desktop size, `idle wait:4000
// shot:arrival`), cropped clear of the bud and the "Go to last location" note, with the wordmark small in the lower left.
// Usage: node scripts/make-og-image.mjs <still.png>      (the still is 1280 x 800)
import sharp from 'sharp';
import fs from 'node:fs';

const source = process.argv[2];
if (!source) { console.error('usage: node scripts/make-og-image.mjs <1280x800 still.png>'); process.exit(1); }
const wordmarkHeight = 64;
const pad = 14;
const wordmark = await sharp('public/wordmark.png').resize({ height: wordmarkHeight }).png().toBuffer();
const { width: wordmarkWidth } = await sharp(wordmark).metadata();
const panelWidth = wordmarkWidth + 2 * pad;
const panelHeight = wordmarkHeight + 2 * pad;
const panel = await sharp({ create: { width: panelWidth, height: panelHeight, channels: 4, background: { r: 238, g: 244, b: 224, alpha: 0.84 } } }).png().toBuffer();
const output = await sharp(source)
  .extract({ left: 40, top: 110, width: 1200, height: 630 })
  .composite([
    { input: panel, left: 28, top: 630 - 28 - panelHeight },
    { input: wordmark, left: 28 + pad, top: 630 - 28 - panelHeight + pad },
  ])
  .jpeg({ quality: 84, mozjpeg: true })
  .toBuffer();
fs.writeFileSync('public/og-image.jpg', output);
console.log(`public/og-image.jpg: ${output.length} bytes`);
