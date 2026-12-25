// #5258: what a seller may write about their own product, one definition read by the Worker (which refuses what is
// over) and by the Add a product step and My products (which say so before anything is sent).
//
// A description is plain text, up to 2,000 characters, line breaks kept. Specs are rows the seller types: each a label
// and a value, up to 20 rows. There is no list of labels anywhere (no presets, suggestions or per-category templates):
// every label is typed by the seller for that product (owner, 2026-12-11). Both live in a product's `metadata`
// (`description`, `specs`), so the existing save routes carry them and no column is needed.
export const MAX_DESCRIPTION_CHARS = 2000;
export const MAX_SPEC_ROWS = 20;
export const MAX_SPEC_LABEL_CHARS = 40;
export const MAX_SPEC_VALUE_CHARS = 120;

// The sentence for a description that cannot be kept, or null when it is fine.
export function descriptionProblem(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return 'The description must be text.';
  if (value.length > MAX_DESCRIPTION_CHARS) {
    return `The description can be at most ${MAX_DESCRIPTION_CHARS.toLocaleString('en-US')} characters. This one is ${value.length.toLocaleString('en-US')}.`;
  }
  return null;
}

// The sentence for spec rows that cannot be kept, or null when they are fine. A row needs both a label and a value.
export function specsProblem(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) return 'The details must be a list of rows.';
  if (value.length > MAX_SPEC_ROWS) return `A product can have at most ${MAX_SPEC_ROWS} detail rows.`;
  for (let i = 0; i < value.length; i += 1) {
    const row = value[i];
    const place = `Detail row ${i + 1}`;
    if (!row || typeof row !== 'object' || Array.isArray(row)) return `${place} must have a label and a value.`;
    if (typeof row.label !== 'string' || typeof row.value !== 'string') return `${place} must have a label and a value.`;
    if (!row.label.trim()) return `${place} needs a label.`;
    if (!row.value.trim()) return `${place} needs a value.`;
    if (row.label.length > MAX_SPEC_LABEL_CHARS) return `${place}: the label can be at most ${MAX_SPEC_LABEL_CHARS} characters.`;
    if (row.value.length > MAX_SPEC_VALUE_CHARS) return `${place}: the value can be at most ${MAX_SPEC_VALUE_CHARS} characters.`;
  }
  return null;
}

// What is kept: the description trimmed (empty means none), and each row's label and value trimmed. Call after the
// problems above have passed.
export function cleanProductText(metadata) {
  const out = { ...metadata };
  if (typeof out.description === 'string') {
    const text = out.description.replace(/\r\n?/g, '\n').trim();
    if (text) out.description = text; else delete out.description;
  }
  if (Array.isArray(out.specs)) {
    const rows = out.specs.map((row) => ({ label: row.label.trim(), value: row.value.trim() }));
    if (rows.length) out.specs = rows; else delete out.specs;
  }
  return out;
}
