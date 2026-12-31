# TheUFOWizard.com — Project Context for Claude Code

## What this is
Josh Rutledge's MUFON UFO-investigation website. Astro static site + Cloudflare Pages Functions, deployed from this repo to Cloudflare Pages. Separate brand from Mystic Journeys (OurMysticJourneys.com), though both are owned by Josh and share some infrastructure.

## Tech stack
- **Astro 7** static site generator (SSG). Output: `dist/`. Node >=22.
- **Cloudflare Pages** hosting + **Pages Functions** (in `functions/`).
- **Cloudflare D1** (SQLite at edge) — binding `CASES_DB`, database `theufowizard-cases` (id `3deba8d7-a11e-4912-8dba-5524a2452fa1`). Schema in `schema-cases.sql`.
- **Cloudflare R2** (object storage) — binding `EVIDENCE_BUCKET`, bucket `theufowizard-evidence`. Private, no public access.
- **Cloudflare Turnstile** — spam protection on all public form endpoints. Sitekey `0x4AAAAAAGdCMbUnQ2fEC0SI`. Secret in Pages secret `TURNSTILE_SECRET`.
- **Zoho Mail API** — email sending for contact form + report alerts. Secrets: `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN`, `ZOHO_ACCOUNT_ID`. FROM/TO: `joshrutledge@ourmysticjourneys.com`.
- **Printify API** — store products proxy. Secret `PRINTIFY_API_TOKEN`. Shop ID `15504345`. Pop-Up Store: `theufowizard.printify.me`.
- **GitHub** repo: `Spocktology/theufowizard`, branch `main`.

## Build & deploy commands
```bash
npm run build          # Astro build → dist/
npx wrangler pages deploy dist --project-name theufowizard   # deploy to CF Pages
```
- Always build before deploy.
- A new Cloudflare secret (via `wrangler pages secret put`) requires a redeploy to take effect in Functions.
- R2/D1 bindings in `wrangler.jsonc` also require a redeploy to take effect.

## Git workflow
- Branch: `main`. Push with `git push origin main`.
- On Windows, foreground `git push` can time out; if it does, retry or use background.
- `git config`: user `Josh Rutledge`, email `spocktology@gmail.com`, credential.helper `store`.

## Project structure
```
src/
  layouts/Layout.astro     # nav, footer, <head>, GA4 tag, global styles
  pages/                   # Astro pages (one .astro per route)
    index.astro            # home (tool cards, CTA)
    about.astro            # about + "Other Side" Mystic Journeys cross-link
    contact.astro          # contact form (Turnstile + honeypot)
    report.astro           # UAP sighting intake form (Turnstile + file uploads)
    research.astro         # research tools cards
    press-kit.astro        # press kit (logo + headshot downloads)
    speaking.astro         # speaking engagements
    store/                 # Printify store + policy pages + /fi (passcode-gated)
    sat-flare-checker.astro, sat-or-ufo.astro, evidence-lab.astro,
    ley-lines-globe.astro, ufo-disclosure-timeline.astro  # iframe wrappers
    404.astro
  styles/global.css        # design tokens, shared styles
functions/
  _middleware.ts           # 301 redirect satorufo.com → /sat-or-ufo
  _shared/
    zoho.ts                # Zoho Mail OAuth + send helper
    ratelimit.ts           # D1-backed sliding-window rate limiter
  api/
    contact.ts             # contact form handler (Turnstile + rate limit)
    report.ts              # UAP report intake (Turnstile + D1 + email alert)
    upload.ts              # evidence file upload to R2 (rate limited)
    products.ts            # Printify product proxy (edge cached)
public/
  images/                  # logo, favicon, headshot assets
  favicon.ico, favicon.svg, robots.txt
wrangler.jsonc             # CF Pages config (D1 + R2 bindings)
schema-cases.sql           # D1 schema (cases + case_files + rate_limits tables)
DNS-CUTOVER.md             # pending DNS cutover instructions
```

## Interactive tools = iframes of GitHub Pages (do NOT rebuild)
Each tool is a separate `Spocktology` repo on GitHub Pages, embedded via a full-viewport iframe:
- Sat Flare Checker → `spocktology.github.io/satellite-flare-check/`
- Sat or UFO → `spocktology.github.io/sat-or-ufo/`
- Evidence Lab → `spocktology.github.io/Evidence-Lab/`
- Ley Lines Globe → `spocktology.github.io/leylineglobe/`
- UAP Disclosure Timeline → `spocktology.github.io/uapdisclosuretimeline/`
- iframes using geolocation need `allow="geolocation; fullscreen"`.
- Use trailing slash in iframe `src` (no-slash 301-redirects).
- Cesium/WebGL globes render black for several seconds while tiles load — that's loading, not broken.

