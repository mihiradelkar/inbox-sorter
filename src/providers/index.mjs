/**
 * Provider registry. Pick by `--provider` flag or the PROVIDER env var.
 * Each provider implements: auth(env) and connect(env).
 */
import { gmail } from './gmail.mjs';
import { outlook } from './outlook.mjs';

const PROVIDERS = { gmail, outlook };

export function getProvider(name = process.env.PROVIDER || 'gmail') {
  const p = PROVIDERS[name];
  if (!p) throw new Error(`Unknown provider "${name}". Available: ${Object.keys(PROVIDERS).join(', ')}`);
  return p;
}

/** Read provider credentials from the environment (loaded from .env by the CLI). */
export function readEnv() {
  return {
    clientId: process.env.GMAIL_CLIENT_ID,
    clientSecret: process.env.GMAIL_CLIENT_SECRET,
    refreshToken: process.env.GMAIL_REFRESH_TOKEN,
  };
}
