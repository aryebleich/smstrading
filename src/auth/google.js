// "Sign in with Google" (OpenID Connect, authorization-code flow with PKCE, state and nonce).
// Off until GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set. The ID token comes straight from Google's
// token endpoint over TLS (OpenID Connect Core 3.1.3.7), and we still check issuer, audience, expiry and nonce.
import crypto from 'node:crypto';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const b64url = (buf) => Buffer.from(buf).toString('base64url');

export const googleEnabled = (config) => Boolean(config.google?.clientId && config.google?.clientSecret);
export const redirectUri = (config) => `${config.publicUrl}/auth/google/callback`;

/** Start: returns the Google URL and the values to keep (in a signed, short-lived cookie) until the callback. */
export function startGoogle(config, purpose) {
  const state = b64url(crypto.randomBytes(24));
  const nonce = b64url(crypto.randomBytes(24));
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const url = `${AUTH}?${new URLSearchParams({
    client_id: config.google.clientId, redirect_uri: redirectUri(config), response_type: 'code',
    scope: 'openid email', state, nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
  })}`;
  return { url, pending: { state, nonce, verifier, purpose } };
}

/** Finish: swap the code for the ID token and return { sub, email, emailVerified }. Throws on anything off. */
export async function finishGoogle(config, fetchImpl, { code, pending, now = Date.now() }) {
  const res = await fetchImpl(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code, client_id: config.google.clientId, client_secret: config.google.clientSecret,
      redirect_uri: redirectUri(config), grant_type: 'authorization_code', code_verifier: pending.verifier,
    }),
  });
  if (!res.ok) throw new Error(`Google token exchange failed (${res.status})`);
  const { id_token: idToken } = await res.json();
  const parts = String(idToken ?? '').split('.');
  if (parts.length !== 3) throw new Error('No ID token from Google');
  const c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(c.iss)) throw new Error('Wrong issuer');
  if (c.aud !== config.google.clientId) throw new Error('Wrong audience');
  if (!c.exp || c.exp * 1000 < now) throw new Error('Expired ID token');
  if (c.nonce !== pending.nonce) throw new Error('Nonce mismatch');
  if (!c.sub || !c.email) throw new Error('Missing account details');
  return { sub: String(c.sub), email: String(c.email).toLowerCase(), emailVerified: c.email_verified === true || c.email_verified === 'true' };
}
