/**
 * Orchestrator. Fetch inbox → classify with rules.yml → plan label+archive.
 * Dry-run by default; `apply` writes. Provider-agnostic (works with any
 * provider that implements connect → { list, ensureLabels, apply, idsMatching }).
 *
 * SAFETY: by default the sorter NEVER archives an email that (a) has an
 * attachment, or (b) is starred or Gmail-flagged "important" — it may still
 * label such mail, but a blunt subject rule shouldn't move a document (or a
 * message you cared enough to flag) out of your inbox. Pass
 * archiveAttachments:true / archiveFlagged:true to override. Archiving only
 * removes the INBOX label; nothing is ever deleted.
 */
import { loadRules, classify } from './classify.mjs';

export async function runSort({
  provider, env, rulesPath, query = '', max = 1000,
  apply = false, archive = false, unreadOnly = false,
  archiveAttachments = false, archiveFlagged = false,
}) {
  const rules = loadRules(rulesPath);
  if (rules.labels.length === 0) throw new Error(`No labels defined in ${rulesPath}.`);

  const client = await provider.connect(env);
  const labelMap = await client.ensureLabels(rules.labels.map(l => l.name));
  const messages = await client.list({ query, max, unreadOnly });

  // Guardrail: which inbox messages carry attachments? Only needed when archiving.
  const attachmentIds = (archive && !archiveAttachments && client.idsMatching)
    ? await client.idsMatching('has:attachment')
    : new Set();

  const plan = [];
  const summary = {};
  let unsorted = 0;
  let protectedAttachments = 0;
  let protectedFlagged = 0;
  for (const m of messages) {
    const label = classify(m, rules);
    if (!label) { unsorted++; continue; }
    const labelId = labelMap.get(label.name);
    const labels = m.labelIds || [];
    const willArchive = archive && (label.archive ?? rules.archiveDefault);
    const hasAttachment = attachmentIds.has(m.id);
    const isFlagged = labels.includes('STARRED') || labels.includes('IMPORTANT');
    const needsLabel = !labels.includes(labelId);
    // Archive guardrails: attachment-bearing and starred/"important" mail is
    // kept in the inbox (still labeled) unless explicitly overridden.
    const blockedByAttachment = willArchive && hasAttachment;
    const blockedByFlag = willArchive && !archiveFlagged && isFlagged;
    if (blockedByAttachment) protectedAttachments++;
    else if (blockedByFlag) protectedFlagged++;
    const needsArchive = willArchive && !blockedByAttachment && !blockedByFlag && labels.includes('INBOX');
    if (!needsLabel && !needsArchive) continue;
    plan.push({ m, label: label.name, labelId, needsLabel, needsArchive });
    summary[label.name] = (summary[label.name] || 0) + 1;
  }

  const base = { scanned: messages.length, unsorted, matched: plan.length, protectedAttachments, protectedFlagged, summary, plan };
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

/**
 * Read-only pre-flight report. Answers "what's important / has documents in
 * here before I archive anything?" — counts by bucket, plus attachments,
 * starred, and Gmail-flagged-important mail (which the sorter protects/leaves).
 * With listAttachments:true, lists attachment-bearing mail + filenames (capped).
 */
export async function runReview({
  provider, env, rulesPath, query = '', max = 5000,
  listAttachments = false, attachmentDetailCap = 60,
}) {
  const rules = loadRules(rulesPath);
  const client = await provider.connect(env);
  const messages = await client.list({ query, max });
  const attachmentIds = client.idsMatching ? await client.idsMatching('has:attachment') : new Set();

  const byBucket = {};
  let unsorted = 0, starred = 0, important = 0, withAttachment = 0;
  const attachmentMsgs = [];
  for (const m of messages) {
    const label = classify(m, rules);
    if (label) byBucket[label.name] = (byBucket[label.name] || 0) + 1;
    else unsorted++;
    if ((m.labelIds || []).includes('STARRED')) starred++;
    if ((m.labelIds || []).includes('IMPORTANT')) important++;
    if (attachmentIds.has(m.id)) { withAttachment++; attachmentMsgs.push(m); }
  }

  const report = {
    scanned: messages.length,
    byBucket, unsorted, starred, important, withAttachment,
    wouldStayInInbox: unsorted + withAttachment, // rough: unmatched + attachment-protected
  };

  if (listAttachments && attachmentMsgs.length && client.attachmentNames) {
    const slice = attachmentMsgs.slice(0, attachmentDetailCap);
    report.attachments = [];
    const CONCURRENCY = 8;
    for (let i = 0; i < slice.length; i += CONCURRENCY) {
      const rows = await Promise.all(slice.slice(i, i + CONCURRENCY).map(async m => ({
        date: m.date,
        from: `${m.fromName} <${m.fromAddress}>`.trim(),
        subject: m.subject,
        files: await client.attachmentNames(m.id),
      })));
      report.attachments.push(...rows);
    }
    report.attachmentDetailShown = slice.length;
    report.attachmentDetailTotal = attachmentMsgs.length;
  }
  return report;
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
