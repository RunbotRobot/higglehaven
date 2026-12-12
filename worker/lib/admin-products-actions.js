// #5287 (slices 2 and 3): Remove and Give to a seller, from the admin dashboard's Products table. For products no account owns (so nobody can sign in and
// delete them), and the owner's own tap behind an in-app confirmation: "Clean-up of live data is done by the owner's own tap in
// the admin dashboard, through a tool built for it; no session does it by hand."
//
// What one removal does, per product, in this order:
//   1. every placed copy is taken off its lándlet the way a closed seller's are (snapshotted as permanent, listed under the
//      builder's Removed products), and each affected builder is told once, however many products and copies;
//   2. the product itself is DELETED when nothing at all points at it (no order, owned avatar or animation, saved layout, published
//      version, backup, archived version); otherwise it is DELISTED, so every one of those keeps naming it (#3279, #3776). A delete the
//      database refuses for any other reason falls back to delisting, never to an error that leaves it half done;
//   3. one admin-log row per product, written in the same batch as the change.
// Uploaded model files are not touched here: a deleted product leaves them unreferenced and the scheduled upload cleanup (#848)
// reclaims them. Full admin only: a look-only admin is refused by requireAdmin like every other write.
import { json, HttpError } from './http.js';
import { requireAdmin } from './auth.js';
import { readJson } from './validation.js';
import { adminActionLogStatement } from './admin-log.js';
import { fireNotification } from './notifications.js';
import { removePlacedInstancesOfTemplates } from './account-moderation.js';
import { farPlacementCentersForTemplates, invalidateFarPlacementCenters } from './far-placements.js';

export const ADMIN_PRODUCTS_REMOVE_MAX = 50;

const REFERENCE_TABLES = [
  'owned_avatars', 'owned_animations', 'purchases', 'saved_layout_instances', 'version_instances',
  'placed_instance_backups', 'archived_version_instances',
];

// The ids among `templateIds` that something other than a live placed copy still points at.
async function referencedTemplateIds(db, templateIds) {
  const placeholders = templateIds.map(() => '?').join(', ');
  const found = new Set();
  for (const table of REFERENCE_TABLES) {
    const { results } = await db.prepare(`SELECT DISTINCT template_id FROM ${table} WHERE template_id IN (${placeholders})`).bind(...templateIds).all();
    for (const row of results) found.add(row.template_id);
  }
  return found;
}

function builderNotice(names) {
  const unique = [...new Set(names)];
  const shown = unique.slice(0, 3).map((name) => `"${name}"`).join(', ');
  const more = unique.length > 3 ? ` and ${unique.length - 3} more` : '';
  const one = names.length === 1;
  return `${shown}${more} ${unique.length === 1 ? 'was' : 'were'} removed from higglehaven, so ${one ? 'it was' : 'they were'} taken off your lándlet and will not be coming back. `
    + `${one ? 'It stays' : 'They stay'} listed under Removed products so you can see what used to be there. Clear ${one ? 'it' : 'them'} whenever you like to free up the spot.`;
}

export async function handleAdminProductsRemove(request, db) {
  const admin = await requireAdmin(request, db);
  const body = await readJson(request);
  const ids = Array.isArray(body?.templateIds) ? [...new Set(body.templateIds.filter((id) => typeof id === 'string' && id))] : [];
  if (ids.length === 0) throw new HttpError('Choose at least one product to remove.', 400);
  if (ids.length > ADMIN_PRODUCTS_REMOVE_MAX) throw new HttpError(`Remove at most ${ADMIN_PRODUCTS_REMOVE_MAX} products at a time.`, 400);

  const placeholders = ids.map(() => '?').join(', ');
  const { results: rows } = await db.prepare(
    `SELECT template_id, name, seller_id, delisted_at FROM catalog_templates WHERE template_id IN (${placeholders})`,
  ).bind(...ids).all();
  const byId = new Map(rows.map((row) => [row.template_id, row]));
  const results = [];
  const toRemove = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) results.push({ templateId: id, outcome: 'not_found' });
    else toRemove.push(row);
  }
  const removeIds = toRemove.map((row) => row.template_id);
  // The answer follows the order the products were sent in, whatever order the work was done in.
  const inSentOrder = () => results.sort((a, b) => ids.indexOf(a.templateId) - ids.indexOf(b.templateId));
  if (removeIds.length === 0) return json({ removed: inSentOrder(), buildersNotified: 0 });

  // Counts for the log and the answer, read before the copies are taken off.
  const { results: counts } = await db.prepare(`
    SELECT template_id, COUNT(*) AS copies, COUNT(DISTINCT landlet_id) AS landlets FROM placed_instances
    WHERE template_id IN (${removeIds.map(() => '?').join(', ')}) GROUP BY template_id
  `).bind(...removeIds).all();
  const countsBy = new Map(counts.map((row) => [row.template_id, row]));

  const farCenters = await farPlacementCentersForTemplates(db, removeIds);
  const { namesByBuilder } = await removePlacedInstancesOfTemplates(db, removeIds);
  const referenced = await referencedTemplateIds(db, removeIds);

  for (const row of toRemove) {
    const id = row.template_id;
    const placed = countsBy.get(id);
    let outcome = row.delisted_at && referenced.has(id) ? 'already_delisted' : null;
    if (!outcome && !referenced.has(id)) {
      try {
        await db.batch([db.prepare('DELETE FROM catalog_templates WHERE template_id = ?').bind(id)]);
        outcome = 'deleted';
      } catch (error) {
        console.warn('admin product remove: delete refused, delisting instead', id, error?.message);
      }
    }
    if (!outcome) {
      await db.prepare("UPDATE catalog_templates SET delisted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE template_id = ? AND delisted_at IS NULL").bind(id).run();
      outcome = 'delisted';
    }
    await adminActionLogStatement(db, admin.user_id, 'admin_remove_product', 'catalog_template', id, {
      name: row.name, sellerId: row.seller_id ?? null, outcome, copiesRemoved: placed?.copies ?? 0, landletsAffected: placed?.landlets ?? 0,
    }).run();
    results.push({ templateId: id, name: row.name, outcome, copiesRemoved: placed?.copies ?? 0, landletsAffected: placed?.landlets ?? 0 });
  }
  await invalidateFarPlacementCenters(farCenters);

  for (const [builderId, names] of namesByBuilder) await fireNotification(db, builderId, builderNotice(names));
  return json({ removed: inSentOrder(), buildersNotified: namesByBuilder.size });
}

