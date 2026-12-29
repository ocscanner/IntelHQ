/**
 * intelhq Worker entry. Requests go to hq-worker.js as before; this adds
 *   GET hq.ocscanner.media/ops/health   the Site health panel's data (owner only)
 *   /ops/alerts                         phone alert settings (owner only)
 *   a 5-minute schedule                 health checks, alerts, nightly backups, weekly restore drill
 * See README.md in this folder.
 */
import hq, { signedIn } from '../hq-worker.js';
import { SOURCES, backupIfDue } from './backup.js';
import { drillIfDue } from './drill.js';
import { checkHealth, readState } from './checks.js';
import { alertsRoute, sendDue } from './alerts.js';
import { applyMode } from './mode.js';
import { sendWeatherDrafts } from './weather-drafts.js';

const HOST = 'hq.ocscanner.media';

async function health(request, url, env) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
  if (url.hostname !== HOST) return reply({ error: 'HQ only' }, 403);
  if (!(await signedIn(request, env))) return reply({ error: 'Sign in to HQ first' }, 403);
  if (!env.BACKUP_BUCKET) return reply({ error: 'Health storage is not connected' }, 503);
  if (url.pathname === '/ops/alerts') {
    try { return await alertsRoute(request, url, env, reply); }
    catch (e) { console.error('ops alerts', e && e.message); return reply({ error: 'Alert settings could not be reached' }, 503); }
  }
  if (request.method !== 'GET') return reply({ error: 'read only' }, 405);
  try { return reply((await readState(env.BACKUP_BUCKET)) || { version: 1, at: null, checks: {}, events: [] }); }
  catch (_) { return reply({ error: 'Health storage could not be read' }, 503); }
}

/** One step's failure is logged and never stops the next: a broken backup must still show up in the checks. */
export async function tick(env, now) {
  const step = async (name, run) => {
    try { const out = await run(); if (out) console.log(JSON.stringify({ event: name, ...out })); }
    catch (e) { console.error(JSON.stringify({ event: name + '.failed', message: String((e && e.message) || e) })); }
  };
  for (const source of SOURCES) await step('hq.backup', () => backupIfDue(env, source, now));
  await step('hq.drill', () => drillIfDue(env, now));
  await step('hq.mode', () => applyMode(env, now));
  let state = null;
  await step('hq.health', async () => { state = await checkHealth(env, now); });
  await step('hq.alerts', () => sendDue(env, state, now));
  await step('hq.weather-drafts', () => sendWeatherDrafts(env, now));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    return url.pathname === '/ops/health' || url.pathname === '/ops/alerts' ? health(request, url, env) : hq.fetch(request, env, ctx);
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(tick(env, controller.scheduledTime));
  },
};
