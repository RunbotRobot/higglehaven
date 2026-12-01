// The one choice of which saved address the Buy form starts on, read by the form (src/shop/savedAddressChoice.js) and by the
// server's product-card price (worker/lib/addresses.js, #4958), so the price a card shows is for the address Buy opens with and
// they cannot drift apart.

// The saved addresses the seller sends to: `countries` is the list of codes the product goes to, or null for everywhere.
export function savedFittingCountries(addresses, countries) {
  return (addresses || []).filter((saved) => !Array.isArray(countries) || countries.includes(saved.country));
}

// The one to start with: the default if it fits, else the first that does, else none. `fitting` is in the order the account lists
// them (default first, then oldest first).
export function startingSaved(fitting) {
  return fitting.find((saved) => saved.isDefault) || fitting[0] || null;
}
