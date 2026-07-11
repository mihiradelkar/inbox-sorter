/**
 * Deterministic, config-driven classifier. Reads rules.yml and buckets a
 * message into the FIRST label whose patterns match. Zero tokens, identical
 * output every run — the workhorse for bulk backlog cleanup.
 *
 * Matching (case-insensitive substring):
 *   - A label matches if ANY `from` pattern is in the From header
 *     (name + <address>), OR ANY `subject` pattern is in the Subject.
 *   - Label ORDER in rules.yml is PRIORITY — first match wins. Put specific
 *     labels above broad ones.
 * A message that matches nothing is left "unsorted" (stays in inbox) — those
 * are the candidates for LLM triage.
 */
import { readFileSync } from 'fs';
import YAML from 'yaml';

export function loadRules(path) {
  const doc = YAML.parse(readFileSync(path, 'utf8')) || {};
  const labels = doc.labels || {};
  const compiled = Object.keys(labels).map(name => {
    const r = labels[name] || {};
    return {
      name,
      from: (r.from || []).map(s => String(s).toLowerCase()),
      subject: (r.subject || []).map(s => String(s).toLowerCase()),
      archive: typeof r.archive === 'boolean' ? r.archive : undefined,
    };
  });
  return {
    labels: compiled,
    archiveDefault: doc.archive_after_label === true,
  };
}

export function classify(msg, rules) {
  const from = `${msg.fromName || ''} <${msg.fromAddress || ''}>`.toLowerCase();
  const subject = String(msg.subject || '').toLowerCase();
  for (const label of rules.labels) {
    const fromHit = label.from.some(p => from.includes(p));
    const subjHit = label.subject.some(p => subject.includes(p));
    if (fromHit || subjHit) return label;
  }
  return null;
}