## Adding a new iframe tool — update ALL touchpoints
1. New wrapper page `src/pages/<tool>.astro` (copy an existing one; `fullViewport={true}`, iframe `src` with trailing slash, `allow` attrs).
2. Nav "Tools" dropdown in `Layout.astro`.
3. Footer "Tools" list in `Layout.astro`.
4. Home page tool cards in `index.astro`.
5. Research page tool cards in `research.astro`.

## Security: all public endpoints MUST have Turnstile + rate limiting
This was exploited on the sister site (OurMysticJourneys.com) — bots used unauthenticated forms as email relays. Every endpoint that triggers email or DB writes must have:
1. **Turnstile** (invisible bot challenge) — widget on form + server-side siteverify. Exception: `/api/upload` requires a signed `X-Upload-Token` instead, which `/api/report` issues after its Turnstile check (`_shared/uploadtoken.ts`).
2. **IP rate limiting** — `_shared/ratelimit.ts`, D1-backed sliding window. Checked BEFORE Turnstile. Fails open on D1 errors.
3. **Honeypot** (`_hp` field) + input validation.
- Protected: `/api/contact` (3/hr), `/api/report` (3/hr), `/api/upload` (10/hr).
- `/api/products` (Printify proxy) is read-only, no protection needed.
- D1 `rate_limits` table: `(ip, action, created_at)`.

## Case intake system (Phases 1-2 built, Phase 3 planned)
- Phase 1: text submissions → D1 + email alert to Josh. Case numbers `UFW-YYYY-NNNN`.
- Phase 2: evidence file uploads (photos/videos) to R2. Max 10 files, 100MB each. Allowed: JPEG/PNG/WebP/HEIC/AVIF/GIF, MP4/MOV/WebM. R2 objects stored with `Content-Disposition: attachment` (never executes). Random opaque keys.
- Phase 3 (planned): admin dashboard behind Cloudflare Access (Zero Trust). Needs Josh to enable CF Access in dashboard. List/detail/signed-URL previews/set disposition.

## Printify store gotchas
- Product API `id` is Mongo hex; Pop-Up Store URL uses numeric `external.id`. Build links as `{POPUP}/product/{p.external.id}` — using API `id` 404s.
- Public filter: keep products with `external.id` AND `visible !== false`.
- Private/gated: `PRIVATE_PRODUCT_IDS` set of API ids; include only when `?passcode=` matches `FI_PASSCODE` secret. Gated page `/store/fi` is NOT in nav/footer.
- Category detection from title: Hoodie|Fleece→Hoodies; T-Shirt|Tee→T-Shirts; Beanie|Cap|Hat→Headwear.
- Edge cache: bump the `vN` suffix in the synthetic cache key after changing response shape/logic.

## Astro front-end gotchas
- `<style>` is SCOPED by default. Styles targeting DOM created by inline `<script>` need `<style is:global>`.
- CSS grid: use `repeat(N, minmax(0, 1fr))` not `repeat(N, 1fr)` — otherwise wide content blows out the grid.
- Inline scripts that must run verbatim need `is:inline` or Astro bundles/transforms them.
- Import depth: nested pages import layout via `../../layouts/Layout.astro` (not `../`).

## Cloudflare account
- Account ID: `7841a4c1cfef87e3c060ae36a73fb312`
- Pages project: `theufowizard`
- Live URL: `theufowizard.pages.dev` (DNS cutover to theufowizard.com still pending)
- GA4 tag: `G-1576DVPMM6` (in Layout.astro `<head>`)
- The wrangler OAuth token CAN create Turnstile widgets and R2 buckets via API, but CANNOT create CF zones or set Pages secrets via REST API — use the wrangler CLI for those.

## Zoho Mail gotchas
- OAuth grant codes are SINGLE-USE. Exchange in one session; capture the full refresh token + account ID.
- Account ID: `1878637000000008002` (isDefaultAccount).
- FROM/TO: `joshrutledge@ourmysticjourneys.com` (no mailbox on theufowizard.com domain).

## DNS cutover (still pending)
- Domains `theufowizard.com` and `satorufo.com` are still on Zoho nameservers.
- Cutover: add both as CF zones (dashboard only), switch NS to CF, add as Pages custom domains.
- See `DNS-CUTOVER.md` for full steps.
