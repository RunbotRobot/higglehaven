// #4958: the shopper's saved addresses changed (one added, edited, removed, or made the default in Settings), so a product card that
// is open can ask again which price it should show (the address Buy starts on may now be another one). Imports nothing from the browser.
const listeners = new Set();

export function onSavedAddressesChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifySavedAddressesChanged() {
  for (const listener of listeners) listener();
}
