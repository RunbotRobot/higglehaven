// #5855 (owner screenshot of the avatar-from-a-picture step): the elapsed-time readout was drawn over the last line of the error above it,
// because the sheet is a scrolling column and the status line, which has its own minimum height, was squeezed below its text.
// A long error line must keep its whole height, and the readout must sit below it.
import { launchPage, chooseIdentity, finish, openAddProductLeaf } from './helpers.mjs';

const LABEL = 'ErrorLineClear';
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });

const measured = await page.evaluate(() => {
  const status = document.getElementById('upload-status');
  const wait = document.getElementById('upload-generation-wait');
  status.classList.add('error');
  status.textContent = 'We couldn\'t give this figure a skeleton. This is a problem on our side, and the model you made is kept, so trying again does not make it again. '.repeat(3);
  wait.hidden = false;
  document.getElementById('upload-generation-elapsed').textContent = '0:56';
  const s = status.getBoundingClientRect();
  const w = wait.getBoundingClientRect();
  return { statusHeight: s.height, statusContent: status.scrollHeight, statusBottom: s.bottom, waitTop: w.top };
});
console.log('measured:', JSON.stringify(measured));
check(measured.statusHeight >= measured.statusContent - 1, 'the error line keeps its whole height');
check(measured.statusBottom <= measured.waitTop + 1, 'the elapsed readout sits below the error line');
await finish(browser, { pass: pass && errors.length === 0, label: '#5855: a long error line is not overlapped by the elapsed readout', errors });
