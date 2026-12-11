// #4681: the one formatter for an amount of money a person reads, given in whole cents (higgles and real prices are both
// cents, so one function serves both). It used to be written out five times (src/main.js twice, myPurchases.js,
// worker/index.js, the email layout) and six admin pages did it by hand with toFixed, which printed "$1234.56" and
// "$-24.00" where everything else printed "$1,234.56" and "-$24.00". Anything that turns cents into text calls this;
// src/money.test.js fails if a second copy appears. public/admin-money.js is the same function for the admin pages, which are
// plain scripts that cannot import a module, and the same test pins it to this one.
const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function formatCents(cents) {
  return USD.format(cents / 100);
}

// #5248: a builder's share of a sale is kept in whole units this fine: one cent is a million of them. Defined here so the
// worker's arithmetic (worker/lib/builder-share.js) and anything a person reads agree on the size of a unit.
export const SHARE_UNITS_PER_CENT = 1_000_000;

// #5248: a builder's share of one sale is kept finer than a cent (a whole number of units, `unitsPerCent` to the cent), and a
// notice about one sale shows it as it is: half a cent reads "$0.005". Up to two more decimals than a cent, cut and never rounded
// up, so nothing reads as more than was earned; a whole number of cents reads exactly as formatCents does. An amount too small to
// show that way (under a hundredth of a cent) says so. Balances are not shown with this: they are whole cents, rounded down.
export function formatCentsExact(units, unitsPerCent) {
  const size = Math.abs(units);
  const cents = Math.floor(size / unitsPerCent);
  const hundredths = Math.floor(((size - cents * unitsPerCent) * 100) / unitsPerCent);
  if (cents === 0 && hundredths === 0 && size > 0) return 'less than $0.0001';
  const extra = hundredths === 0 ? '' : String(hundredths).padStart(2, '0').replace(/0$/, '');
  return `${units < 0 ? '-' : ''}${formatCents(cents)}${extra}`;
}
