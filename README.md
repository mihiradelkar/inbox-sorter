# inbox-sorter

A config-driven inbox organizer. Two speeds:

1. **Bulk sort** (`sort`) — deterministic, zero-token. Reads `rules.yml`, labels
   mail by sender/subject, and (optionally) archives it out of the inbox. Fast,
   free, identical every run, and fully reversible (it labels + archives; it
   **never** permanently deletes). This is the workhorse for cleaning up a large
   backlog.
2. **Triage** (`triage` + the `triage` skill) — LLM-assisted. For the mail rules
   can't confidently place, categorize into Urgent / Action Needed / FYI / Low
   Priority, summarize each, and draft replies for the important ones. Runs
   on-demand inside Claude Code (or any agent CLI that reads `.agents/skills`).

Gmail today; the provider layer (`src/providers/`) is pluggable, with an Outlook
stub ready to fill in.

## Why two speeds?

Running tens of thousands of emails through an LLM one by one is slow, costs
real money, and gives different answers run-to-run. But a large share of a
personal inbox is newsletters, receipts, banking, and notifications that a
sender/subject rule nails for free and identically — *how* large depends on how
well `rules.yml` fits your senders, so tuning it to your real inbox is the main
lever (on a real 42k inbox, expanding the rules took auto-filing from ~44% to
~70%). Rules do the bulk; the LLM only handles the judgment calls.

## Setup

```bash
npm install
cp .env.example .env      # fill in GMAIL_CLIENT_ID + GMAIL_CLIENT_SECRET
node bin/inbox-sorter.mjs auth   # one-time OAuth → writes GMAIL_REFRESH_TOKEN
```

You need a Google Cloud OAuth "Desktop app" client with the Gmail API enabled.
The scope is `gmail.modify` (read + label + archive — never permanent delete).

## Safety model (read this before a big cleanup)

- **Archiving never deletes.** `--archive` only removes the `INBOX` label. Every
  message stays in *All Mail*, keeps its category label, and is fully searchable
  and restorable. There is no delete path anywhere in this tool.
- **Attachments are protected.** By default the sorter will **label but never
  archive** any email that has an attachment — a blunt subject rule shouldn't
  push a document (invoice, contract, statement PDF) out of your inbox.
  (`--archive-attachments` overrides this; not recommended.)
- **Starred & important mail is protected.** Messages you've starred or that
  Gmail flags as *important* are labeled but never archived by default
  (`--archive-flagged` overrides this; not recommended).
- **Unmatched mail is left alone.** Anything that matches no rule stays in the
  inbox untouched — surfaced by `review` and `triage`, never archived.
- **Always `review` then dry-run `sort` before `--apply`.**

## Usage

```bash
# READ-ONLY pre-flight: what's in the inbox, what has documents, what's important:
node bin/inbox-sorter.mjs review
node bin/inbox-sorter.mjs review --list-attachments   # + every doc and its filenames

# Preview (dry run) — see what would be labeled, change nothing:
node bin/inbox-sorter.mjs sort

# Apply labels (leaves mail in the inbox):
node bin/inbox-sorter.mjs sort --apply

# Label AND archive out of the inbox:
node bin/inbox-sorter.mjs sort --apply --archive

# Target a backlog slice with a Gmail query:
node bin/inbox-sorter.mjs sort --query "older_than:1y" --max 5000

# Export the unsorted pile for LLM triage (JSON to stdout):
node bin/inbox-sorter.mjs triage --unread --max 100
```

**Always dry-run first.** Especially on a big backlog — check the bucket counts
look sane before `--apply`.

## Large inboxes

Tested against a real ~42k-message inbox. The Gmail provider paces requests to
stay under the per-user quota, retries transient network errors, and refreshes
the OAuth access token mid-run (tokens expire after ~1h and a full scan can run
longer). A full pass over tens of thousands of messages therefore takes a while
(roughly `messages × 30ms`); if your Google Cloud project has higher quota, set
`GMAIL_MIN_INTERVAL_MS=15` (or lower) to speed it up.

## Customizing the taxonomy

Edit `rules.yml`. Each label lists `from:` and/or `subject:` substrings; a label
matches if any of them hit. Label order = priority (first match wins). See the
comments in `rules.yml`. The shipped taxonomy — Banking, Receipts, Finance,
Travel, Shopping, Jobs, Learning, Social, Newsletters, Promotions,
Notifications — is a starting point; tune the patterns to your own senders (the
`review` command's bucket counts show where the gaps are).

## Triage in Claude Code

With this repo open in Claude Code (or another `agentskills.io` CLI), just ask:
*"triage my inbox."* The `triage` skill runs the `triage` command, categorizes
the results, and drafts replies — without sending anything.

## Automating the bulk sort (cron)

```
# Daily at 11:30 PM — label + archive per rules.yml
30 23 * * *  cd /path/to/inbox-sorter && /usr/bin/env node bin/inbox-sorter.mjs sort --apply --archive >> sort.log 2>&1
```

Keep triage interactive (it drafts replies and benefits from your review); let
cron handle only the deterministic bulk sort.

## Adding Outlook later

Implement `src/providers/outlook.mjs` against the same interface Gmail uses
(`auth` / `connect` → `list` / `ensureLabels` / `apply`) over the Microsoft
Graph API. The stub documents the endpoint mapping. Everything above `sort.mjs`
is provider-agnostic and won't change.

## License

[MIT](LICENSE) © Mihir Adelkar
