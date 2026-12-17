import { describe, expect, it, vi } from 'vitest';
import {
  NcmecError, ncmecBaseUrl, ncmecConfigured, ncmecFileInfo, ncmecFinish, ncmecRetract, ncmecStatus, ncmecSubmit, ncmecUpload,
  NCMEC_PRODUCTION_BASE, NCMEC_TEST_BASE,
} from './lib/ncmec-client.js';

const env = { NCMEC_API_USERNAME: 'u', NCMEC_API_PASSWORD: 'p' };
const reply = (xml, { status = 200, requestId = 'req-1' } = {}) =>
  vi.fn(async () => new Response(xml, { status, headers: { 'Request-ID': requestId } }));
const ok = (extra = '') => `<reportResponse><responseCode>0</responseCode>${extra}</reportResponse>`;

describe('NCMEC client (#5424)', () => {
  it('chooses the test service unless production is named exactly', () => {
    expect(ncmecBaseUrl({})).toBe(NCMEC_TEST_BASE);
    expect(ncmecBaseUrl({ NCMEC_API_MODE: 'prod' })).toBe(NCMEC_TEST_BASE);
    expect(ncmecBaseUrl({ NCMEC_API_MODE: 'production' })).toBe(NCMEC_PRODUCTION_BASE);
    expect(ncmecConfigured({})).toBe(false);
    expect(ncmecConfigured(env)).toBe(true);
  });

  it('refuses without credentials and makes no call', async () => {
    const fetchImpl = reply(ok());
    await expect(ncmecStatus({}, { fetchImpl })).rejects.toBeInstanceOf(NcmecError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('status sends basic auth and keeps the Request-ID', async () => {
    const fetchImpl = reply(ok());
    const out = await ncmecStatus(env, { fetchImpl });
    expect(out).toEqual({ ok: true, requestId: 'req-1' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`${NCMEC_TEST_BASE}/status`);
    expect(init.headers.authorization).toBe(`Basic ${btoa('u:p')}`);
  });

  it('submit returns the report id; upload returns the file id', async () => {
    const submit = reply(ok('<reportId>77</reportId>'));
    expect(await ncmecSubmit(env, '<report/>', { fetchImpl: submit })).toEqual({ reportId: '77', requestId: 'req-1' });
    expect(submit.mock.calls[0][1].body).toBe('<report/>');
    const upload = reply(ok('<reportId>77</reportId><fileId>f-9</fileId>'));
    const out = await ncmecUpload(env, '77', new Blob(['x']), 'a.png', { fetchImpl: upload });
    expect(out.fileId).toBe('f-9');
    const form = upload.mock.calls[0][1].body;
    expect(form.get('id')).toBe('77');
    expect(form.get('file').name).toBe('a.png');
  });

  it('fileinfo always says the material was not viewed and escapes text', async () => {
    const fetchImpl = reply(ok());
    await ncmecFileInfo(env, { reportId: '77', fileId: 'f-9', originalFileName: 'a<b>.png' }, { fetchImpl });
    const body = fetchImpl.mock.calls[0][1].body;
    expect(body).toContain('<fileViewedByEsp>false</fileViewedByEsp>');
    expect(body).not.toContain('true');
    expect(body).toContain('a&lt;b&gt;.png');
  });

  it('finish and retract post the id', async () => {
    for (const [fn, path] of [[ncmecFinish, '/finish'], [ncmecRetract, '/retract']]) {
      const fetchImpl = reply(ok());
      await fn(env, '77', { fetchImpl });
      expect(fetchImpl.mock.calls[0][0]).toBe(`${NCMEC_TEST_BASE}${path}`);
      expect(fetchImpl.mock.calls[0][1].body.get('id')).toBe('77');
    }
  });

  it('names known error codes, keeps the Request-ID and never echoes the body', async () => {
    const fetchImpl = reply('<reportResponse><responseCode>5102</responseCode><responseDescription>secret detail</responseDescription></reportResponse>', { requestId: 'req-9' });
    const err = await ncmecFinish(env, '77', { fetchImpl }).catch((e) => e);
    expect(err).toBeInstanceOf(NcmecError);
    expect(err.ncmecCode).toBe(5102);
    expect(err.requestId).toBe('req-9');
    expect(err.message).toContain('already finished');
    expect(err.message).not.toContain('secret detail');
  });

  it('an unknown code, an HTTP failure and a network failure are all errors', async () => {
    const unknown = await ncmecStatus(env, { fetchImpl: reply('<r><responseCode>9999</responseCode></r>') }).catch((e) => e);
    expect(unknown.ncmecCode).toBe(9999);
    const http = await ncmecStatus(env, { fetchImpl: reply('bad gateway', { status: 502 }) }).catch((e) => e);
    expect(http.httpStatus).toBe(502);
    const net = await ncmecStatus(env, { fetchImpl: vi.fn(async () => { throw new Error('boom'); }) }).catch((e) => e);
    expect(net.message).toBe('NCMEC could not be reached');
  });

  it('submit without a report id in the answer is an error', async () => {
    await expect(ncmecSubmit(env, '<report/>', { fetchImpl: reply(ok()) })).rejects.toBeInstanceOf(NcmecError);
  });
});
