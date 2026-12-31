// Cloudflare Pages Function — UAP experience report intake (Phase 1: text)
// POST /api/report  body: { sighting_datetime, location_text, latitude, longitude,
//   direction, duration, object_description, account, contact_name, contact_email,
//   contact_phone, may_contact, _hp (honeypot), cf_turnstile_response }
//
// Verifies Turnstile, writes a case to D1, emails Josh a new-case alert via Zoho.
// Secrets: TURNSTILE_SECRET, ZOHO_CLIENT_ID/SECRET/REFRESH_TOKEN/ACCOUNT_ID
// D1 binding: CASES_DB

import { getZohoAccessToken, sendZohoMail, type ZohoEnv } from '../_shared/zoho';
import { checkRateLimit, getClientIp } from '../_shared/ratelimit';
import { createUploadToken } from '../_shared/uploadtoken';

interface Env extends ZohoEnv {
  CASES_DB: D1Database;
  TURNSTILE_SECRET: string;
}

const NOTIFY_TO = 'joshrutledge@ourmysticjourneys.com';

function json(data: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function esc(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Verify a Cloudflare Turnstile token server-side.
async function verifyTurnstile(secret: string, token: string, ip: string): Promise<boolean> {
  if (!secret || !token) return false;
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  if (ip) form.append('remoteip', ip);
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form,
    });
    const data = await res.json();
    return data.success === true;
  } catch (e) {
    console.error('Turnstile verify error:', e);
    return false;
  }
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;

  let b: Record<string, unknown>;
  try {
    b = await request.json();
  } catch {
    return json({ error: 'Invalid request' }, 400);
  }

  // Honeypot — silently succeed for bots
  if (String(b._hp ?? '').trim()) {
    return json({ success: true, message: 'Thank you.' }, 200);
  }

  const ip = getClientIp(request);

  // Rate limit: 3 reports per hour per IP (checked before Turnstile so
  // tokenless bot spam is counted and throttled too)
  const rateAllowed = await checkRateLimit(env, ip, 'report', 3);
  if (!rateAllowed) {
    return json({ error: 'Too many reports from your address. Please try again later.' }, 429);
  }

  // Turnstile
  const token = String(b.cf_turnstile_response ?? '');
  const ok = await verifyTurnstile(env.TURNSTILE_SECRET, token, ip);
  if (!ok) {
    return json({ error: 'Spam check failed. Please reload and try again.' }, 400);
  }

  // Required: account narrative
  const account = String(b.account ?? '').trim();
  if (account.length < 10) {
    return json({ error: 'Please describe what you experienced (at least a sentence).' }, 400);
  }

  // Optional email sanity check (only if provided)
  const contactEmail = String(b.contact_email ?? '').trim().toLowerCase();
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    return json({ error: 'Please provide a valid email, or leave it blank.' }, 400);
  }

  if (!env.CASES_DB) {
    console.error('CASES_DB binding missing');
    return json({ error: 'Intake is not configured. Please try again later.' }, 500);
  }

  const now = new Date();
  const iso = now.toISOString();
  // Case number: UFW-YYYY-<seq>. Seq derived from a count for the year.
  const year = now.getUTCFullYear();
  let seq = 1;
  try {
    const row = await env.CASES_DB.prepare(
      "SELECT COUNT(*) AS n FROM cases WHERE case_number LIKE ?"
    ).bind(`UFW-${year}-%`).first<{ n: number }>();
    seq = (row?.n ?? 0) + 1;
  } catch (e) {
    console.error('count error', e);
  }
  const caseNumber = `UFW-${year}-${String(seq).padStart(4, '0')}`;

  const ipHash = ip ? await sha256Hex(ip + iso.slice(0, 10)) : null;
  const mayContact = b.may_contact ? 1 : 0;

  const clip = (v: unknown, n: number) => {
    const s = v == null ? null : String(v).trim();
    return s ? s.slice(0, n) : null;
  };
  const num = (v: unknown) => {
    const n = parseFloat(String(v));
    return Number.isFinite(n) ? n : null;
  };

  let caseId: number | null = null;

  try {
    await env.CASES_DB.prepare(
      `INSERT INTO cases (
        case_number, created_at, updated_at,
        sighting_datetime, location_text, latitude, longitude, direction, duration,
        object_description, account,
        contact_name, contact_email, contact_phone, may_contact,
        disposition, submitter_ip_hash, user_agent
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(
      caseNumber, iso, iso,
      clip(b.sighting_datetime, 200), clip(b.location_text, 300),
      num(b.latitude), num(b.longitude),
      clip(b.direction, 100), clip(b.duration, 100),
      clip(b.object_description, 500), account.slice(0, 10000),
      clip(b.contact_name, 100), contactEmail || null, clip(b.contact_phone, 40), mayContact,
      'new', ipHash, clip(request.headers.get('User-Agent'), 300)
    ).run();
    // D1 .run() doesn't return last_row_id reliably; query it back.
    const row = await env.CASES_DB.prepare(
      'SELECT id FROM cases WHERE case_number = ?'
    ).bind(caseNumber).first<{ id: number }>();
    caseId = row?.id ?? null;
  } catch (e) {
    console.error('D1 insert error:', e);
    return json({ error: 'Could not save your report. Please try again later.' }, 500);
  }

  // Best-effort email alert to Josh (never blocks a successful save)
  const hasZoho = env.ZOHO_CLIENT_ID && env.ZOHO_CLIENT_SECRET && env.ZOHO_REFRESH_TOKEN && env.ZOHO_ACCOUNT_ID;
  if (hasZoho) {
    const contactLine = contactEmail || b.contact_name || b.contact_phone
      ? `${esc(String(b.contact_name ?? ''))} ${contactEmail ? '&lt;' + esc(contactEmail) + '&gt;' : ''} ${esc(String(b.contact_phone ?? ''))} ${mayContact ? '(OK to contact)' : '(no-contact)'}`
      : 'Anonymous';
    const html = `<!doctype html><html><body style="font-family:Inter,sans-serif;color:#222;max-width:620px;margin:0 auto;padding:24px;">
      <h2 style="color:#07080d;">New UAP Report — ${esc(caseNumber)}</h2>
      <table style="width:100%;border-collapse:collapse;font-size:15px;">
        <tr><td style="padding:6px 0;font-weight:600;width:130px;">When</td><td>${esc(String(b.sighting_datetime ?? '—'))}</td></tr>
        <tr><td style="padding:6px 0;font-weight:600;">Location</td><td>${esc(String(b.location_text ?? '—'))}${b.latitude ? ` (${esc(String(b.latitude))}, ${esc(String(b.longitude ?? ''))})` : ''}</td></tr>
        <tr><td style="padding:6px 0;font-weight:600;">Direction</td><td>${esc(String(b.direction ?? '—'))}</td></tr>
        <tr><td style="padding:6px 0;font-weight:600;">Duration</td><td>${esc(String(b.duration ?? '—'))}</td></tr>
        <tr><td style="padding:6px 0;font-weight:600;">Object</td><td>${esc(String(b.object_description ?? '—'))}</td></tr>
        <tr><td style="padding:6px 0;font-weight:600;vertical-align:top;">Contact</td><td>${contactLine}</td></tr>
      </table>
      <h3 style="margin-top:20px;">Account</h3>
      <p style="white-space:pre-wrap;line-height:1.6;">${esc(account)}</p>
      <p style="color:#888;font-size:12px;margin-top:24px;">Submitted ${esc(iso)} via theufowizard.com/report</p>
    </body></html>`;
    const accessToken = await getZohoAccessToken(env);
    if (accessToken) {
      context.waitUntil(
        sendZohoMail(env, accessToken, {
          to: NOTIFY_TO,
          subject: `[UFO Wizard] New report ${caseNumber}`,
          html,
        }).then(() => undefined)
      );
    }
  }

  // Lets this submitter (and only them) attach evidence files to this case
  const uploadToken = caseId ? await createUploadToken(env.TURNSTILE_SECRET, caseId) : null;

  return json({ success: true, case_id: caseId, upload_token: uploadToken, case_number: caseNumber, message: 'Report received.' }, 200);
};
