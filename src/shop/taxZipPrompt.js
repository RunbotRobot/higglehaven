// #5116: the ZIP question, in the small prompt that already exists (the one Save bundle and Add friend use). Its words come from the one
// shared file so the server's refusal and this prompt say the same thing. Answers the typed text, or null when they cancel.
import { promptBundleName } from '../ui/bundleNameModal.js';
import { TAX_ZIP_REQUEST_MESSAGE, TAX_ZIP_INVALID_MESSAGE } from '../../shared/sales-tax-zip.js';

export async function askForTaxZip(code, previous = '') {
  const typed = await promptBundleName({ title: code === 'tax_zip_invalid' ? TAX_ZIP_INVALID_MESSAGE : TAX_ZIP_REQUEST_MESSAGE, initialName: previous || '', fieldLabel: 'ZIP code', saveLabel: 'Continue' });
  return typed ? typed.name : null;
}
