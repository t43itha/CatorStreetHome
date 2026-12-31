import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import forms from '../api/forms.mjs';

const origin = 'https://forms.example.org';
const sender = 'website@example.org';
const email = 'tenant@example.org';
const repair = {
  kind: 'repair', tenant_name: 'Test Tenant', property_address: '12 Example Road',
  property_postcode: 'ME4 6BE', phone: '07700900000', issue_category: 'Leak / water',
  property_location: 'Kitchen', issue_description: 'Leaking tap', is_ongoing: 'Yes',
  declaration_confirmed: 'Confirmed'
};
const contact = { kind: 'contact', name: 'Test User', message: 'Please call me' };
let ip = 0;

async function submit(t, fields, { statuses = [], configured = true } = {}) {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = {
    ...env,
    M365_TENANT_ID: '11111111-1111-4111-8111-111111111111',
    M365_CLIENT_ID: '22222222-2222-4222-8222-222222222222',
    M365_CLIENT_SECRET: configured ? 'test-secret' : '', M365_SENDER: sender
  };
  const messages = [];
  const network = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://login.microsoftonline.com/')) {
      return Response.json({ access_token: 'test-token', expires_in: 3600 });
    }
    messages.push(JSON.parse(options.body).message);
    return new Response(null, { status: statuses[messages.length - 1] ?? 202 });
  });
  const body = new FormData();
  for (const [key, value] of Object.entries({ email, submission_id: randomUUID(), ...fields })) {
    body.set(key, value);
  }
  const response = await forms.fetch(new Request(origin + '/api/forms', {
    method: 'POST', headers: { origin, 'x-real-ip': '192.0.2.' + ++ip }, body
  }));
  for (const { arguments: [url, options] } of network.mock.calls) {
    assert.equal(options.method, 'POST');
    if (new URL(url).hostname === 'login.microsoftonline.com') {
      const params = new URLSearchParams(options.body);
      assert.equal(params.get('grant_type'), 'client_credentials');
      assert.equal(params.get('scope'), 'https://graph.microsoft.com/.default');
      assert.equal(params.get('client_secret'), 'test-secret');
    } else {
      assert.equal(decodeURIComponent(String(url)), 'https://graph.microsoft.com/v1.0/users/' + sender + '/sendMail');
      assert.equal(new Headers(options.headers).get('authorization'), 'Bearer test-token');
    }
  }
  return { status: response.status, result: await response.json(), messages, calls: network.mock.callCount() };
}

test('enquiry goes only to the office with the visitor as reply-to', async t => {
  const { result, messages, calls } = await submit(t, contact);
  assert.equal(result.ok, true);
  assert.equal(calls, 2);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].toRecipients[0].emailAddress.address, 'info@catorstreet.com');
  assert.equal(messages[0].replyTo[0].emailAddress.address, email);
  assert.ok(messages[0].body.content.includes(contact.message));
});

test('repair sends the photo to the office and only a reference to the tenant', async t => {
  const bytes = Buffer.from('89504e470d0a1a0a', 'hex');
  const attachment = new File([bytes], 'test.png', { type: 'image/png' });
  const { result, messages: [office, receipt] } = await submit(t, { ...repair, attachment });
  assert.equal(result.ok, true);
  assert.equal(result.receiptSent, true);
  assert.match(result.reference, /^CSPS-/);
  assert.ok(office.subject.includes(result.reference));
  assert.equal(office.attachments[0].contentBytes, bytes.toString('base64'));
  assert.equal(receipt.toRecipients[0].emailAddress.address, email);
  assert.ok(receipt.body.content.includes(result.reference));
  assert.ok(!receipt.attachments?.length);
  assert.doesNotMatch(receipt.body.content, /12 Example Road|Leaking tap|07700900000/);
});

test('office rejection prevents a tenant receipt', async t => {
  const { result, messages } = await submit(t, repair, { statuses: [403] });
  assert.equal(result.ok, false);
  assert.equal(messages.length, 1);
});

test('receipt rejection keeps the accepted report and reference', async t => {
  const { result } = await submit(t, repair, { statuses: [202, 429] });
  assert.equal(result.ok, true);
  assert.equal(result.receiptSent, false);
  assert.match(result.reference, /^CSPS-/);
});

test('missing credentials fail before sending', async t => {
  const { status, calls } = await submit(t, contact, { configured: false });
  assert.equal(status, 503);
  assert.equal(calls, 0);
});

test('oversized attachment fails before sending', async t => {
  const bytes = Buffer.alloc(2_900_001);
  bytes.write('89504e470d0a1a0a', 'hex');
  const attachment = new File([bytes], 'test.png', { type: 'image/png' });
  const { status, calls } = await submit(t, { ...repair, attachment });
  assert.ok(status === 400 || status === 413);
  assert.equal(calls, 0);
});
