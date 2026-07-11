/**
 * Outlook / Microsoft 365 provider — PLACEHOLDER.
 *
 * The same provider interface as gmail.mjs (auth / connect → list / ensureLabels
 * / apply), implemented over the Microsoft Graph API instead of the Gmail REST
 * API. Not built yet — this stub exists so src/providers/index.mjs can register
 * it and the CLI can give a clear "not implemented" message.
 *
 * When implementing:
 *   - Auth: Azure AD app registration + OAuth2 (scope: Mail.ReadWrite).
 *   - list:         GET /me/mailFolders/inbox/messages
 *   - ensureLabels: Graph "categories" (master list) — GET/POST /me/outlook/masterCategories
 *   - apply:        PATCH /me/messages/{id} { categories: [...] }        (label)
 *                   POST  /me/messages/{id}/move { destinationId }        (archive)
 * Categories are the closest analog to Gmail labels; "archive" = move to the
 * Archive folder rather than removing an INBOX label.
 */
export const outlook = {
  name: 'outlook',
  async auth() {
    throw new Error('Outlook provider not implemented yet. Use --provider gmail for now.');
  },
  async connect() {
    throw new Error('Outlook provider not implemented yet. Use --provider gmail for now.');
  },
};
