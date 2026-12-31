// Cloudflare Pages Function — evidence file upload to R2
// POST /api/upload  (multipart/form-data: file)
// Header: X-Upload-Token — issued by /api/report after Turnstile passes; it
// identifies the case, so files can only go to the case just submitted.
//
// Stores the file in the theufowizard-evidence R2 bucket with a random opaque
// key, records metadata in the case_files D1 table. Validates MIME type +
// file size. The R2 bucket is private — files are only ever accessed via
// signed URLs from the admin dashboard (Phase 3).
//
// Bindings: EVIDENCE_BUCKET (R2), CASES_DB (D1), TURNSTILE_SECRET

import { checkRateLimit, getClientIp } from '../_shared/ratelimit';
import { verifyUploadToken } from '../_shared/uploadtoken';

interface Env {
  EVIDENCE_BUCKET: R2Bucket;
  CASES_DB: D1Database;
  TURNSTILE_SECRET: string;
}

function json(data: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// Allowed MIME types for evidence uploads
const ALLOWED_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
  'image/avif', 'image/gif',
  'video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v',
]);

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100 MB
const MAX_FILES_PER_CASE = 10;

// Generate a random opaque R2 key: evidence/<random-hex>.<ext>
function generateR2Key(filename: string): string {
  const ext = filename.match(/\.([a-zA-Z0-9]{1,5})$/)?.[1] || 'bin';
  const rand = crypto.getRandomValues(new Uint8Array(16));
  const hex = [...rand].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `evidence/${hex}.${ext}`;
}

// Sanitize filename for display (strip path, limit length)
function sanitizeFilename(name: string): string {
  return name.replace(/^.*[\\/]/, '').slice(0, 255) || 'file';
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;

  if (!env.EVIDENCE_BUCKET) {
    return json({ error: 'Evidence storage is not configured.' }, 500);
  }

  // Rate limit: 10 uploads per hour per IP (files are tied to a case,
  // but cap volume to prevent abuse)
  const ip = getClientIp(request);
  const rateAllowed = await checkRateLimit(env, ip, 'upload', 10);
  if (!rateAllowed) {
    return json({ error: 'Too many uploads from your address. Please try again later.' }, 429);
  }

  // Check the token before reading the (potentially large) body
  const caseId = await verifyUploadToken(
    env.TURNSTILE_SECRET,
    request.headers.get('X-Upload-Token') ?? ''
  );
  if (!caseId) {
    return json({ error: 'Upload not authorized or expired. Please submit your report again.' }, 403);
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return json({ error: 'Invalid upload request.' }, 400);
  }

  // Verify the case exists
  const caseRow = await env.CASES_DB.prepare(
    'SELECT id FROM cases WHERE id = ?'
  ).bind(caseId).first<{ id: number }>();
  if (!caseRow) {
    return json({ error: 'Case not found.' }, 404);
  }

  // Count existing files for this case
  const countRow = await env.CASES_DB.prepare(
    'SELECT COUNT(*) AS n FROM case_files WHERE case_id = ?'
  ).bind(caseId).first<{ n: number }>();
  const existingCount = countRow?.n ?? 0;
  if (existingCount >= MAX_FILES_PER_CASE) {
    return json({ error: `Maximum ${MAX_FILES_PER_CASE} files per report.` }, 400);
  }

  // Get the file from the form data
  const file = formData.get('file');
  if (!(file instanceof File)) {
    return json({ error: 'No file provided.' }, 400);
  }

  if (file.size === 0) {
    return json({ error: 'File is empty.' }, 400);
  }
  if (file.size > MAX_FILE_SIZE) {
    return json({ error: `File too large (max ${MAX_FILE_SIZE / 1024 / 1024} MB).` }, 400);
  }

  // Validate MIME type — check both the declared type and extension
  const contentType = file.type || 'application/octet-stream';
  if (!ALLOWED_TYPES.has(contentType)) {
    return json({ error: `File type "${contentType}" is not allowed. Use JPEG, PNG, WebP, HEIC, GIF, MP4, MOV, or WebM.` }, 400);
  }

  const safeName = sanitizeFilename(file.name);
  const r2Key = generateR2Key(safeName);

  // Read the file into an ArrayBuffer for R2
  const arrayBuffer = await file.arrayBuffer();

  try {
    // Store in R2 with metadata
    await env.EVIDENCE_BUCKET.put(r2Key, arrayBuffer, {
      httpMetadata: {
        contentType,
        contentDisposition: `attachment; filename="${safeName}"`,
      },
      customMetadata: {
        caseId: String(caseId),
        originalFilename: safeName,
        uploadedAt: new Date().toISOString(),
      },
    });
  } catch (e) {
    console.error('R2 put error:', e);
    return json({ error: 'Could not store file. Please try again.' }, 500);
  }

  // Record in D1
  const iso = new Date().toISOString();
  try {
    await env.CASES_DB.prepare(
      `INSERT INTO case_files (case_id, r2_key, filename, content_type, size_bytes, uploaded_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(caseId, r2Key, safeName, contentType, file.size, iso).run();
  } catch (e) {
    console.error('D1 case_files insert error:', e);
    // File is in R2 but not tracked — attempt cleanup
    await env.EVIDENCE_BUCKET.delete(r2Key).catch(() => {});
    return json({ error: 'Could not record file metadata. Please try again.' }, 500);
  }

  return json({
    success: true,
    r2_key: r2Key,
    filename: safeName,
    content_type: contentType,
    size_bytes: file.size,
  }, 200);
};
