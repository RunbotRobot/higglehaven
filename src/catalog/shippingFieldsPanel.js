// #5894: the shipping a seller states for ONE listing when they attach it to a product someone else made ("Sell this too"). Since
// the listing's own shipping no longer comes from the shared product, an attached physical listing started with no amounts, and a place
// with no amount costs nothing ("A cost a seller bears is never assumed to be zero", #5282). So the form asks, the way Edit shipping does:
// one tick and one required amount for each place it ships, the optional lower amount for each additional product, and the opt-in
// regional amounts inside the United States. Same words, same checks, same fields (shippingCostSwitch.js, shippingRegionFields.js) as
// Edit shipping in My products (src/sell/mode.js) and the upload step (src/catalog/upload.js); those two keep their own copies of
// this layout for now: when a fourth place needs it, fold all three onto this one.
import { SHIPPING_ZONES } from '../../shared/shipping-zones.js';
import { buildUsRegionFields, applyUsRegionAmounts } from './shippingRegionFields.js';
import {
  shippingCostCentsFromInput, shippingAdditionalCentsFromInput, shippingAdditionalProblem, shippingAdditionalToStore, shippingAmountField,
  SHIPPING_COST_CAPTION, SHIPPING_COST_HELPER, SHIPPING_ADDITIONAL_CAPTION,
} from './shippingCostSwitch.js';

export function buildShippingFieldsPanel() {
  const el = document.createElement('div');
  el.className = 'seller-domestic-only-panel sell-this-too-shipping';
  const heading = document.createElement('p');
  heading.className = 'sell-this-too-help';
  heading.textContent = 'Where it ships, and what shipping costs you to each place.';
  el.appendChild(heading);
  const checkboxes = new Map();
  const costInputs = new Map();
  const additionalInputs = new Map();
  let usRegions = null;
  for (const zone of SHIPPING_ZONES) {
    const label = document.createElement('label');
    label.className = 'seller-domestic-only-checkbox-label seller-shipping-zone-label';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = zone.id;
    box.checked = true;
    checkboxes.set(zone.id, box);
    label.append(box, document.createTextNode(zone.label));
    const cost = document.createElement('input');
    cost.type = 'text';
    cost.inputMode = 'decimal';
    cost.className = 'upload-shipping-cost';
    cost.placeholder = 'Shipping cost, $';
    cost.setAttribute('aria-label', `Shipping cost to ${zone.label}, in dollars (required; enter 0 for free shipping)`);
    label.appendChild(shippingAmountField(cost, SHIPPING_COST_CAPTION, SHIPPING_COST_HELPER));
    costInputs.set(zone.id, cost);
    const additional = document.createElement('input');
    additional.type = 'text';
    additional.inputMode = 'decimal';
    additional.className = 'upload-shipping-additional';
    additional.placeholder = 'Each additional product, $ (optional)';
    additional.setAttribute('aria-label', `Shipping to ${zone.label} for each additional product, in dollars (optional, lower than the first)`);
    label.appendChild(shippingAmountField(additional, SHIPPING_ADDITIONAL_CAPTION));
    additionalInputs.set(zone.id, additional);
    el.appendChild(label);
    if (zone.id === 'us') {
      usRegions = buildUsRegionFields();
      el.appendChild(usRegions.el);
      box.addEventListener('change', () => usRegions.setVisible(box.checked));
    }
  }

  return {
    el,
    // A new form: every place ticked (the permissive default), every amount empty.
    reset() {
      for (const box of checkboxes.values()) box.checked = true;
      for (const input of [...costInputs.values(), ...additionalInputs.values()]) input.value = '';
      usRegions?.reset();
      usRegions?.setVisible(true);
    },
    // { fields } to send with the listing, or { problem, focus } to show on this step.
    read() {
      const chosen = SHIPPING_ZONES.filter((zone) => checkboxes.get(zone.id).checked).map((zone) => zone.id);
      if (chosen.length === 0) return { problem: 'Choose at least one place this ships to.', focus: checkboxes.get('us') };
      const costs = {};
      const additionalCosts = {};
      for (const id of chosen) {
        const input = costInputs.get(id);
        const label = SHIPPING_ZONES.find((zone) => zone.id === id)?.label ?? id;
        if (input.value.trim() === '') return { problem: `Say what shipping costs to ${label}. Enter 0 for free shipping.`, focus: input };
        const cents = shippingCostCentsFromInput(input.value);
        if (Number.isNaN(cents)) return { problem: 'Enter the shipping cost as dollars, like 12.50, or 0 for free shipping.', focus: input };
        costs[id] = cents;
        const additionalInput = additionalInputs.get(id);
        const additionalCents = shippingAdditionalCentsFromInput(additionalInput.value);
        const problem = shippingAdditionalProblem(cents, additionalCents);
        if (problem) return { problem, focus: additionalInput };
        const more = shippingAdditionalToStore(cents, additionalCents);
        if (more !== null) additionalCosts[id] = more;
      }
      const fields = { shippingZoneCosts: costs };
      if (Object.keys(additionalCosts).length > 0) fields.shippingZoneAdditionalCosts = additionalCosts;
      if (chosen.length < SHIPPING_ZONES.length) fields.shippingZones = chosen; // all places ticked is stored as nothing
      if (chosen.includes('us')) {
        const regional = usRegions.read();
        if (regional.problem) return { problem: regional.problem, focus: regional.focus };
        applyUsRegionAmounts(fields, regional);
      }
      return { fields };
    },
  };
}
