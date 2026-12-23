#!/usr/bin/env node
/**
 * Idempotent Cloudflare provisioning for Remember Mark. Runs in GitHub Actions before `wrangler deploy`.
 * Only touches resources named for this project. Never changes nameservers, other zones or other Workers.
 *
 * Env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, ADMIN_EMAILS (comma separated, optional but needed for admin access)
 * Output: wrangler.deploy.jsonc (git-ignored) with real ids and Access settings.
 */
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';

const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim()).filter(Boolean);
const APEX = 'markseverson.net';
const WORKER = 'remember-mark-platform';
const TARGET = process.env.DEPLOY_TARGET || 'preview'; // preview | production
const TAKE_OVER = process.env.TAKE_OVER_APEX === 'yes';
const DOMAIN = TARGET === 'production' ? APEX : `platform.${APEX}`;
const DB_NAME = 'remember-mark-platform';
const BUCKET = 'remember-mark-platform-media';
const ACCESS_APP_NAME = `Remember Mark platform admin (${DOMAIN})`;
if (!['preview', 'production'].includes(TARGET)) { console.error('DEPLOY_TARGET must be preview or production'); process.exit(1); }
if (!TOKEN || !ACCOUNT) { console.error('CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required'); process.exit(1); }

const summary = [];
const note = (s) => { console.log(s); summary.push(s); };

async function cf(method, path, body) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const err = new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(data.errors || data)}`);
    err.status = res.status;
    err.errors = data.errors || [];
    throw err;
  }
  return data.result;
}

// --- never take a hostname from another Worker without the owner's explicit say-so ---
const hostnames = TARGET === 'production' ? [APEX, `www.${APEX}`] : [DOMAIN];
const domains = await cf('GET', `/accounts/${ACCOUNT}/workers/domains`);
for (const h of hostnames) {
  const d = domains.find((x) => x.hostname === h);
  if (d && d.service !== WORKER) {
    if (!TAKE_OVER) {
      console.error(`${h} is attached to Worker "${d.service}". Not taking it over. Re-run with target=production and take_over_apex=yes once the owner has decided.`);
      process.exit(1);
    }
    note(`${h} is attached to "${d.service}" and will move to ${WORKER} (owner chose take_over_apex=yes). The other Worker and its data are left untouched.`);
  }
}

// --- D1 ---
let dbs = await cf('GET', `/accounts/${ACCOUNT}/d1/database?name=${DB_NAME}`);
let db = dbs.find((d) => d.name === DB_NAME);
if (!db) {
  db = await cf('POST', `/accounts/${ACCOUNT}/d1/database`, { name: DB_NAME });
  note(`Created D1 database ${DB_NAME} (${db.uuid})`);
} else note(`D1 database ${DB_NAME} exists (${db.uuid})`);

// --- R2 (optional) ---
let useR2 = true;
try {
  try {
    await cf('GET', `/accounts/${ACCOUNT}/r2/buckets/${BUCKET}`);
    note(`R2 bucket ${BUCKET} exists`);
  } catch (e) {
    if (e.status !== 404 && !e.errors.some((x) => x.code === 10006)) throw e;
    await cf('POST', `/accounts/${ACCOUNT}/r2/buckets`, { name: BUCKET });
    note(`Created R2 bucket ${BUCKET}`);
  }
} catch (e) {
  useR2 = false;
  note(`R2 not available (${e.message.slice(0, 160)}). Media will be stored in D1 instead. Enabling R2 later and redeploying switches new uploads to R2; existing media stays readable only from D1, so decide before importing.`);
}

// --- Access (admin protection) ---
let teamDomain = '';
let aud = '';
try {
  const org = await cf('GET', `/accounts/${ACCOUNT}/access/organizations`);
  teamDomain = org.auth_domain;
  const apps = await cf('GET', `/accounts/${ACCOUNT}/access/apps`);
  let app = apps.find((a) => a.name === ACCESS_APP_NAME);
  // Only the admin pages sit behind the Access login. /api/v1/admin is checked by the Worker itself:
  // it verifies the Access session cookie (RS256 against the team's certs, audience-bound) for browsers,
  // and hashed adm_ keys for import scripts, which an email-only Access policy would otherwise block.
  const destinations = [{ type: 'public', uri: `${DOMAIN}/admin` }];
  if (!app) {
    if (!ADMIN_EMAILS.length) throw new Error('ADMIN_EMAILS repository secret is empty, so no Access policy can be created');
    app = await cf('POST', `/accounts/${ACCOUNT}/access/apps`, {
      name: ACCESS_APP_NAME,
      type: 'self_hosted',
      domain: `${DOMAIN}/admin`,
      destinations,
      session_duration: '24h',
      app_launcher_visible: false,
      policies: [{ name: 'Memorial administrators', decision: 'allow', include: ADMIN_EMAILS.map((email) => ({ email: { email } })) }],
    });
    note(`Created Access application "${ACCESS_APP_NAME}" for ${DOMAIN}/admin`);
  } else note(`Access application "${ACCESS_APP_NAME}" exists`);
  aud = app.aud;
} catch (e) {
  note(`WARNING: Access not configured (${e.message.slice(0, 200)}). Admin pages and admin API will refuse every request until this is fixed.`);
}

// --- write deploy config ---
let cfg = readFileSync('wrangler.jsonc', 'utf8');
cfg = cfg.replace(/"routes": \[[\s\S]*?\],/, `"routes": [${hostnames.map((h) => `{ "pattern": "${h}", "custom_domain": true }`).join(', ')}],`);
cfg = cfg.replace('"PUBLIC_ORIGIN": "https://platform.markseverson.net"', `"PUBLIC_ORIGIN": "https://${DOMAIN}"`);
cfg = cfg.replace('"database_id": "00000000-0000-0000-0000-000000000000"', `"database_id": "${db.uuid}"`);
if (!useR2) cfg = cfg.replace(/"r2_buckets": \[[\s\S]*?\],\n/, '');
cfg = cfg.replace('"ACCESS_TEAM_DOMAIN": ""', `"ACCESS_TEAM_DOMAIN": "${teamDomain}"`).replace('"ACCESS_AUD": ""', `"ACCESS_AUD": "${aud}"`);
writeFileSync('wrangler.deploy.jsonc', cfg);
note(`Wrote wrangler.deploy.jsonc (target: ${TARGET} at ${DOMAIN}, storage: ${useR2 ? 'R2' : 'D1 fallback'}, admin protection: ${aud ? 'Access' : 'NOT configured'})`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Provisioning\n${summary.map((s) => `- ${s}`).join('\n')}\n`);