// Give to a seller (slice 3): set one product's seller to a named seller account, so a product nobody owns (the built-ins, or an
// upload made before its maker had a seller profile) can be priced, sold and edited by that person. The owner names the seller by
// username, the way a person is named everywhere else. Placed copies do not change (they point at the product, not at its seller),
// past orders keep the seller they were made with, and `products.original_seller_id` (who first made it) is left as the record of
// provenance. One admin-log row, in the same batch as the change.
// `clearTestMark: true` (the page offers it for a product carrying the testing mark, ticked by default) also clears `is_test_model`
// on the product and on its parent record, in the same batch: the mark is what stops a product being bought (the purchase and cart
// routes), what puts "not for sale" on its card and "Testing Model" on its name in Build, and what every new copy of the product
// inherits; it gates nothing else, so a product given to a seller to be sold has it cleared (#5287).
export async function handleAdminProductsGive(request, db) {
  const admin = await requireAdmin(request, db);
  const body = await readJson(request);
  const templateId = typeof body?.templateId === 'string' ? body.templateId : '';
  const username = typeof body?.sellerUsername === 'string' ? body.sellerUsername.trim() : '';
  if (!templateId) throw new HttpError('Choose the product to give.', 400);
  if (!username) throw new HttpError('Name the seller by username.', 400);
  const template = await db.prepare('SELECT template_id, name, seller_id, delisted_at, is_test_model, product_id FROM catalog_templates WHERE template_id = ?').bind(templateId).first();
  if (!template) throw new HttpError('That product is not in the catalog.', 404);
  if (template.delisted_at) throw new HttpError('That product has been removed, so it cannot be given to a seller.', 409);
  const seller = await db.prepare(`
    SELECT s.seller_id, s.user_id, u.username FROM sellers s JOIN users u ON u.user_id = s.user_id
    WHERE lower(u.username) = lower(?) AND u.deleted_at IS NULL
  `).bind(username).first();
  if (!seller) {
    const account = await db.prepare('SELECT 1 AS x FROM users WHERE lower(username) = lower(?) AND deleted_at IS NULL').bind(username).first();
    throw new HttpError(account
      ? `${username} has no seller profile yet. It is made when they first open Sell, so ask them to do that, then try again.`
      : `No account is named ${username}.`, 404);
  }
  const suspended = await db.prepare('SELECT 1 AS x FROM account_suspensions WHERE user_id = ? AND lifted_at IS NULL AND escalated_at IS NULL').bind(seller.user_id).first();
  if (suspended) throw new HttpError(`${seller.username} is suspended, so a product cannot be given to them now.`, 409);
  const clearTestMark = body?.clearTestMark === true && !!template.is_test_model;
  if (template.seller_id === seller.seller_id && !clearTestMark) return json({ templateId, name: template.name, outcome: 'unchanged', sellerUsername: seller.username });
  const statements = [];
  if (template.seller_id !== seller.seller_id) {
    statements.push(db.prepare("UPDATE catalog_templates SET seller_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE template_id = ?").bind(seller.seller_id, templateId));
  }
  if (clearTestMark) {
    statements.push(db.prepare("UPDATE catalog_templates SET is_test_model = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE template_id = ?").bind(templateId));
    if (template.product_id) statements.push(db.prepare('UPDATE products SET is_test_model = 0 WHERE product_id = ?').bind(template.product_id));
  }
  statements.push(adminActionLogStatement(db, admin.user_id, 'admin_give_product', 'catalog_template', templateId, {
    name: template.name, fromSellerId: template.seller_id ?? null, toSellerId: seller.seller_id, toUsername: seller.username, clearedTestMark: clearTestMark,
  }));
  await db.batch(statements);
  return json({ templateId, name: template.name, outcome: 'given', sellerUsername: seller.username, clearedTestMark: clearTestMark });
}
