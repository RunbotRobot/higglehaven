// #5576 (leaf T of #5572): the pure part of scripts/fleet-build.mjs, so the refusals can be tested without a server.
//
// The fleet's own lándlet (`central-mosaic-012`, owned by `higglehaven0`) is built on by many sessions at once, one zone each. This file
// is what keeps a zone's script inside its own lines: every id it writes starts with `fb-<zone>-`, every placement is inside the
// lándlet's outline and height range (the same checks the server makes, read from the same shared files, so a refusal here is the
// refusal the server would have made, said before anything is written), and a removal can only name that prefix.
import { footprintWithinSquare, itemInsideLandletOutline } from '../shared/landlet-outline.js';
import { landletLevelZRange } from '../shared/level-range.js';
import { instanceFootprintSize } from '../shared/standing-dimensions.js';
import { footprintScaleAtHeight } from '../worker/earthCurvature.js';

// The only lándlet this tool writes to on the live site (AGENTS.md, "The fleet has a lándlet of its own in the live world").
export const FLEET_LANDLET_ID = 'central-mosaic-012';
export const FLEET_ACCOUNT = 'higglehaven0';
// The older rule the server still applies beside the outline (worker/index.js assertInstanceXYWithinLandlet): the footprint inside a
// square of a standard lándlet's area, grown or shrunk with height. A lándlet with no usable outline is held to this alone.
const LANDLET_SIDE_M = Math.sqrt(1000);
export const BATCH_SIZE = 100; // the server's own ceiling per request
export const ZONE_PATTERN = /^[a-z0-9]{1,12}$/;
const NUMBER_FIELDS = ['x', 'y', 'z', 'rotationX', 'rotationY', 'rotationZ'];

export class FleetBuildError extends Error {}

export function idPrefix(zone) {
  if (typeof zone !== 'string' || !ZONE_PATTERN.test(zone)) {
    throw new FleetBuildError(`zone "${zone}" is not a zone name: use 1 to 12 lower-case letters and digits`);
  }
  return `fb-${zone}-`;
}

// Reads a zone spec's shape and gives every placement its id: { zone, landletId, templateId, placements: [{ id?, x, y, z, rotationX?,
// rotationY?, rotationZ?, scale? }] }. A placement without an id is numbered in order (`fb-<zone>-1`, `-2`, ...), so a zone built by a
// formula places the same ids on every run, which is what makes a re-run place nothing twice.
export function readSpec(spec) {
  if (!spec || typeof spec !== 'object') throw new FleetBuildError('the zone spec is not an object');
  const prefix = idPrefix(spec.zone);
  if (typeof spec.landletId !== 'string' || spec.landletId === '') throw new FleetBuildError('the spec has no landletId');
  if (typeof spec.templateId !== 'string' || spec.templateId === '') throw new FleetBuildError('the spec has no templateId');
  if (!Array.isArray(spec.placements) || spec.placements.length === 0) throw new FleetBuildError('the spec has no placements');
  const seen = new Set();
  const placements = spec.placements.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new FleetBuildError(`placement ${index + 1} is not an object`);
    const instanceId = raw.id === undefined ? `${prefix}${index + 1}` : raw.id;
    if (typeof instanceId !== 'string' || !instanceId.startsWith(prefix) || instanceId.length === prefix.length) {
      throw new FleetBuildError(`placement ${index + 1} has id "${instanceId}": every id of zone "${spec.zone}" must start with "${prefix}"`);
    }
    if (seen.has(instanceId)) throw new FleetBuildError(`the id "${instanceId}" is used twice`);
    seen.add(instanceId);
    const placement = { instanceId, landletId: spec.landletId, templateId: spec.templateId };
    for (const field of NUMBER_FIELDS) {
      const value = raw[field] ?? 0;
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new FleetBuildError(`placement "${instanceId}": ${field} is not a number`);
      placement[field] = value;
    }
    if (raw.scale !== undefined) {
      if (typeof raw.scale !== 'number' || !(raw.scale > 0)) throw new FleetBuildError(`placement "${instanceId}": scale must be a positive number`);
      placement.scale = raw.scale;
    }
    return placement;
  });
  return { zone: spec.zone, prefix, landletId: spec.landletId, templateId: spec.templateId, placements };
}

// What the live site may be written to: only the fleet's own lándlet. A local server (a throwaway world) may be any.
export function assertLandletAllowed(landletId, { isLocal }) {
  if (!isLocal && landletId !== FLEET_LANDLET_ID) {
    throw new FleetBuildError(`on the live site this only writes to ${FLEET_LANDLET_ID}, not "${landletId}"`);
  }
}

