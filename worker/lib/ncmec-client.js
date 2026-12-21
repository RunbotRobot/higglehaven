// #5424 (leaf A of #3042): a client for NCMEC's CyberTipline reporting API
// (https://report.cybertip.org/ispws/documentation/), server to server. Nothing
// calls it yet; leaf B wires the admin's one confirmed "Report" action to it.
//
// The requirement behind the whole path (#3042): the operator never views the
// material. So the client only ever takes bytes the Worker already holds (an
// R2 object) and sends them on; it has no preview, no URL to the content and
// no download. `fileViewedByEsp` is always sent false because it is the truth.
//
// Credentials are Worker secrets the owner enters; no session sees them. The
// secret names are NCMEC_API_USERNAME and NCMEC_API_PASSWORD, and the base
// address is chosen by NCMEC_API_MODE ("production" only when exactly that;
// anything else, or unset, is NCMEC's test service).
import { HttpError } from './http.js';

export const NCMEC_PRODUCTION_BASE = 'https://report.cybertip.org/ispws';
export const NCMEC_TEST_BASE = 'https://exttest.cybertip.org/ispws';

// The codes NCMEC's documentation names; the list is not exhaustive there, so an
// unknown code is still an error and keeps its number.
export const NCMEC_ERROR_NAMES = {
  2000: 'authentication required',
  4110: 'malformed report XML',
  4200: 'malformed file',
  5101: 'report already retracted',
  5102: 'report already finished',
};

export function ncmecConfigured(env) {
  return !!env.NCMEC_API_USERNAME && !!env.NCMEC_API_PASSWORD;
}

export function ncmecBaseUrl(env) {
  return env.NCMEC_API_MODE === 'production' ? NCMEC_PRODUCTION_BASE : NCMEC_TEST_BASE;
}

export function xmlEscape(text) {
  return String(text).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
}

function tagText(xml, tag) {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml || '');
  return match ? match[1].trim() : null;
}

function basicAuth(env) {
  return `Basic ${btoa(`${env.NCMEC_API_USERNAME}:${env.NCMEC_API_PASSWORD}`)}`;
}

// A failure carries what leaf B shows on the row ("has NOT been sent, and why")
// and what NCMEC support asks for (the Request-ID). Never the response body,
// which can echo submitted detail.
export class NcmecError extends HttpError {
  constructor(message, { code = null, requestId = null, httpStatus = null } = {}) {
    super(message, 502);
    this.name = 'NcmecError';
    this.ncmecCode = code;
    this.requestId = requestId;
    this.httpStatus = httpStatus;
  }
}

// #5427: a plain, honest User-Agent on every call (a service that sits behind a network filter may refuse a request with none).
export const NCMEC_USER_AGENT = 'higglehaven-reporting/1.0';

// #5427: a call to /status with NO login at all, so a refusal by NCMEC's network (before it looks at any login) can be told from a refusal of
// the entered account. Answers only { reached, httpStatus, requestId }: never a body. 401 means NCMEC was reached from our servers and asked for a login.
export async function ncmecProbeWithoutLogin(env, { fetchImpl = fetch } = {}) {
  try {
    const response = await fetchImpl(`${ncmecBaseUrl(env)}/status`, { method: 'GET', headers: { 'user-agent': NCMEC_USER_AGENT } });
    await response.text().catch(() => '');
    return { reached: true, httpStatus: response.status, requestId: response.headers.get('request-id') };
  } catch {
    return { reached: false, httpStatus: null, requestId: null };
  }
}

async function ncmecCall(env, method, path, { body, headers = {}, fetchImpl = fetch } = {}) {
  if (!ncmecConfigured(env)) throw new NcmecError('NCMEC credentials are not configured');
  let response;
  try {
    response = await fetchImpl(`${ncmecBaseUrl(env)}${path}`, {
      method,
      headers: { authorization: basicAuth(env), 'user-agent': NCMEC_USER_AGENT, ...headers },
      body,
    });
  } catch {
    throw new NcmecError('NCMEC could not be reached');
  }
  const requestId = response.headers.get('request-id');
  const xml = await response.text().catch(() => '');
  const rawCode = tagText(xml, 'responseCode');
  const code = rawCode === null ? null : Number(rawCode);
  if (!response.ok || code !== 0) {
    const name = NCMEC_ERROR_NAMES[code];
    throw new NcmecError(
      name ? `NCMEC refused it: ${name} (${code})` : `NCMEC refused it${code === null ? '' : ` (code ${code})`}`,
      { code, requestId, httpStatus: response.status },
    );
  }
  return { requestId, xml };
}

// GET /status: checks the connection and the credentials.
export async function ncmecStatus(env, opts) {
  const { requestId } = await ncmecCall(env, 'GET', '/status', opts);
  return { ok: true, requestId };
}

// POST /submit: opens a report. `reportXml` is the whole <report> document.
export async function ncmecSubmit(env, reportXml, opts = {}) {
  const { requestId, xml } = await ncmecCall(env, 'POST', '/submit', {
    ...opts, body: reportXml, headers: { 'content-type': 'text/xml; charset=utf-8' },
  });
  const reportId = tagText(xml, 'reportId');
  if (!reportId) throw new NcmecError('NCMEC answered without a report id', { code: 0, requestId });
  return { reportId, requestId };
}

// POST /upload: multipart `id` and `file`. `file` is a Blob (an R2 object read
// inside the Worker); it is never offered to a browser.
export async function ncmecUpload(env, reportId, file, fileName, opts = {}) {
  const form = new FormData();
  form.set('id', String(reportId));
  form.set('file', file, fileName || 'file');
  const { requestId, xml } = await ncmecCall(env, 'POST', '/upload', { ...opts, body: form });
  const fileId = tagText(xml, 'fileId');
  if (!fileId) throw new NcmecError('NCMEC answered without a file id', { code: 0, requestId });
  return { fileId, requestId };
}

// POST /fileinfo: details for one uploaded file. fileViewedByEsp is false by
// construction: no person here opens the material.
export async function ncmecFileInfo(env, { reportId, fileId, originalFileName, details }, opts = {}) {
  const parts = [`<reportId>${xmlEscape(reportId)}</reportId>`, `<fileId>${xmlEscape(fileId)}</fileId>`];
  if (originalFileName) parts.push(`<originalFileName>${xmlEscape(originalFileName)}</originalFileName>`);
  parts.push('<fileViewedByEsp>false</fileViewedByEsp>');
  if (details) parts.push(`<details>${xmlEscape(details)}</details>`);
  const { requestId } = await ncmecCall(env, 'POST', '/fileinfo', {
    ...opts, body: `<?xml version="1.0" encoding="UTF-8"?><fileDetails>${parts.join('')}</fileDetails>`,
    headers: { 'content-type': 'text/xml; charset=utf-8' },
  });
  return { requestId };
}

async function formCall(env, path, reportId, opts) {
  const form = new FormData();
  form.set('id', String(reportId));
  const { requestId } = await ncmecCall(env, 'POST', path, { ...opts, body: form });
  return { requestId };
}

// POST /finish: nothing can be added afterwards and it cannot be cancelled.
export const ncmecFinish = (env, reportId, opts) => formCall(env, '/finish', reportId, opts);
// POST /retract: cancels an unfinished report.
export const ncmecRetract = (env, reportId, opts) => formCall(env, '/retract', reportId, opts);
