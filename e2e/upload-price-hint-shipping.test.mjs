// #5264: the Add a product price hint says what the number is. A physical product adds that shipping comes from the seller's shipping settings
// and shoppers see one total; ticking "This is a digital good" leaves that sentence out, unticking brings it back.
// The free-product line stays either way. 390x844.
import { launchPage, chooseIdentity, openAddProductLeaf, finish } from './helpers.mjs';

const { browser, page, errors } = await launchPage({ promptAnswer: 'Price Hint Tester', viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'sell', label: 'Price Hint Tester', isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.click('#seller-close-btn');
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const hint = async () => (await page.locator('#upload-price-hint').textContent()).trim();
const SHIPS = 'Shipping is added from your shipping settings, and shoppers see one total.';

const first = await hint();
check(first.includes(SHIPS) && first.includes('Enter 0 for a free product'), `a physical product's hint names shipping and the free line (${first})`);
await page.check('#upload-digital-good-checkbox');
const digital = await hint();
check(!digital.includes('Shipping') && digital.startsWith("The product's own price.") && digital.includes('Enter 0 for a free product'), `a digital good's hint leaves shipping out (${digital})`);
await page.uncheck('#upload-digital-good-checkbox');
check((await hint()).includes(SHIPS), 'unticking brings the shipping sentence back');

await finish(browser, { pass: pass && errors.length === 0, label: '#5264: the price hint names shipping only for a product that ships', errors });
