// #4603 (slice 4): the seller's opt-in regional amounts inside the United States zone, drawn under the United States row in the
// upload step and in Edit shipping. Off until a seller ticks "Different amounts by region"; a region left empty costs the zone's
// amount, so only the regions that differ are filled. Shared by both places so they read and say the same things.
import { US_SHIPPING_REGIONS } from '../../shared/shipping-zones.js';
import { shippingCostCentsFromInput, shippingAdditionalCentsFromInput, shippingAdditionalProblem, shippingAdditionalToStore, shippingAmountField, SHIPPING_COST_CAPTION, SHIPPING_ADDITIONAL_CAPTION } from './shippingCostSwitch.js';

const dollars = (cents) => (Number.isInteger(cents) && cents >= 0 ? (cents / 100).toFixed(2) : '');

export function buildUsRegionFields() {
  const el = document.createElement('div');
  el.className = 'upload-shipping-regions';
  const toggleLabel = document.createElement('label');
  toggleLabel.className = 'upload-shipping-regions-toggle';
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggleLabel.append(toggle, document.createTextNode('Different amounts by region'));
  const rows = document.createElement('div');
  rows.className = 'upload-shipping-region-rows';
  rows.hidden = true;
  el.append(toggleLabel, rows);
  const inputs = new Map();
  for (const region of US_SHIPPING_REGIONS) {
    const row = document.createElement('label');
    row.className = 'upload-shipping-region';
    const cost = document.createElement('input');
    cost.type = 'text';
    cost.inputMode = 'decimal';
    cost.className = 'upload-shipping-cost';
    cost.placeholder = 'Shipping cost, $';
    cost.setAttribute('aria-label', `Shipping cost to the ${region.label}, in dollars (leave empty for the United States amount)`);
    const additional = document.createElement('input');
    additional.type = 'text';
    additional.inputMode = 'decimal';
    additional.className = 'upload-shipping-additional';
    additional.placeholder = 'Each additional product, $ (optional)';
    additional.setAttribute('aria-label', `Shipping to the ${region.label} for each additional product, in dollars (optional, lower than the first)`);
    row.append(document.createTextNode(region.label), shippingAmountField(cost, SHIPPING_COST_CAPTION), shippingAmountField(additional, SHIPPING_ADDITIONAL_CAPTION));
    rows.appendChild(row);
    inputs.set(region.id, { cost, additional });
  }
  toggle.addEventListener('change', () => { rows.hidden = !toggle.checked; });

  return {
    el,
    // Shown only while the United States is a place the product ships to.
    setVisible(visible) { el.hidden = !visible; },
    reset() {
      toggle.checked = false;
      rows.hidden = true;
      for (const { cost, additional } of inputs.values()) { cost.value = ''; additional.value = ''; }
    },
    // Fill from a product's metadata (opens the rows when it has any regional amount).
    load(metadata) {
      const costs = metadata?.shippingUsRegionCosts || {};
      const more = metadata?.shippingUsRegionAdditionalCosts || {};
      for (const [id, { cost, additional }] of inputs) {
        cost.value = dollars(costs[id]);
        additional.value = dollars(more[id]);
      }
      toggle.checked = Object.keys(costs).length > 0;
      rows.hidden = !toggle.checked;
    },
    // { costs, additional } to store ({} when off), or { problem, focus } to show on the step that holds the fields.
    read() {
      if (!toggle.checked) return { costs: {}, additional: {} };
      const costs = {};
      const additional = {};
      for (const region of US_SHIPPING_REGIONS) {
        const { cost, additional: more } = inputs.get(region.id);
        const hasCost = cost.value.trim() !== '';
        const costCents = shippingCostCentsFromInput(cost.value);
        if (hasCost && Number.isNaN(costCents)) return { problem: 'Enter the shipping cost as dollars, like 12.50, or leave it empty.', focus: cost };
        const first = hasCost ? costCents : 0; // an each-additional amount belongs to a region that has its own amount
        const moreCents = shippingAdditionalCentsFromInput(more.value);
        const problem = shippingAdditionalProblem(first, moreCents);
        if (problem) return { problem, focus: more };
        if (hasCost) costs[region.id] = costCents; // 0 is a real "free here"
        const store = shippingAdditionalToStore(first, moreCents);
        if (store !== null) additional[region.id] = store;
      }
      return { costs, additional };
    },
  };
}

// Put the result of `read()` into metadata (or take it out): nothing is stored for a seller who did not opt in.
export function applyUsRegionAmounts(metadata, read) {
  if (Object.keys(read.costs).length > 0) metadata.shippingUsRegionCosts = read.costs;
  else delete metadata.shippingUsRegionCosts;
  if (Object.keys(read.additional).length > 0) metadata.shippingUsRegionAdditionalCosts = read.additional;
  else delete metadata.shippingUsRegionAdditionalCosts;
}
