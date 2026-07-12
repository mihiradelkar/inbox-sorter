/**
 * Gmail provider — OAuth (gmail.modify) over the raw REST API (no googleapis dep).
 *
 * Exposes the provider interface consumed by src/sort.mjs:
 *   auth(env)            → interactive OAuth, returns { refreshToken }
 *   connect(env)         → { list, ensureLabels, apply, accountEmail }
 *
 * Scope is gmail.modify: read + apply/remove labels + archive (remove INBOX).
 * It CANNOT permanently delete mail — archiving only removes the INBOX label,
 * so every action here is reversible from the Gmail UI.
 */

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

const sleep = ms => new Promise(r => setTimeout(r, ms));

// --- Global rate limiter -----------------------------------------------------
// Cap request *starts* to one per MIN_INTERVAL_MS across the whole process so a
// large scan (tens of thousands of messages) stays under Gmail's per-user
// per-minute quota instead of bursting past it and getting 429'd to death.
// 30ms ≈ 33 req/s ≈ ~2000/min — proven safe on a 42k-message inbox. Tune via
// GMAIL_MIN_INTERVAL_MS (lower = faster) if your project has higher quota.
const MIN_INTERVAL_MS = Number(process.env.GMAIL_MIN_INTERVAL_MS ?? 30);
const RATE_LIMIT_WAIT_MS = Number(process.env.GMAIL_RATELIMIT_WAIT_MS ?? 30000);
let nextSlot = 0;
export async function rateGate() {
  const now = Date.now();
  const slot = Math.max(now, nextSlot); // reserve the next free slot (JS is single-threaded, so this is atomic)
  nextSlot = slot + MIN_INTERVAL_MS;
  const wait = slot - now;
  if (wait > 0) await sleep(wait);
}

// --- HTTP: rate-gated, with retry on 429/5xx AND thrown network errors -------
// Matters at 40k-message scale: a transient ECONNRESET must not kill a long run,
// and a 429 needs a wait long enough to clear the per-minute quota window.
export async function apiFetch(url, opts = {}, { retries = 6, onUnauthorized } = {}) {
  let refreshed = false;
  for (let attempt = 0; ; attempt++) {
    await rateGate();
    let res;
    try {
      res = await fetch(url, opts);
    } catch (e) { // network-level failure (ECONNRESET, DNS, TLS) — not an HTTP status
      if (attempt >= retries) throw e;
      await sleep(Math.min(1000 * 2 ** attempt, 20000) + Math.random() * 500);
      continue;
    }
    if (res.ok) return res;
    // Access token expired mid-run (Gmail tokens last ~1h; a full scan can
    // outlive one). Refresh once via the caller's hook and retry immediately.
    if (res.status === 401 && onUnauthorized && !refreshed) {
      refreshed = true;
      opts = { ...opts, headers: { ...opts.headers, ...(await onUnauthorized()) } };
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      const retryAfter = Number(res.headers.get('retry-after')); // seconds, if provided
      const wait = res.status === 429
        ? (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : RATE_LIMIT_WAIT_MS) + Math.random() * 1000
        : Math.min(2000 * 2 ** attempt, 15000) + Math.random() * 500;
      await sleep(wait);
      continue;
    }
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error?.message || body.error_description || `HTTP ${res.status} for ${url}`);
  }
}

async function getAccessToken({ clientId, clientSecret, refreshToken }) {
  const res = await apiFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const data = await res.json();
  return data.access_token;
}

// --- Message shaping --------------------------------------------------------
function parseFrom(value) {
  const v = String(value || '').trim();
  const m = v.match(/^(?:"?([^"<]*?)"?\s*)?<([^>]+)>$/);
  if (m) return { name: (m[1] || '').trim(), address: (m[2] || '').trim() };
  return { name: '', address: v };
}

function collapse(s, max = 240) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}

