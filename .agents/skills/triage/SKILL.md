---
name: triage
description: Review the inbox for unsorted/unread mail — categorize into Urgent / Action Needed / FYI / Low Priority, summarize each in one line, and draft replies for the top two categories. Run when the user asks to triage, review, or catch up on their inbox.
---

# Inbox triage

The deterministic sorter (`rules.yml`) already files newsletters, receipts, and
notifications for free. Your job is the **residual pile it can't judge** —
where categorization needs a human-like read, not a substring match.

## Steps

1. **Pull the pile.** Run:

   ```bash
   node bin/inbox-sorter.mjs triage --unread --max 100
   ```

   This prints JSON: `{ count, scanned, items: [{ id, date, from, subject, snippet }] }`.
   (Add `--all` instead of `--unread` to include read mail; raise `--max` for a bigger sweep.)

2. **Categorize** each item into exactly one bucket:
   - **Urgent** — time-sensitive and consequential (deadline today/tomorrow, account/security problem, something breaking).
   - **Action Needed** — needs a reply or a task from the user, but not same-day.
   - **FYI** — worth knowing, no action required.
   - **Low Priority** — safe to skim or ignore.

3. **Summarize** each email's key point in one sentence.

4. **Draft replies** for every **Urgent** and **Action Needed** item. Keep the
   tone professional and concise. Present the draft — never send it.

5. **Present** results grouped by category, **Urgent first**, then Action
   Needed, FYI, Low Priority. If the pile is empty or all caught up, say so
   briefly and stop.

## Rules

- **Never send, archive, or delete anything.** This skill only reads and drafts.
  Sending is always the user's call.
- Draft only from what's in the email — don't invent commitments, dates, or
  facts the user hasn't given you.
- If a category is empty, omit its heading.
- If you notice a sender/subject pattern that recurs a lot in the "unsorted"
  pile, suggest a `rules.yml` entry for it so it auto-files next time.
