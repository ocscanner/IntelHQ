// Protective-operations exclusion.
//
// Anything that looks like protective operations, VIP movement or Secret Service activity is
// kept out of every automated output: candidates, briefs, the AI digest inputs, the map list.
// Matching items are stored with blocked = 1. They are counted in /v1/health and listed only in
// /v1/held, which hq shows on its own owner-only page ("Held: Protective Ops"): a plain list for
// Christian to read by hand, with no map, no automation and no way to send items onward.
//
// The list is deliberately broad. A false positive only hides a headline from automation;
// you can still read the story at its source.

// [label shown on the held page, pattern]
const RULES = [
  ['Secret Service', /\bsecret service\b/i],
  ['Secret Service', /\busss\b/i],
  ['Protectee', /\bprotectees?\b/i],
  ['Protective operations', /\bprotective (detail|operations?|intelligence|division)\b/i],
  ['Motorcade', /\bmotorcades?\b/i],
  ['Presidential airlift', /\bair force one\b/i],
  ['Presidential airlift', /\bair force two\b/i],
  ['Presidential airlift', /\bmarine one\b/i],
  ['Presidential airlift', /\bexecutive one\b/i],
  ['Special Air Mission callsign', /\bsam ?\d{4,5}\b/i],
  ['VIP movement', /\bvip (movement|travel|visit|tfr|flight)s?\b/i],
  ['Presidential travel', /\b(presidential|vice[- ]presidential) (visit|travel|route|movement|tfr|motorcade|arrival|departure)s?\b/i],
  ['POTUS / VPOTUS / FLOTUS', /\b(potus|vpotus|flotus)\b/i],
  ['NSSE', /\bnational special security event\b/i],
  ['NSSE', /\bnsse\b/i],
];

// The label of the first rule an item matches, or null.
export function matchedRule(item) {
  const text = [item.title, item.summary].filter(Boolean).join(' ');
  const hit = RULES.find(([, re]) => re.test(text));
  return hit ? hit[0] : null;
}

export function isProtectiveOps(item) {
  return matchedRule(item) !== null;
}

export const DENYLIST_SIZE = RULES.length;
