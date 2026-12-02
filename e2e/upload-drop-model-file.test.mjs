// #4828: a model file dropped onto the Add a product dialog is taken like one chosen with the file chooser, a file of
// another kind is refused in plain words, and a file dropped anywhere else on the page is ignored (the browser would
// otherwise navigate the tab to it and leave the app). Phone viewport (the default); the drop is a real DragEvent.
import { launchPage, chooseIdentity, finish, openAddProductLeaf } from './helpers.mjs';

const LABEL = 'Drop Model Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });

// Dispatch a drop carrying one file; report whether anything cancelled it (the browser's navigation is its default).
const drop = (selector, name) => page.evaluate(({ selector, name }) => {
  const dt = new DataTransfer();
  dt.items.add(new File(['x'], name));
  const event = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
  document.querySelector(selector).dispatchEvent(event);
  return event.defaultPrevented;
}, { selector, name });

const wrongPrevented = await drop('#upload-modal', 'notes.txt');
const wrongMessage = (await page.textContent('#upload-status')) || '';
console.log('a .txt drop is refused in words (should mention .glb and .fbx):', wrongMessage);

const okPrevented = await drop('#upload-modal', 'chair.glb');
const chosen = await page.evaluate(() => document.getElementById('upload-file-input').files[0]?.name || '');
const rowVisible = await page.locator('#upload-file-field-row').isVisible();
console.log('a .glb drop is chosen (should be chair.glb):', chosen, '; the file row shows (should be true):', rowVisible);

const outsidePrevented = await drop('body', 'chair.glb');
console.log('a drop outside the dialog is cancelled so the tab does not navigate (should be true):', outsidePrevented);

const pass = /\.glb and \.fbx/.test(wrongMessage) && wrongPrevented && okPrevented && chosen === 'chair.glb' && rowVisible && outsidePrevented;
await finish(browser, { pass, label: '#4828: the upload wizard takes a dropped model file', errors });
