// Local display preferences only — never affects what's stored anywhere.
// Every length is still measured, persisted, and sent to the server in
// meters (see docs/SPEC.md); "Units" here just changes how a length gets
// formatted for the builder to read, and how a typed number is interpreted
// back into meters.
const UNITS_KEY = 'higglehaven.units';
const METERS_PER_FOOT = 0.3048;

export function getUnits() {
  return localStorage.getItem(UNITS_KEY) === 'ft' ? 'ft' : 'm';
}

export function setUnits(units) {
  localStorage.setItem(UNITS_KEY, units === 'ft' ? 'ft' : 'm');
}

export function unitSuffix(units = getUnits()) {
  return units === 'ft' ? 'ft' : 'm';
}

export function toDisplayLength(meters, units = getUnits()) {
  return units === 'ft' ? meters / METERS_PER_FOOT : meters;
}

export function fromDisplayLength(value, units = getUnits()) {
  return units === 'ft' ? value * METERS_PER_FOOT : value;
}

export function formatLength(meters, decimals = 2, units = getUnits()) {
  return `${toDisplayLength(meters, units).toFixed(decimals)}${unitSuffix(units)}`;
}

export function areaSuffix(units = getUnits()) {
  return units === 'ft' ? 'ft²' : 'm²';
}

// Area scales with the square of length, so this can't reuse
// toDisplayLength's own per-axis factor directly.
export function toDisplayArea(squareMeters, units = getUnits()) {
  return units === 'ft' ? squareMeters / (METERS_PER_FOOT * METERS_PER_FOOT) : squareMeters;
}

// Owner: "Whenever we display a lánd size, please round to the nearest
// integer and show a comma for thousands-separation." Unlike formatLength
// (still 2-decimal by default — used for fine-grained placement/transform
// values, not land-cap-scale areas), every real call site here is a whole
// land/lándlet size, so the default itself rounds; toLocaleString's grouping
// applies regardless of decimals in case a caller ever passes a nonzero one.
export function formatArea(squareMeters, decimals = 0, units = getUnits()) {
  return `${toDisplayArea(squareMeters, units).toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}${areaSuffix(units)}`;
}

// #5276: a person whose units are feet types and reads a size as feet and inches, never 1.09 ft. Storage stays metres.
const INCHES_PER_FOOT = 12;
// Metres to whole feet and inches rounded to a tenth of an inch; 11.96 in carries into the next foot, so "0 ft 12 in" cannot be printed.
export function splitFeetInches(meters) {
  const totalTenths = Math.round((meters / METERS_PER_FOOT) * INCHES_PER_FOOT * 10);
  const feet = Math.floor(totalTenths / (INCHES_PER_FOOT * 10));
  const inches = (totalTenths - feet * INCHES_PER_FOOT * 10) / 10;
  return { feet, inches };
}

// Feet and inches (each may be blank or 0, inches may carry a decimal) to metres. A blank part is 0; a part that is not a number is NaN.
export function joinFeetInches(feet, inches) {
  const part = (v) => (v === '' || v === null || v === undefined ? 0 : Number(v));
  const f = part(feet);
  const i = part(inches);
  if (!Number.isFinite(f) || !Number.isFinite(i) || f < 0 || i < 0) return NaN;
  return (f * INCHES_PER_FOOT + i) * (METERS_PER_FOOT / INCHES_PER_FOOT);
}

// A size read back to a person: "1 ft 1 in", "9 in", "2 ft" in feet; the usual metres otherwise.
export function formatSize(meters, units = getUnits()) {
  if (units !== 'ft') return formatLength(meters, 2, units);
  const { feet, inches } = splitFeetInches(meters);
  if (feet === 0) return `${inches} in`;
  return inches === 0 ? `${feet} ft` : `${feet} ft ${inches} in`;
}