const ENTITIES = { '&amp;': '&', '&#39;': "'", '&quot;': '"', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' };
const decode = s => String(s || '').replace(/&amp;|&#39;|&quot;|&lt;|&gt;|&nbsp;/g, m => ENTITIES[m]);

async function fetchMeta(id, req) {
  const url = `${API}/messages/${id}?format=metadata` +
    '&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date';
  const res = await req(url);
  const data = await res.json();
  const h = {};
  for (const hdr of data.payload?.headers || []) h[hdr.name.toLowerCase()] = hdr.value;
  const { name, address } = parseFrom(h.from || '');
  const date = data.internalDate
    ? new Date(Number(data.internalDate)).toISOString().slice(0, 10)
    : (h.date ? new Date(h.date).toISOString().slice(0, 10) : '');
  return {
    id,
    date,
    fromName: name,
    fromAddress: address,
    subject: h.subject || '',
    snippet: collapse(decode(data.snippet || '')),
    labelIds: data.labelIds || [],
  };
}

// --- Provider interface -----------------------------------------------------
export const gmail = {
  name: 'gmail',

  /** Interactive OAuth via a throwaway localhost redirect. Returns { refreshToken }. */
  async auth(env) {
    const { clientId, clientSecret } = env;
    if (!clientId || !clientSecret) {
      throw new Error(
        'Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in .env first.\n' +
        'Create an OAuth "Desktop app" client at https://console.cloud.google.com/apis/credentials\n' +
        '(enable the Gmail API; add yourself as a test user or publish the consent screen).'
      );
    }
    const http = await import('http');
    const crypto = await import('crypto');
    const server = http.createServer();
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const redirectUri = `http://127.0.0.1:${port}`;
    const state = crypto.randomBytes(8).toString('hex');

    const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: GMAIL_SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      state,
    });

    console.log('\nAuthorize Gmail access (read + label + archive) by opening this URL:\n\n' + authUrl + '\n');
    try {
      const { spawn } = await import('child_process');
      if (process.platform === 'darwin') spawn('open', [authUrl], { stdio: 'ignore', detached: true }).unref();
    } catch { /* open manually */ }

    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { server.close(); reject(new Error('Timed out after 5 min.')); }, 300000);
      server.on('request', (req, res) => {
        const u = new URL(req.url, redirectUri);
        const err = u.searchParams.get('error');
        const st = u.searchParams.get('state');
        const c = u.searchParams.get('code');
        res.writeHead(err || st !== state || !c ? 400 : 200, { 'Content-Type': 'text/html' });
        if (err) { res.end(`<h2>Authorization failed: ${err}</h2>`); clearTimeout(timer); server.close(); return reject(new Error(err)); }
        if (st !== state) { res.end('<h2>State mismatch — aborted.</h2>'); clearTimeout(timer); server.close(); return reject(new Error('OAuth state mismatch')); }
        res.end('<h2>✓ Authorized. Close this tab and return to your terminal.</h2>');
        clearTimeout(timer); server.close(); resolve(c);
      });
    });

    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: clientId, client_secret: clientSecret,
        redirect_uri: redirectUri, grant_type: 'authorization_code',
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.refresh_token) {
      throw new Error('Token exchange failed: ' + (data.error_description || data.error || `HTTP ${res.status}`) +
        (res.ok ? '\n(No refresh_token — revoke prior access at myaccount.google.com/permissions and retry.)' : ''));
    }
    return { refreshToken: data.refresh_token };
  },

  /** Connect and return an operations client. */
  async connect(env) {
    if (!env.refreshToken) {
      throw new Error('No GMAIL_REFRESH_TOKEN in .env. Run: node bin/inbox-sorter.mjs auth');
    }
    let token = await getAccessToken(env);
    const authHeader = () => ({ Authorization: `Bearer ${token}` });
    // Access tokens expire ~1h; a full scan can outlive one. Every request goes
    // through req(), which injects the current token and refreshes it on a 401.
    const onUnauthorized = async () => { token = await getAccessToken(env); return authHeader(); };
    const req = (url, opts = {}) =>
      apiFetch(url, { ...opts, headers: { ...authHeader(), ...opts.headers } }, { onUnauthorized });

    // Cache the label map lazily; ensureLabels creates any that are missing.
    let labelCache = null;
    async function loadLabels() {
      if (labelCache) return labelCache;
      const res = await req(`${API}/labels`);
      const data = await res.json();
      labelCache = new Map((data.labels || []).map(l => [l.name, l.id]));
      return labelCache;
    }

    return {
      /** List messages (metadata + snippet + labelIds), paging up to `max`. */
      async list({ query = '', max = 1000, unreadOnly = false } = {}) {
        const q = [query, unreadOnly ? 'is:unread' : ''].filter(Boolean).join(' ').trim();
        const ids = [];
        let pageToken = '';
        do {
          const params = new URLSearchParams({ maxResults: '500' });
          if (q) params.set('q', q);
          params.append('labelIds', 'INBOX');
          if (pageToken) params.set('pageToken', pageToken);
          const res = await req(`${API}/messages?${params}`);
          const data = await res.json();
          for (const m of data.messages || []) ids.push(m.id);
          pageToken = data.nextPageToken || '';
        } while (pageToken && ids.length < max);

        const capped = ids.slice(0, max);
        const out = [];
        const CONCURRENCY = 10;
        for (let i = 0; i < capped.length; i += CONCURRENCY) {
          const rows = await Promise.all(capped.slice(i, i + CONCURRENCY).map(id => fetchMeta(id, req)));
          out.push(...rows);
        }
        return out;
      },

      /** Ensure each label name exists (creating missing ones). Returns name→id. */
      async ensureLabels(names) {
        const map = await loadLabels();
        for (const name of names) {
          if (map.has(name)) continue;
          const res = await req(`${API}/labels`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name,
              labelListVisibility: 'labelShow',
              messageListVisibility: 'show',
            }),
          });
          const created = await res.json();
          map.set(name, created.id);
        }
        return map;
      },

      /** Add/remove labels on one message (removeLabelIds:['INBOX'] = archive). */
      async apply(id, { addLabelIds = [], removeLabelIds = [] }) {
        await req(`${API}/messages/${id}/modify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ addLabelIds, removeLabelIds }),
        });
      },

      /** Set of INBOX message ids matching a Gmail search (server-side, ids only
       *  — cheap). Used for the attachment guardrail: idsMatching('has:attachment'). */
      async idsMatching(query) {
        const ids = new Set();
        let pageToken = '';
        do {
          const params = new URLSearchParams({ maxResults: '500', q: query });
          params.append('labelIds', 'INBOX');
          if (pageToken) params.set('pageToken', pageToken);
          const res = await req(`${API}/messages?${params}`);
          const data = await res.json();
          for (const m of data.messages || []) ids.add(m.id);
          pageToken = data.nextPageToken || '';
        } while (pageToken);
        return ids;
      },

      /** Attachment filenames on one message (needs the full payload). */
      async attachmentNames(id) {
        const res = await req(`${API}/messages/${id}?format=full`);
        const data = await res.json();
        const names = [];
        const walk = parts => {
          for (const p of parts || []) {
            if (p.filename) names.push(p.filename);
            if (p.parts) walk(p.parts);
          }
        };
        walk(data.payload?.parts);
        return names;
      },
    };
  },
};
