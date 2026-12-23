#!/usr/bin/env node
/**
 * Prepare deployment of the existing production memorial only.
 * Fail closed rather than provisioning duplicate databases, Access apps, or preview deployments.
 * No Cloudflare writes are performed here. Existing administrator secrets are preserved.
 */
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';

const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const APEX = 'markseverson.net';
const WORKER = 'remember-mark-platform';
const DB_NAME = 'remember-mark-platform';
const DB_ID = '52c37783-32ce-40fa-9425-2f874e9cb9c0';
const TARGET = process.env.DEPLOY_TARGET || 'production';
if (!TOKEN || !ACCOUNT) throw new Error('CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required');
if (TARGET !== 'production') throw new Error('Preview deployments of the production memorial are disabled');

async function cf(path) {
  const res = await fetch('https://api.cloudflare.com/client/v4' + path, {
    headers: { Authorization: 'Bearer ' + TOKEN },
  });
  const data = await res.json();
  if (!res.ok || !data.success) throw new Error('Read failed: ' + path + ' (' + res.status + ')');
  return data.result;
}

const root = '/accounts/' + ACCOUNT;
const [domains, settings, dbs, org, apps] = await Promise.all([
  cf(root + '/workers/domains'),
  cf(root + '/workers/scripts/' + WORKER + '/settings'),
  cf(root + '/d1/database?name=' + DB_NAME),
  cf(root + '/access/organizations'),
  cf(root + '/access/apps'),
]);

const hosts = domains.filter(d => d.zone_name === APEX && d.service === WORKER && d.enabled !== false).map(d => d.hostname);
if (!hosts.includes(APEX)) throw new Error('Production hostname is not bound to the expected Worker; aborting');
if (!dbs.some(d => d.name === DB_NAME && d.uuid === DB_ID)) throw new Error('Expected production database not found; aborting');
const bindings = settings.bindings || [];
if (!bindings.some(b => b.name === 'DB' && b.type === 'd1' && b.id === DB_ID)) throw new Error('Production D1 binding mismatch; aborting');
if (bindings.some(b => b.type === 'r2_bucket')) throw new Error('Production storage configuration changed; audit required before redeploying');
if (!bindings.some(b => b.name === 'ADMIN_EMAILS' && b.type === 'secret_text')) throw new Error('Existing admin allowlist missing; aborting');

const adminApps = hosts.flatMap(host => apps.filter(a => a.domain === host + '/admin'));
const prodApps = adminApps.filter(a => a.domain === APEX + '/admin');
if (prodApps.length !== 1 || !prodApps[0].aud || !org.auth_domain) throw new Error('Missing or ambiguous production Access application; aborting');
const audiences = [...new Set(adminApps.map(a => a.aud).filter(Boolean))];
const contributorApps = apps.filter(a => a.domain === APEX + '/my-contributions');
if (contributorApps.length > 1 || contributorApps.some(a => !a.aud || audiences.includes(a.aud))) throw new Error('Ambiguous contributor Access application; aborting');
const contributorAudience = contributorApps[0]?.aud || '';
let cfg = readFileSync('wrangler.jsonc', 'utf8');
cfg = cfg.replace(/"routes": \[[\s\S]*?\],/, '"routes": ' + JSON.stringify(hosts.map(pattern => ({pattern, custom_domain: true}))) + ',')
  .replace('"database_id": "00000000-0000-0000-0000-000000000000"', '"database_id": "' + DB_ID + '"')
  .replace('"ACCESS_TEAM_DOMAIN": ""', '"ACCESS_TEAM_DOMAIN": ' + JSON.stringify(org.auth_domain))
  .replace('"ACCESS_AUD": ""', '"ACCESS_AUD": ' + JSON.stringify(audiences.join(',')))
  .replace('"CONTRIBUTOR_ACCESS_AUD": ""', '"CONTRIBUTOR_ACCESS_AUD": ' + JSON.stringify(contributorAudience));
if (cfg.includes('00000000-0000-0000-0000-000000000000') || !cfg.includes(DB_ID) || !cfg.includes(prodApps[0].aud)) {
  throw new Error('Generated deployment config did not satisfy production guards');
}
writeFileSync('wrangler.deploy.jsonc', cfg);
const summary = 'Verified single production Worker, D1 storage, existing admin protection and hostnames. No resources created.';
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
