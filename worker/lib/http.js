// #2501: shared HTTP response/error/request helpers, used from worker/
// index.js's own route dispatcher and nearly every handle* route handler
// (json: 104 distinct handle* callers + 15 other internal callers;
// HttpError: 72 distinct handle* callers + 100 other internal callers;
// clientIp: 15+ distinct handle* callers, spanning rate-limiting bucket
// keys and unrelated uses like presence IP logging) -- genuinely
// cross-cutting, not something any one feature area owns. Extracted
// verbatim, zero behavior change.

export const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
  'access-control-allow-headers': 'content-type',
};

export function json(payload, status = 200, extraHeaders) {
  const headers = extraHeaders ? { ...JSON_HEADERS, ...extraHeaders } : JSON_HEADERS;
  return new Response(JSON.stringify(payload, null, 2), { status, headers });
}

// #1954: stable, machine-readable error codes. The English `message` on an
// HttpError is written for logs, tests and developers and may be reworded at
// any time; a client that needs to say something to a player maps on `code`
// instead (src/errorCopy.js owns the player-facing copy, and a test fails if a
// code here has no copy there). Pass one as `{ code: ERROR_CODES.X }` in the
// third argument: it travels in the response body next to `error`. An error
// with no code keeps showing its own message, which is right for the many
// validation and auth messages that are already written for players.
export const ERROR_CODES = Object.freeze({
  INTERNAL_ERROR: 'internal_error',
  DAILY_LIMIT: 'daily_limit', // #5654: the free plan's daily allowance is spent; the answer carries when it resets
  CHANGED_CONCURRENTLY: 'changed_concurrently',
  LANDLET_NOT_FOUND: 'landlet_not_found',
  LANDLET_NOT_CLAIMABLE: 'landlet_not_claimable',
  LANDLET_OWNERSHIP_LOST: 'landlet_ownership_lost',
  AUCTION_ALREADY_ACTIVE: 'auction_already_active',
  AUCTION_NOT_OWNER: 'auction_not_owner',
  SERVICE_UNAVAILABLE: 'service_unavailable',
  UPSTREAM_FAILED: 'upstream_failed',
  VERIFICATION_UNAVAILABLE: 'verification_unavailable',
  VERIFICATION_PROVIDER_BALANCE: 'verification_provider_balance', // #5257: the ID-check provider refused because its balance is used up
  STALE_REFERENCE: 'stale_reference',
  SELLER_SUSPENDED: 'seller_suspended',
  OUT_OF_LEVEL_RANGE: 'out_of_level_range', // #3372
  OUTSIDE_LANDLET_OUTLINE: 'outside_landlet_outline', // #4198
  SOLD_OUT: 'sold_out', // #3948
  NOT_FOR_SALE: 'not_for_sale', // #3948
  SELLER_NOT_READY: 'seller_not_ready', // #4462
  HELD_CAP_REACHED: 'held_cap_reached', // #5272: a seller selling before payout set-up has reached what can be held for them
  PAYOUT_SETUP_UNAVAILABLE: 'payout_setup_unavailable', // #5173
  ALREADY_OWNED: 'already_owned', // #4462
  PAYMENT_INCOMPLETE: 'payment_incomplete', // #4289
  PAYMENT_PROCESSING: 'payment_processing', // #4289
  PAYMENT_NOT_STARTED: 'payment_not_started', // #4459
  PAYMENT_UNCONFIRMED: 'payment_unconfirmed', // #4459
  PAYMENTS_UNAVAILABLE: 'payments_unavailable', // #4458
  UNREADABLE_REQUEST: 'unreadable_request', // #4442
  PRICE_CHANGED: 'price_changed', // #4456
  BELOW_CARD_MINIMUM: 'below_card_minimum', // #5135
  TAB_NOT_AVAILABLE: 'tab_not_available', // #5135
  TAB_NEEDS_CARD: 'tab_needs_card', // #5135
  TAB_BUSY: 'tab_busy', // #5135
  TAB_CARD_DECLINED: 'tab_card_declined', // #5135: the card refused the charge that collects the tab
  TAB_PAYMENT_UNAVAILABLE: 'tab_payment_unavailable', // #5608: the payment provider rejected a request of ours: no card refused, nothing was charged
  BANK_NOT_OFFERED: 'bank_not_offered', // #5140
  BANK_PAYMENT_EXISTS: 'bank_payment_exists', // #5140
  BANK_OFF_AFTER_RETURN: 'bank_off_after_return', // #5141
  EARNINGS_NOT_OFFERED: 'earnings_not_offered', // #5924: paying from earnings is not open to this account or this cart
  EARNINGS_CONSENT_NEEDED: 'earnings_consent_needed', // #5924: the account has not agreed to its balance being debited (or the wording changed)
  EARNINGS_SHORT: 'earnings_short', // #5924: the cart costs more than can be spent from earnings right now
  EARNINGS_BUSY: 'earnings_busy', // #5924: an earlier payment from earnings is still being settled
  EARNINGS_ALREADY_PAID: 'earnings_already_paid', // #5924: the earlier payment from earnings turned out to have gone through; its order is written
  EARNINGS_UNCONFIRMED: 'earnings_unconfirmed', // #5924: the provider's answer to the debit was lost, or the order is still being written
  TAX_ZIP_NEEDED: 'tax_zip_needed', // #5113
  TAX_ZIP_INVALID: 'tax_zip_invalid', // #5113
  TAX_UNAVAILABLE: 'tax_unavailable', // #5113
  SHIPPING_ADDRESS_REQUIRED: 'shipping_address_required', // #4599
  SHIPPING_ADDRESS_INVALID: 'shipping_address_invalid', // #4599
  NOT_SHIPPABLE_THERE: 'not_shippable_there', // #4599
  CARD_CHECK_MISMATCH: 'card_check_mismatch', // #4478
  CARD_CHECK_INCOMPLETE: 'card_check_incomplete', // #4478
  ACCOUNT_NOT_FOUND: 'account_not_found', // #4478
  RESET_LINK_INVALID: 'reset_link_invalid', // #4474
  VERIFY_LINK_INVALID: 'verify_link_invalid', // #4475
  UNDO_LINK_INVALID: 'undo_link_invalid', // #4866
  UNDO_ADDRESS_TAKEN: 'undo_address_taken', // #4866
});

export class HttpError extends Error {
  constructor(message, status, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
    this.code = extra?.code ?? null;
  }
}

export function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || 'unknown';
}

// #2529: same shared-response-helper shape as json above, for the handful
// of plain-HTML routes (Control Room/admin pages, their sign-in gate) --
// extracted verbatim, zero behavior change.
export function htmlResponse(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}
