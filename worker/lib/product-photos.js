// #5286 slice 1: a product's photos, kept by the seller for shoppers to see beside the generated model. Routes (all under
// /api/catalog/:templateId/photos, dispatched from handleCatalog):
//   GET    list, in the seller's order; the same visibility as the product itself (a product the viewer cannot see is a 404)
//   POST   add one (JSON {imageDataUrl}); owner only; at most MAX_PRODUCT_PHOTOS, each at most MAX_PHOTO_BYTES
//   DELETE /:photoId  remove one; owner only
//   PUT    set the order (JSON {order:[photoId,...]}, every current photo exactly once); owner only
import { json, HttpError } from './http.js';
import { readJson } from './validation.js';
import { checkRateLimit } from './rate-limit.js';
import { currentUser } from './auth.js';
import { onSaleCondition } from './payouts-to-charge.js';
import { getStorageUsage, reserveStorageBudget, formatBytes } from './storage.js';
import { bytesToHex } from './crypto.js';

export const MAX_PRODUCT_PHOTOS = 8;
// The client resizes to about 1280 px on the long side as a JPEG, which is far under this; the cap bounds a hand-made request.
export const MAX_PHOTO_BYTES = 600 * 1024;
const PHOTO_RATE_LIMIT_MAX = 40;
const IMAGE_TYPES = {
  'image/jpeg': { ext: 'jpg', matches: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { ext: 'png', matches: (b) => b.length > 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v) },
  'image/webp': { ext: 'webp', matches: (b) => b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP' },
};

function photoFromRow(row) {
  return { photoId: row.photo_id, imageUrl: row.image_url, position: row.position };
}

// Decodes a data URL and checks the real signature against the claimed type, the same posture as the thumbnail and .glb checks.
export function decodePhotoDataUrl(dataUrl) {
  const match = typeof dataUrl === 'string' ? /^data:(image\/(?:jpeg|png|webp));base64,/.exec(dataUrl) : null;
  if (!match) throw new HttpError('The photo must be a JPEG, PNG or WebP image.', 400);
  let binary;
  try {
    binary = atob(dataUrl.slice(match[0].length));
  } catch {
    throw new HttpError('The photo is not valid base64.', 400);
  }
  if (binary.length > MAX_PHOTO_BYTES) {
    throw new HttpError(`The photo is ${formatBytes(binary.length)}, over the ${formatBytes(MAX_PHOTO_BYTES)} limit.`, 413);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const type = IMAGE_TYPES[match[1]];
  if (!type.matches(bytes)) throw new HttpError('The file is not a valid image of the type it says.', 400);
  return { bytes, contentType: match[1], ext: type.ext };
}

async function ownerOr(request, db, templateId, sessionSeller) {
  const row = await db.prepare('SELECT seller_id FROM catalog_templates WHERE template_id = ?').bind(templateId).first();
  if (!row) throw new HttpError('Catalog template not found', 404);
  if (!row.seller_id || row.seller_id !== sessionSeller.seller_id) throw new HttpError('Not your catalog template', 403);
}

export async function handleProductPhotos(request, db, route, models, env, { requireSessionSeller }) {
  const templateId = route[1];
  const photoId = route[3];

  if (request.method === 'GET' && route.length === 3) {
    const viewer = await currentUser(request, db);
    const onSale = onSaleCondition(env, viewer?.user_id ?? null);
    // #5286: the same "not actively for sale is not visible" rule the catalog list applies ("Nothing that isn't actively for sale is
    // visible to shoppers or builders"): a delisted product (#3279), a suspended seller's product (#2305) and a permanently closed
    // seller's product (#3057) have no photo list either. The files themselves are content-addressed under an unguessable hash, so
    // this list is the only way to learn where a product's photos are.
    const visible = await db.prepare(`
      SELECT template_id FROM catalog_templates
      WHERE template_id = ? AND delisted_at IS NULL${onSale ? ` AND ${onSale.sql}` : ''}
        AND NOT EXISTS (
          SELECT 1 FROM sellers
          JOIN account_suspensions ON account_suspensions.user_id = sellers.user_id
            AND account_suspensions.lifted_at IS NULL AND account_suspensions.escalated_at IS NULL
          WHERE sellers.seller_id = catalog_templates.seller_id
        )
        AND NOT EXISTS (SELECT 1 FROM closed_sellers WHERE closed_sellers.seller_id = catalog_templates.seller_id)
    `).bind(templateId, ...(onSale ? onSale.bindings : [])).first();
    if (!visible) return json({ error: 'Catalog template not found' }, 404);
    const { results } = await db.prepare('SELECT * FROM product_photos WHERE template_id = ? ORDER BY position, created_at').bind(templateId).all();
    return json({ photos: results.map(photoFromRow) });
  }

  if (request.method === 'POST' && route.length === 3) {
    const seller = await requireSessionSeller(request, db);
    await ownerOr(request, db, templateId, seller);
    await checkRateLimit(db, `product-photo:${seller.seller_id}`, PHOTO_RATE_LIMIT_MAX);
    const input = await readJson(request);
    const { bytes, contentType, ext } = decodePhotoDataUrl(input.imageDataUrl);
    const count = await db.prepare('SELECT COUNT(*) AS n FROM product_photos WHERE template_id = ?').bind(templateId).first();
    if (count.n >= MAX_PRODUCT_PHOTOS) throw new HttpError(`A product can have at most ${MAX_PRODUCT_PHOTOS} photos. Remove one to add another.`, 409);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const key = `photos/${bytesToHex(digest)}.${ext}`;
    if (!(await models.head(key))) {
      const usage = await getStorageUsage(models);
      const reservationId = await reserveStorageBudget(db, usage, bytes.byteLength, 'Photo');
      try {
        await models.put(key, bytes, { httpMetadata: { contentType } });
      } finally {
        await db.prepare('DELETE FROM model_upload_reservations WHERE reservation_id = ?').bind(reservationId).run();
      }
    }
    const id = crypto.randomUUID();
    // Position and count are read and written in one statement so two quick adds cannot both take the eighth place.
    const inserted = await db.prepare(`
      INSERT INTO product_photos (photo_id, template_id, position, image_url, size_bytes)
      SELECT ?, ?, COALESCE(MAX(position) + 1, 0), ?, ? FROM product_photos WHERE template_id = ?
      HAVING COUNT(*) < ?
    `).bind(id, templateId, `/uploads/${key}`, bytes.byteLength, templateId, MAX_PRODUCT_PHOTOS).run();
    if (inserted.meta.changes === 0) throw new HttpError(`A product can have at most ${MAX_PRODUCT_PHOTOS} photos. Remove one to add another.`, 409);
    const row = await db.prepare('SELECT * FROM product_photos WHERE photo_id = ?').bind(id).first();
    return json({ photo: photoFromRow(row) }, 201);
  }

  if (request.method === 'DELETE' && route.length === 4) {
    const seller = await requireSessionSeller(request, db);
    await ownerOr(request, db, templateId, seller);
    const removed = await db.prepare('DELETE FROM product_photos WHERE photo_id = ? AND template_id = ?').bind(photoId, templateId).run();
    if (removed.meta.changes === 0) throw new HttpError('Photo not found', 404);
    // The stored image is content-addressed and may be shared by another product's photo, so it stays in the bucket.
    return json({ deleted: true });
  }

  if (request.method === 'PUT' && route.length === 3) {
    const seller = await requireSessionSeller(request, db);
    await ownerOr(request, db, templateId, seller);
    const input = await readJson(request);
    const { results } = await db.prepare('SELECT photo_id FROM product_photos WHERE template_id = ?').bind(templateId).all();
    const have = new Set(results.map((row) => row.photo_id));
    const order = input.order;
    if (!Array.isArray(order) || order.length !== have.size || new Set(order).size !== order.length || !order.every((id) => have.has(id))) {
      throw new HttpError('The order must list each of the product\'s photos exactly once.', 400);
    }
    await db.batch(order.map((id, position) => db.prepare('UPDATE product_photos SET position = ? WHERE photo_id = ? AND template_id = ?').bind(position, id, templateId)));
    return json({ ok: true });
  }

  return json({ error: 'Not found' }, 404);
}
