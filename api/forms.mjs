import { createHash } from 'node:crypto';

const inbox = 'info@catorstreet.com';
const enquiry = ['name', 'email', 'phone', 'interested_in', 'message'];
const repair = [
  'property_address', 'property_postcode', 'tenant_name', 'email', 'phone',
  'preferred_contact_method', 'best_time_to_contact', 'issue_category', 'property_location',
  'date_time_noticed', 'date_noticed_not_sure', 'issue_description', 'is_ongoing',
  'urgency_impact', 'actions_already_taken', 'access_availability',
  'permission_to_enter_if_absent', 'pets_and_access_notes', 'declaration_confirmed'
];
const requiredRepair = ['property_address', 'property_postcode', 'tenant_name', 'phone',
  'issue_category', 'property_location', 'issue_description', 'is_ongoing'];
const fail = (status, error) => Response.json({ ok: false, error }, { status });

// Best-effort burst control per warm function instance. No addresses or form data stored.
const attempts = new Map();
function limited(ip) {
  const now = Date.now();
  for (const [key, entry] of attempts) {
    if (entry.until <= now) attempts.delete(key);
  }
  if (!attempts.has(ip)) {
    if (attempts.size >= 5000) return true;
    attempts.set(ip, { count: 0, until: now + 60000 });
  }
  return ++attempts.get(ip).count > 5;
}

async function attachment(file) {
  if (!file || !file.size) return undefined;
  const bytes = Buffer.from(await file.arrayBuffer());
  const head = bytes.subarray(0, 12).toString('hex');
  const brand = bytes.toString('ascii', 8, 12);
  let ext;
  if (head.startsWith('ffd8ff')) ext = 'jpg';
  else if (head.startsWith('89504e470d0a1a0a')) ext = 'png';
  else if (head.startsWith('52494646') && brand === 'WEBP') ext = 'webp';
  else if (head.startsWith('1a45dfa3')) ext = 'webm';
  else if (bytes.toString('ascii', 4, 8) === 'ftyp') {
    if (['heic', 'heix', 'hevc', 'hevx'].includes(brand)) ext = 'heic';
    else if (['mif1', 'msf1'].includes(brand)) ext = 'heif';
    else if (brand === 'qt  ') ext = 'mov';
    else if (/^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(brand)) ext = 'mp4';
  }
  return ext ? [{ filename: 'repair.' + ext, content: bytes.toString('base64') }] : null;
}

async function send(key, message) {
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + process.env.RESEND_API_KEY,
        'Content-Type': 'application/json',
        'Idempotency-Key': key
      },
      body: JSON.stringify({ from: process.env.RESEND_FROM, ...message }),
      signal: AbortSignal.timeout(10000)
    });
    return response.ok && Boolean((await response.json()).id);
  } catch {
    return false;
  }
}

export default {
  async fetch(request) {
    if (request.method !== 'POST') return fail(405, 'Please use the website form.');
    const origin = request.headers.get('origin');
    if (origin !== new URL(request.url).origin) return fail(403, 'Please reload the form and try again.');
    if (!request.headers.get('content-type')?.startsWith('multipart/form-data;')) {
      return fail(415, 'Please use the website form.');
    }
    if (limited(request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for'))) {
      return fail(429, 'Please wait a minute before trying again.');
    }
    let form;
    try {
      form = await request.formData();
    } catch {
      return fail(400, 'Please check the form and try again.');
    }
    const isRepair = form.get('kind') === 'repair';
    const fields = isRepair ? repair : enquiry;
    const required = isRepair ? requiredRepair : ['name', 'message'];
    const email = form.get('email');
    const id = form.get('submission_id');
    const file = form.get('attachment');
    if (form.get('_honey') || (!isRepair && form.get('kind') !== 'contact') ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ||
        typeof email !== 'string' || email.length > 254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email) ||
        required.some(field => !String(form.get(field) || '').trim()) ||
        (isRepair && form.get('declaration_confirmed') !== 'Confirmed') ||
        [...form].some(([key, value]) => key !== 'attachment' && (typeof value !== 'string' || value.length > 10000))) {
      return fail(400, 'Please check your email address and all required fields.');
    }
    if (form.getAll('attachment').length > 1 || (file && (!isRepair || typeof file === 'string' || file.size > 4000000))) {
      return fail(400, 'Please attach one photo or video up to 4 MB.');
    }
    const attachments = await attachment(file);
    if (attachments === null) return fail(400, 'Please choose a supported photo or video.');
    if (!process.env.RESEND_API_KEY || !process.env.RESEND_FROM) {
      return fail(503, 'Online submissions are temporarily unavailable.');
    }

    // A retry of the same submission keeps its reference and Resend idempotency keys.
    const reference = 'CSPS-' + createHash('sha256').update(id).digest('hex').slice(0, 12).toUpperCase();
    const subject = isRepair ? 'Repair report ' + reference : 'New enquiry from catorstreet.com';
    const lines = fields.flatMap(field => form.getAll(field).filter(Boolean).map(value =>
      field.replaceAll('_', ' ') + ': ' + value));
    const accepted = await send('office/' + id, {
      to: inbox, reply_to: email, subject, text: [subject, ...lines].join('\n\n'), attachments
    });
    if (!accepted) return fail(502, 'We could not confirm submission. Please try again.');
    if (!isRepair) return Response.json({ ok: true });

    // Never echo user-supplied content or property details to an unverified address.
    const receiptSent = await send('tenant/' + id, {
      to: email, reply_to: inbox, subject: 'Cator Street repair report ' + reference,
      text: 'Thank you for submitting your repair report to Cator Street Property Services.\n\n' +
        'Your reference is ' + reference + '. Please keep it for your records.\n\n' +
        'If the issue gets worse or becomes urgent, call 07879 308117 and quote this reference.'
    });
    return Response.json({ ok: true, reference, receiptSent });
  }
};
