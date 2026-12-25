// #5258: the seller's description and detail rows, drawn the same way in Add a product and (next leaf) in My products. The limits and
// the sentences are shared/product-text.js, so the Worker and this say the same thing. Rows are typed by the seller: no list of labels,
// no suggestions.
import { MAX_DESCRIPTION_CHARS, MAX_SPEC_ROWS, MAX_SPEC_LABEL_CHARS, MAX_SPEC_VALUE_CHARS, descriptionProblem, specsProblem } from '../../shared/product-text.js';

// The metadata keys to save from what is typed, and the first problem or null. A row left wholly empty is dropped (a person who added a
// row and did not use it is not refused); a row with only one half filled is refused where it can be fixed.
export function readProductText(descriptionText, rows) {
  const typed = (rows || []).map((row) => ({ label: String(row.label ?? ''), value: String(row.value ?? '') }))
    .filter((row) => row.label.trim() || row.value.trim());
  const problem = descriptionProblem(descriptionText) || specsProblem(typed);
  const metadata = {};
  if (!problem) {
    const text = String(descriptionText ?? '').replace(/\r\n?/g, '\n').trim();
    if (text) metadata.description = text;
    if (typed.length) metadata.specs = typed.map((row) => ({ label: row.label.trim(), value: row.value.trim() }));
  }
  return { metadata, problem };
}

// The fields as one element: a description box and a list of detail rows with "Add a detail".
export function buildProductTextFields({ idPrefix = 'upload' } = {}) {
  const el = document.createElement('div');
  el.className = 'product-text-fields';

  const descriptionLabel = document.createElement('label');
  descriptionLabel.append(document.createTextNode('Description (optional)'));
  const description = document.createElement('textarea');
  description.id = `${idPrefix}-description`;
  description.rows = 3;
  description.setAttribute('aria-label', 'Description (optional)');
  description.maxLength = MAX_DESCRIPTION_CHARS;
  description.setAttribute('aria-describedby', `${idPrefix}-description-hint`);
  const hint = document.createElement('span');
  hint.id = `${idPrefix}-description-hint`;
  hint.className = 'field-hint';
  hint.textContent = 'What shoppers should know about this product. Plain text.';
  descriptionLabel.append(description, hint);

  const detailsHeading = document.createElement('p');
  detailsHeading.className = 'field-hint';
  detailsHeading.textContent = 'Details (optional): your own rows, such as Material and oak.';
  const list = document.createElement('div');
  list.className = 'product-text-rows';
  const add = document.createElement('button');
  add.type = 'button';
  add.id = `${idPrefix}-add-detail-btn`;
  add.textContent = 'Add a detail';
  el.append(descriptionLabel, detailsHeading, list, add);

  const rowInputs = [];
  const syncAdd = () => { add.disabled = rowInputs.length >= MAX_SPEC_ROWS; };
  function addRow(label = '', value = '') {
    if (rowInputs.length >= MAX_SPEC_ROWS) return;
    const row = document.createElement('div');
    row.className = 'product-text-row';
    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.maxLength = MAX_SPEC_LABEL_CHARS;
    labelInput.setAttribute('aria-label', 'Detail name');
    labelInput.placeholder = 'Name';
    labelInput.value = label;
    const valueInput = document.createElement('input');
    valueInput.type = 'text';
    valueInput.maxLength = MAX_SPEC_VALUE_CHARS;
    valueInput.setAttribute('aria-label', 'Detail value');
    valueInput.placeholder = 'Value';
    valueInput.value = value;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', 'Remove this detail');
    const entry = { labelInput, valueInput, row };
    remove.addEventListener('click', () => {
      rowInputs.splice(rowInputs.indexOf(entry), 1);
      row.remove();
      syncAdd();
    });
    row.append(labelInput, valueInput, remove);
    list.appendChild(row);
    rowInputs.push(entry);
    syncAdd();
    return entry;
  }
  add.addEventListener('click', () => { addRow()?.labelInput.focus(); });

  function clearRows() { for (const { row } of rowInputs.splice(0)) row.remove(); syncAdd(); }

  return {
    el,
    descriptionInput: description,
    reset() { description.value = ''; clearRows(); },
    // Fill from a product's metadata.
    load(metadata) {
      clearRows();
      description.value = typeof metadata?.description === 'string' ? metadata.description : '';
      for (const spec of Array.isArray(metadata?.specs) ? metadata.specs : []) addRow(spec.label, spec.value);
    },
    // { metadata: { description?, specs? }, problem } from what is typed now.
    read() {
      return readProductText(description.value, rowInputs.map(({ labelInput, valueInput }) => ({ label: labelInput.value, value: valueInput.value })));
    },
  };
}
