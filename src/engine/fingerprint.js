import { createHash } from 'node:crypto';
import { canonicalFacts, FACT_FIELDS } from './facts.js';

// Stable serialisation: fixed field order, canonical values. Two fact
// sets fingerprint identically iff every material fact is identical.
export function serialiseFacts(facts) {
  const canonical = canonicalFacts(facts);
  const ordered = {};
  for (const { key } of FACT_FIELDS) ordered[key] = canonical[key];
  return JSON.stringify(ordered);
}

export function fingerprintFacts(facts) {
  return createHash('sha256').update(serialiseFacts(facts), 'utf8').digest('hex');
}

// Short human-facing seal shown in the UI, e.g. "9f2c…a41b".
export function shortFingerprint(fingerprint) {
  if (!fingerprint || typeof fingerprint !== 'string') return '—';
  return fingerprint.length <= 9 ? fingerprint : `${fingerprint.slice(0, 4)}…${fingerprint.slice(-4)}`;
}