// The same two checks the server makes before it saves a placement (assertInstanceXYWithinLandlet and the level range), applied to the
// whole spec up front: the whole run is refused, with every offender listed, before the first write.
// `landlet` is { polygon }, `levels` the lándlet's level indices ([] when none), `template` is { dimensions, metadata }.
export function checkPlacements(placements, { landlet, levels, template }) {
  if (!template || !template.dimensions) throw new FleetBuildError('the template could not be read, so its footprint cannot be checked');
  const { minZ, maxZ } = landletLevelZRange(levels);
  const problems = [];
  for (const placement of placements) {
    if (placement.z < minZ || placement.z > maxZ) {
      problems.push(`${placement.instanceId}: z ${placement.z} is outside the height range ${minZ} to ${maxZ}`);
      continue;
    }
    const footprint = instanceFootprintSize(placement, template);
    const item = { x: placement.x, y: placement.y, width: footprint.width, depth: footprint.depth, rotationZ: placement.rotationZ };
    const scale = footprintScaleAtHeight(placement.z);
    const insideSquare = footprintWithinSquare(item, (LANDLET_SIDE_M / 2) * scale);
    // itemInsideLandletOutline answers true for a lándlet with no usable polygon, as the server's own check does.
    if (!insideSquare || !itemInsideLandletOutline(landlet?.polygon, item, scale)) {
      problems.push(`${placement.instanceId}: (${placement.x}, ${placement.y}) is outside the lándlet's outline`);
    }
  }
  if (problems.length > 0) {
    const shown = problems.slice(0, 10).join('\n  ');
    const more = problems.length > 10 ? `\n  ... and ${problems.length - 10} more` : '';
    throw new FleetBuildError(`${problems.length} placement(s) refused, nothing was written:\n  ${shown}${more}`);
  }
}

const SAME_TOLERANCE = 1e-6;
const sameNumber = (a, b) => Math.abs((a ?? 0) - (b ?? 0)) <= SAME_TOLERANCE;

// Splits the spec against what the draft already holds, so a re-run places nothing twice: new ones are created, ones that already stand
// exactly as specified are left alone, ones that stand elsewhere are moved (with the updatedAt last seen, so a change by someone else
// since is reported and skipped, never overwritten).
export function planWrites(placements, existing) {
  const byId = new Map(existing.map((instance) => [instance.instanceId, instance]));
  const create = [];
  const update = [];
  let unchanged = 0;
  for (const placement of placements) {
    const current = byId.get(placement.instanceId);
    if (!current) { create.push(placement); continue; }
    const same = current.templateId === placement.templateId
      && NUMBER_FIELDS.every((field) => sameNumber(current[field], placement[field]))
      && sameNumber(current.scale ?? 1, placement.scale ?? 1);
    if (same) unchanged += 1;
    else update.push({ ...placement, expectedUpdatedAt: current.updatedAt });
  }
  return { create, update, unchanged };
}

export function chunk(list, size = BATCH_SIZE) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// What a removal may touch: ids of this zone's prefix and nothing else, whatever else the draft holds.
export function idsToRemove(zone, existing) {
  const prefix = idPrefix(zone);
  return existing.map((instance) => instance.instanceId).filter((id) => id.startsWith(prefix));
}

// #5611: what a publish says it is about to make visible. A version is a snapshot of the whole draft, so it carries every zone's work
// and whatever else stands in the draft; the counts are shown first so nobody publishes by surprise.
export function zoneCounts(instances) {
  const counts = new Map();
  for (const { instanceId } of instances) {
    const match = /^fb-([a-z0-9]{1,12})-/.exec(instanceId ?? '');
    const zone = match ? match[1] : 'other';
    counts.set(zone, (counts.get(zone) ?? 0) + 1);
  }
  return counts;
}

export function assertPublishable(instances) {
  if (!Array.isArray(instances) || instances.length === 0) throw new FleetBuildError('the draft is empty, so there is nothing to publish');
}

export const VERSION_NAME_MAX = 100;
export function versionName(requested, now = new Date()) {
  const name = requested ?? `Fleet build ${now.toISOString().slice(0, 16).replace('T', ' ')}Z`;
  if (typeof name !== 'string' || name.trim() === '') throw new FleetBuildError('the version name is empty');
  if (name.length > VERSION_NAME_MAX) throw new FleetBuildError(`the version name is longer than ${VERSION_NAME_MAX} characters`);
  return name.trim();
}
