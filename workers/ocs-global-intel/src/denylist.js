// Protective-operations exclusion.
//
// Anything that looks like protective operations, VIP movement or Secret Service activity is
// kept out of every automated output: candidates, briefs, the AI digest inputs, the map list.
// Matching items are stored with blocked = 1 and only counted in /v1/health, so a person can
// see that the filter is working without the content being surfaced or summarized.
//
// The list is deliberately broad. A false positive only hides a headline from automation;
// you can still read the story at its source.

const PATTERNS = [
  /\bsecret service\b/i,
  /\busss\b/i,
  /\bprotectees?\b/i,
  /\bprotective (detail|operations?|intelligence|division)\b/i,
  /\bmotorcades?\b/i,
  /\bair force one\b/i,
  /\bair force two\b/i,
  /\bmarine one\b/i,
  /\bexecutive one\b/i,
  /\bsam ?\d{4,5}\b/i,                                  // Special Air Mission callsigns
  /\bvip (movement|travel|visit|tfr|flight)s?\b/i,
  /\b(presidential|vice[- ]presidential) (visit|travel|route|movement|tfr|motorcade|arrival|departure)s?\b/i,
  /\b(potus|vpotus|flotus)\b/i,
  /\bnational special security event\b/i,
  /\bnsse\b/i,
];

export function isProtectiveOps(item) {
  const text = [item.title, item.summary].filter(Boolean).join(' ');
  return PATTERNS.some((re) => re.test(text));
}

export const DENYLIST_SIZE = PATTERNS.length;
