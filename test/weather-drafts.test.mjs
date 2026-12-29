// The phone alert for weather posts waiting in Command Center. Nothing is really sent.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { sendWeatherDrafts, draftMessage, NOTES } from '../hq-ops/weather-drafts.js';

const NOON = Date.parse('2026-12-29T20:00:00Z'), NIGHT = Date.parse('2026-12-29T10:00:00Z'); // noon and 2 AM Pacific
let env, files, mails, fail;
const note = (event, extra = {}) => JSON.stringify({ version: 1, event, area: 'coastal Orange County', when: 'until Fri, Jan 1, 4 PM', notAfter: '2027-01-02T00:00:00Z', ...extra });
beforeEach(() => {
  mails = []; fail = false;
  files = new Map([['health/alert-settings.json', JSON.stringify({ email: 'owner@example.com' })]]);
  env = {
    EMAIL: { async send(m) { if (fail) throw new Error('down'); mails.push(m); } },
    BACKUP_BUCKET: {
      async list({ prefix }) { return { objects: [...files.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) }; },
      async get(key) { return files.has(key) ? { etag: 'e', async json() { return JSON.parse(files.get(key)); } } : null; },
      async delete(keys) { for (const key of [keys].flat()) files.delete(key); },
    },
  };
});
const waiting = () => [...files.keys()].filter((key) => key.startsWith(NOTES));

test('one alert per draft, with a link to the approval page', async () => {
  files.set(NOTES + 'a.json', note('High Surf Advisory'));
  assert.deepEqual(await sendWeatherDrafts(env, NOON), { drafts: 1, via: 'email' });
  assert.equal(await sendWeatherDrafts(env, NOON), null);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, 'High Surf Advisory: post ready to approve');
  assert.match(mails[0].text, /coastal Orange County until Fri, Jan 1, 4 PM\.[\s\S]*admin\.ocscanner\.media\/social$/);
});
test('at night only warnings alert; the rest wait for morning', async () => {
  files.set(NOTES + 'a.json', note('Wind Advisory')); files.set(NOTES + 'b.json', note('Flash Flood Warning'));
  await sendWeatherDrafts(env, NIGHT);
  assert.equal(mails[0].subject, 'Flash Flood Warning: post ready to approve');
  assert.deepEqual(waiting(), [NOTES + 'a.json']);
  await sendWeatherDrafts(env, NOON);
  assert.equal(mails.length, 2);
});
test('in Away Mode only warnings alert, day or night; the override brings the rest back', async () => {
  const mode = (m) => files.set('health/mode.json', JSON.stringify({ manual: { mode: 'on', at: NIGHT }, ...m }));
  mode({}); files.set(NOTES + 'a.json', note('Wind Advisory')); files.set(NOTES + 'b.json', note('Red Flag Warning'));
  await sendWeatherDrafts(env, NOON);
  assert.deepEqual(mails.map((m) => m.subject), ['Red Flag Warning: post ready to approve']);
  mode({ overrideUntil: NOON + 60000 }); await sendWeatherDrafts(env, NOON);
  assert.equal(mails.length, 2);
});
test('a failed send is tried again', async () => {
  files.set(NOTES + 'a.json', note('Wind Advisory')); fail = true;
  assert.match((await sendWeatherDrafts(env, NOON)).failed, /down/);
  assert.equal(waiting().length, 1);
});
test('expired and broken notes are dropped without an alert', async () => {
  files.set(NOTES + 'a.json', note('Wind Advisory', { notAfter: '2026-12-29T01:00:00Z' })); files.set(NOTES + 'b.json', 'not json');
  assert.equal(await sendWeatherDrafts(env, NOON), null);
  assert.equal(waiting().length, 0); assert.equal(mails.length, 0);
});
test('several drafts make one alert', () => {
  const m = draftMessage([{ event: 'Wind Advisory', area: 'x', key: NOTES + 'a.json' }, { event: 'Flood Watch', area: 'y', key: NOTES + 'b.json' }]);
  assert.equal(m.title, '2 weather posts ready to approve'); assert.equal(m.body, 'Wind Advisory, Flood Watch');
});
