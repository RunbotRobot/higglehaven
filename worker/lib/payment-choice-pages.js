// #5143 (part of #5126): the public pages that state what a sale costs say what is in force, by themselves.
//
// The About page says what higglehaven keeps from a sale and the Terms say what a refund returns. Both sentences change the
// moment PAYMENT_CHOICE_ENABLED is switched on (3% in three equal shares; a refund does not return what the card companies
// charged). The owner asked for the wording to change with the switch and not before or after it. A pull request that edits
// the pages cannot be kept ready for that day (the cart's own, #4737, fell 88 commits behind and had to be redone), so the
// pages carry both wordings and the Worker serves the one in force: the switch stays one variable.
//
// In the page, an element marked `data-payment-choice="off"` is the wording while the switch is off and one marked
// `data-payment-choice="on" hidden` is the wording once it is on. The one not in force is removed and the other is sent
// with the marker and `hidden` taken off. A page served without passing through here (it never is: the Worker runs first)
// would show the "off" wording, which is why the "on" one is the hidden one.
//
// Which wordings: public/about.html (what is kept from a sale; "on" is commissionShareLine's sentence from
// shared/payment-copy.js, and one more on the one price) and public/terms.html (what a refund returns). The Terms are a legal
// text and the owner's to approve: the "on" wording there is a proposal, approved with the switch, and is sent to nobody
// while the switch is off. The notes are here and not in the pages, whose source anyone can read.
//
// The page is asked for without the browser's "have I got the latest" headers and sent without an ETag: the file itself
// does not change when the switch does, so a copy a browser kept from before would otherwise be confirmed as current.
import { paymentChoiceEnabled } from './purchase-creation.js';

const PAGE = /^\/(about|terms)(?:\.html)?$/;

export function followsPaymentChoice(pathname) {
  return PAGE.test(pathname);
}

export async function pageForPaymentChoice(request, env) {
  const headers = new Headers(request.headers);
  headers.delete('if-none-match');
  headers.delete('if-modified-since');
  const page = await env.ASSETS.fetch(new Request(request.url, { method: request.method, headers }));
  // A redirect between /about and /about.html, a 404, or anything that is not the page itself goes out as it is.
  if (page.status !== 200 || request.method !== 'GET' || !(page.headers.get('content-type') || '').includes('text/html')) return page;
  const on = paymentChoiceEnabled(env);
  const rewritten = new HTMLRewriter().on('[data-payment-choice]', {
    element(element) {
      if ((element.getAttribute('data-payment-choice') === 'on') !== on) { element.remove(); return; }
      element.removeAttribute('data-payment-choice');
      element.removeAttribute('hidden');
    },
  }).transform(page);
  const sent = new Response(rewritten.body, rewritten);
  sent.headers.delete('etag');
  sent.headers.delete('last-modified');
  sent.headers.delete('content-length');
  sent.headers.set('cache-control', 'no-cache');
  return sent;
}
