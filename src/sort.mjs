/**
 * Orchestrator. Fetch inbox → classify with rules.yml → plan label+archive.
 * Dry-run by default; `apply` writes. Provider-agnostic (works with any
 * provider that implements connect → { list, ensureLabels, apply }).
 */
import { loadRules, classify } from './classify.mjs';

export async function runSort({
  provider, env, rulesPath, query = '', max = 1000,
  apply = false, archive = false, unreadOnly = false,
}) {
  const rules = loadRules(rulesPath);
  if (rules.labels.length === 0) throw new Error(`No labels defined in ${rulesPath}.`);

  const client = await provider.connect(env);
  const labelMap = await client.ensureLabels(rules.labels.map(l => l.name));
  const messages = await client.list({ query, max, unreadOnly });

  const plan = [];
  const summary = {};
  let unsorted = 0;
  for (const m of messages) {
    const label = classify(m, rules);
    if (!label) { unsorted++; continue; }
    const labelId = labelMap.get(label.name);
    const willArchive = archive && (label.archive ?? rules.archiveDefault);
    const needsLabel = !(m.labelIds || []).includes(labelId);
    const needsArchive = willArchive && (m.labelIds || []).includes('INBOX');
    if (!needsLabel && !needsArchive) continue;
    plan.push({ m, label: label.name, labelId, needsLabel, needsArchive });
    summary[label.name] = (summary[label.name] || 0) + 1;
  }

  const base = { scanned: messages.length, unsorted, matched: plan.length, summary, plan };
  if (!apply) return { mode: 'dry-run', ...base };

  let applied = 0;
  const failures = [];
  const CONCURRENCY = 10;
  for (let i = 0; i < plan.length; i += CONCURRENCY) {
    await Promise.all(plan.slice(i, i + CONCURRENCY).map(async p => {
      try {
        await client.apply(p.m.id, {
          addLabelIds: p.needsLabel ? [p.labelId] : [],
          removeLabelIds: p.needsArchive ? ['INBOX'] : [],
        });
        applied++;
      } catch (e) {
        failures.push({ subject: p.m.subject, error: e.message });
      }
    }));
  }
  return { mode: 'apply', ...base, applied, failures };
}

/** Export the unsorted (rules-can't-place) messages as JSON for LLM triage. */
export async function runTriage({ provider, env, rulesPath, query = '', max = 200, unreadOnly = true }) {
  const rules = loadRules(rulesPath);
  const client = await provider.connect(env);
  const messages = await client.list({ query, max, unreadOnly });
  const items = messages
    .filter(m => !classify(m, rules))
    .map(m => ({
      id: m.id, date: m.date, from: `${m.fromName} <${m.fromAddress}>`.trim(),
      subject: m.subject, snippet: m.snippet,
    }));
  return { count: items.length, scanned: messages.length, items };
}
