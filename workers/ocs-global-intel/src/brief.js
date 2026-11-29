// The Global brief, built without AI. Plain text for Digest Builder, plus a ready-to-paste
// prompt for Christian's own Claude plan ("Copy for Claude"). No model is called here.

const VER_LABEL = { official: 'Official', corroborated: 'Corroborated', unverified: 'Unverified' };

export function pacific(isoStr, withDate = true) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  const opts = withDate
    ? { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
    : { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' };
  return new Intl.DateTimeFormat('en-US', opts).format(d) + ' PT';
}

function line(c) {
  const when = c.kind === 'alert' && c.ends ? `until ${pacific(c.ends)}` : pacific(c.lastAt);
  const src = c.sources.slice(0, 3).join(', ') + (c.sources.length > 3 ? ` +${c.sources.length - 3}` : '');
  return `- ${c.title} (${src}; ${when})${c.url ? '\n  ' + c.url : ''}`;
}

export function buildBrief(preset, clusters, health, nowIso) {
  const top = clusters.slice(0, 18);
  const groups = { official: [], corroborated: [], unverified: [] };
  for (const c of top) groups[c.verification].push(c);
  const healthy = health.filter((h) => h.ok).length;

  const parts = [
    `OC Scanner · Global brief · ${preset.label}`,
    `Built ${pacific(nowIso)} from ${clusters.length} clustered items. Not for publication until checked.`,
    '',
  ];
  for (const key of ['official', 'corroborated', 'unverified']) {
    if (!groups[key].length) continue;
    parts.push(`${VER_LABEL[key].toUpperCase()} (${groups[key].length})${key === 'unverified' ? ' — single source, check before use' : ''}`);
    for (const c of groups[key].slice(0, key === 'unverified' ? 5 : 8)) parts.push(line(c));
    parts.push('');
  }
  if (!top.length) parts.push('Nothing notable in this preset right now.', '');
  parts.push(`Feeds: ${healthy} of ${health.length} healthy.`);
  const text = parts.join('\n');

  const prompt = [
    `You are helping the editor of OC Scanner, a public safety news account in Orange County, California.`,
    `Write a ${preset.id === 'socal' ? '4–6' : '3–5'} sentence situational brief for the "${preset.label}" desk using ONLY the items below.`,
    `Rules: keep official facts (magnitudes, times, areas, warning names) exactly as given; say "unconfirmed" for anything marked Unverified;`,
    `do not add facts, casualty numbers or causes that are not in the items; plain prose, no bullet points; end with what to watch next.`,
    '',
    ...top.map((c, i) => `${i + 1}. [${VER_LABEL[c.verification]}] ${c.title} — ${c.sources.join(', ')} — ${pacific(c.lastAt)}${c.url ? ' — ' + c.url : ''}`),
  ].join('\n');

  return { preset: preset.id, builtAt: nowIso, text, prompt, count: top.length };
}
