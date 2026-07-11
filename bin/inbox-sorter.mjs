#!/usr/bin/env node
/**
 * inbox-sorter — a config-driven inbox organizer.
 *
 *   node bin/inbox-sorter.mjs auth                 one-time OAuth → saves refresh token to .env
 *   node bin/inbox-sorter.mjs sort                 DRY RUN: preview what would be labeled
 *   node bin/inbox-sorter.mjs sort --apply         apply labels (leaves mail in inbox)
 *   node bin/inbox-sorter.mjs sort --apply --archive  label AND archive out of inbox
 *   node bin/inbox-sorter.mjs triage               export unsorted/unread mail as JSON (for LLM triage)
 *
 * Flags:
 *   --provider gmail   provider (default: gmail; PROVIDER env overrides)
 *   --rules PATH       rules file (default: rules.yml)
 *   --query "..."      Gmail search query, e.g. "older_than:1y" for backlog
 *   --max N            cap messages scanned (default: sort=2000, triage=200)
 *   --unread           only unread messages
 */
import 'dotenv/config';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { getProvider, readEnv } from '../src/providers/index.mjs';
import { runSort, runTriage } from '../src/sort.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = join(ROOT, '.env');

const args = process.argv.slice(2);
const cmd = args[0] && !args[0].startsWith('-') ? args[0] : 'sort';
const flag = name => args.includes(`--${name}`);
const val = (name, dflt) => { const i = args.indexOf(`--${name}`); return i !== -1 ? args[i + 1] : dflt; };

function writeEnvVar(key, value) {
  let content = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf-8') : '';
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, 'm');
  content = re.test(content) ? content.replace(re, line)
    : content + (content === '' || content.endsWith('\n') ? '' : '\n') + line + '\n';
  writeFileSync(ENV_FILE, content);
}

const provider = getProvider(val('provider'));
const env = readEnv();
const rulesPath = join(ROOT, val('rules', 'rules.yml'));

try {
  if (cmd === 'auth') {
    const { refreshToken } = await provider.auth(env);
    writeEnvVar('GMAIL_REFRESH_TOKEN', refreshToken);
    console.log('\n✓ Saved GMAIL_REFRESH_TOKEN to .env. Now run:  node bin/inbox-sorter.mjs sort\n');

  } else if (cmd === 'sort') {
    const r = await runSort({
      provider, env, rulesPath,
      query: val('query', ''),
      max: parseInt(val('max', '2000'), 10),
      apply: flag('apply'),
      archive: flag('archive'),
      unreadOnly: flag('unread'),
    });
    printSort(r);

  } else if (cmd === 'triage') {
    const r = await runTriage({
      provider, env, rulesPath,
      query: val('query', ''),
      max: parseInt(val('max', '200'), 10),
      unreadOnly: !flag('all'),
    });
    console.log(JSON.stringify(r, null, 2));

  } else {
    console.error(`Unknown command "${cmd}". Use: auth | sort | triage`);
    process.exit(1);
  }
} catch (err) {
  console.error(`\n✗ ${err.message}\n`);
  process.exit(1);
}

function printSort(r) {
  const line = '='.repeat(72);
  console.log(`\n${line}`);
  console.log(`  inbox-sorter (${r.mode})  —  scanned ${r.scanned}, ${r.matched} to label, ${r.unsorted} unsorted`);
  console.log(line + '\n');
  const buckets = Object.entries(r.summary).sort((a, b) => b[1] - a[1]);
  if (buckets.length === 0) { console.log('  Nothing to label. Everything is already sorted or unmatched.\n'); }
  for (const [name, n] of buckets) console.log(`  ${String(n).padStart(5)}  ${name}`);
  console.log('');
  if (r.mode === 'dry-run') {
    console.log('  DRY RUN — nothing changed.');
    console.log('  Re-run with --apply to label, or --apply --archive to also clear the inbox.\n');
  } else {
    console.log(`  ✓ Applied ${r.applied} change(s).` + (r.failures.length ? `  ✗ ${r.failures.length} failed.` : '') + '\n');
    for (const f of r.failures.slice(0, 10)) console.log(`      ✗ ${f.subject} — ${f.error}`);
  }
  if (r.unsorted > 0) console.log(`  ${r.unsorted} message(s) matched no rule — run \`triage\` to review them.\n`);
}
