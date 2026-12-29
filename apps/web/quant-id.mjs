const encoder = new TextEncoder();
const decoder = new TextDecoder();
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const OIDC_CALLBACK_PARAMS = ['code', 'state', 'iss', 'session_state', 'error', 'error_description'];

const ALGORITHM_SPECS = Object.freeze({
  ES256: Object.freeze({
    kty: 'EC',
    crv: 'P-256',
    importAlgorithm: Object.freeze({ name: 'ECDSA', namedCurve: 'P-256' }),
    verifyAlgorithm: Object.freeze({ name: 'ECDSA', hash: 'SHA-256' }),
    signatureLength: 64,
  }),
  RS256: Object.freeze({
    kty: 'RSA',
    importAlgorithm: Object.freeze({ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }),
    verifyAlgorithm: 'RSASSA-PKCS1-v1_5',
  }),
});

export const SUPPORTED_QUANTID_ALGORITHMS = Object.freeze(Object.keys(ALGORITHM_SPECS));

function normalizeIssuer(value) {
  return typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
}

function base64url(bytes) {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function randomValue(cryptoImpl = globalThis.crypto) {
  return base64url(cryptoImpl.getRandomValues(new Uint8Array(32)));
}

function decodeBase64UrlBytes(segment) {
  if (typeof segment !== 'string' || segment.length === 0 || !BASE64URL_RE.test(segment)) {
    throw new Error('Malformed QuantID token');
  }
  const padded = segment.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(segment.length / 4) * 4, '=');
  let binary;
  try {
    binary = atob(padded);
  } catch {
    throw new Error('Malformed QuantID token');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeSegment(segment) {
  let value;
  try {
    value = JSON.parse(decoder.decode(decodeBase64UrlBytes(segment)));
  } catch {
    throw new Error('Malformed QuantID token');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Malformed QuantID token');
  }
  return value;
}

function resolveAllowedAlgorithms(allowedAlgorithms) {
  if (!Array.isArray(allowedAlgorithms)) return new Set(SUPPORTED_QUANTID_ALGORITHMS);
  return new Set(
    allowedAlgorithms.filter((alg) => typeof alg === 'string' && Object.hasOwn(ALGORITHM_SPECS, alg)),
  );
}

export function stripOidcCallbackParams(loc) {
  const pathname = loc?.pathname || '/';
  const params = new URLSearchParams(loc?.search || '');
  for (const key of OIDC_CALLBACK_PARAMS) params.delete(key);
  const query = params.toString();
  const hash = loc?.hash || '';
  return `${pathname}${query ? `?${query}` : ''}${hash}`;
}

export function validateIdTokenClaims(claims, { issuer, clientId, nonce, nowMs = Date.now(), clockToleranceSec = 30 } = {}) {
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) {
    throw new Error('QuantID token claims validation failed');
  }
  const expectedIssuer = normalizeIssuer(issuer);
  if (!expectedIssuer || normalizeIssuer(claims.iss) !== expectedIssuer) {
    throw new Error('QuantID token claims validation failed');
  }
  const audiences = Array.isArray(claims.aud)
    ? claims.aud.filter((item) => typeof item === 'string')
    : (typeof claims.aud === 'string' ? [claims.aud] : []);
  if (!clientId || !audiences.includes(clientId)) {
    throw new Error('QuantID token claims validation failed');
  }
  if (typeof claims.sub !== 'string' || !claims.sub.trim()) {
    throw new Error('QuantID token claims validation failed');
  }
  if (nonce !== undefined && claims.nonce !== nonce) {
    throw new Error('QuantID token claims validation failed');
  }
  const nowSec = Math.floor(nowMs / 1000);
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || nowSec > claims.exp + clockToleranceSec) {
    throw new Error('QuantID token claims validation failed');
  }
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || nowSec + clockToleranceSec < claims.nbf) {
      throw new Error('QuantID token claims validation failed');
    }
  }
  if (claims.iat !== undefined) {
    if (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat) || claims.iat > nowSec + clockToleranceSec) {
      throw new Error('QuantID token claims validation failed');
    }
  }
  return claims;
}

export async function verifyQuantIdToken(
  token,
  jwksUri,
  { fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto, allowedAlgorithms, jwks } = {},
) {
  if (typeof token !== 'string' || !token) throw new Error('Malformed QuantID token');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) throw new Error('Malformed QuantID token');
  const [headerPart, payloadPart, signaturePart] = parts;
  const header = decodeSegment(headerPart);
  if (
    header.crit !== undefined
    || header.jwk !== undefined
    || header.jku !== undefined
    || header.x5u !== undefined
    || header.x5c !== undefined
  ) {
    throw new Error('Unsupported QuantID token header');
  }
  const effectiveAlgorithms = resolveAllowedAlgorithms(allowedAlgorithms);
  if (
    typeof header.alg !== 'string'
    || header.alg.toLowerCase() === 'none'
    || !effectiveAlgorithms.has(header.alg)
  ) {
    throw new Error('Unsupported QuantID token algorithm');
  }
  if (typeof header.kid !== 'string' || !header.kid.trim()) {
    throw new Error('Unsupported QuantID token algorithm');
  }
  let keys;
  if (jwks && Array.isArray(jwks.keys)) {
    keys = jwks.keys;
  } else {
    const response = await fetchImpl(jwksUri, { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error('QuantID key discovery failed');
    const doc = await response.json();
    keys = Array.isArray(doc?.keys) ? doc.keys : [];
  }
  const jwk = keys.find((key) => (
    key
    && typeof key === 'object'
    && key.kid === header.kid
    && (!key.use || key.use === 'sig')
    && (!Array.isArray(key.key_ops) || key.key_ops.includes('verify'))
  ));
  if (!jwk) throw new Error('QuantID signing key was not found');
  const spec = ALGORITHM_SPECS[header.alg];
  if (jwk.kty !== spec.kty) throw new Error('QuantID signing key algorithm mismatch');
  if (spec.crv && jwk.crv !== spec.crv) throw new Error('QuantID signing key algorithm mismatch');
  if (typeof jwk.alg === 'string' && jwk.alg !== header.alg) {
    throw new Error('QuantID signing key algorithm mismatch');
  }
  const publicJwk = spec.kty === 'EC'
    ? { kty: 'EC', crv: jwk.crv, x: jwk.x, y: jwk.y }
    : { kty: 'RSA', n: jwk.n, e: jwk.e };
  let key;
  try {
    key = await cryptoImpl.subtle.importKey('jwk', publicJwk, spec.importAlgorithm, false, ['verify']);
  } catch {
    throw new Error('QuantID signing key is invalid');
  }
  const signature = decodeBase64UrlBytes(signaturePart);
  if (spec.signatureLength && signature.length !== spec.signatureLength) {
    throw new Error('QuantID token signature validation failed');
  }
  let valid = false;
  try {
    valid = await cryptoImpl.subtle.verify(spec.verifyAlgorithm, key, signature, encoder.encode(`${headerPart}.${payloadPart}`));
  } catch {
    valid = false;
  }
  if (!valid) throw new Error('QuantID token signature validation failed');
  return decodeSegment(payloadPart);
}

export class QuantIdSession {
  constructor(config, onChange, deps = {}) {
    this.config = config;
    this.onChange = onChange;
    this.session = null;
    this._fetch = deps.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this._crypto = deps.cryptoImpl ?? globalThis.crypto;
    this._now = deps.now ?? (() => Date.now());
    this._getLocation = () => deps.location ?? globalThis.window?.location ?? globalThis.location;
    this._getHistory = () => deps.history ?? globalThis.window?.history ?? globalThis.history;
    this._getStorage = () => deps.storage ?? globalThis.sessionStorage;
  }

  get configured() {
    return Boolean(this.config?.issuer && this.config?.clientId);
  }

  async discovery() {
    if (this._discovery) return this._discovery;
    const issuer = normalizeIssuer(this.config.issuer);
    const response = await this._fetch(`${issuer}/.well-known/openid-configuration`, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error('QuantID discovery failed');
    this._discovery = await response.json();
    if (normalizeIssuer(this._discovery.issuer) !== issuer) throw new Error('QuantID issuer mismatch');
    return this._discovery;
  }

  async signIn() {
    if (!this.configured) throw new Error('QuantID sign-in is not configured for this environment');
    const discovery = await this.discovery();
    const loc = this._getLocation();
    const storage = this._getStorage();
    const verifier = randomValue(this._crypto);
    const state = randomValue(this._crypto);
    const nonce = randomValue(this._crypto);
    storage.setItem('quanty.oidc', JSON.stringify({ verifier, state, nonce }));
    const challenge = base64url(await this._crypto.subtle.digest('SHA-256', encoder.encode(verifier)));
    const redirect = new URL(discovery.authorization_endpoint);
    redirect.searchParams.set('response_type', 'code');
    redirect.searchParams.set('client_id', this.config.clientId);
    redirect.searchParams.set('redirect_uri', `${loc.origin}/`);
    redirect.searchParams.set('scope', 'openid profile email');
    redirect.searchParams.set('code_challenge', challenge);
    redirect.searchParams.set('code_challenge_method', 'S256');
    redirect.searchParams.set('state', state);
    redirect.searchParams.set('nonce', nonce);
    loc.assign(redirect);
  }

  async _enrichProfileClaims(claims, accessToken, discovery) {
    if (claims.name || claims.email || claims.preferred_username) return claims;
    if (!accessToken || typeof discovery?.userinfo_endpoint !== 'string' || !discovery.userinfo_endpoint) return claims;
    try {
      const response = await this._fetch(discovery.userinfo_endpoint, {
        headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
      });
      if (!response.ok) return claims;
      const profile = await response.json();
      if (!profile || typeof profile !== 'object' || profile.sub !== claims.sub) return claims;
      return {
        ...claims,
        ...(typeof profile.name === 'string' && profile.name.trim() ? { name: profile.name.trim() } : {}),
        ...(typeof profile.preferred_username === 'string' && profile.preferred_username.trim()
          ? { preferred_username: profile.preferred_username.trim() }
          : {}),
        ...(typeof profile.email === 'string' && profile.email.trim() ? { email: profile.email.trim() } : {}),
        ...(typeof profile.org === 'string' && profile.org.trim() ? { org: profile.org.trim() } : {}),
      };
    } catch {
      return claims;
    }
  }

  async completeCallback() {
    if (!this.configured) return null;
    const loc = this._getLocation();
    const hist = this._getHistory();
    const storage = this._getStorage();
    const params = new URLSearchParams(loc.search);
    const code = params.get('code');
    const oauthError = params.get('error');
    if (!code && !oauthError) return null;

    const cleanUrl = stripOidcCallbackParams(loc);
    let cleaned = false;
    const finalizeCallback = () => {
      if (cleaned) return;
      cleaned = true;
      storage.removeItem('quanty.oidc');
      hist?.replaceState?.(null, '', cleanUrl);
    };

    try {
      if (oauthError) {
        const description = params.get('error_description');
        throw new Error(description || `QuantID sign-in failed: ${oauthError}`);
      }
      const callbackIssuer = params.get('iss');
      if (callbackIssuer && normalizeIssuer(callbackIssuer) !== normalizeIssuer(this.config.issuer)) {
        throw new Error('QuantID issuer mismatch');
      }
      const pending = JSON.parse(storage.getItem('quanty.oidc') ?? 'null');
      if (!pending || params.get('state') !== pending.state) {
        throw new Error('QuantID state validation failed');
      }
      const discovery = await this.discovery();
      const response = await this._fetch(discovery.token_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: this.config.clientId,
          redirect_uri: `${loc.origin}/`,
          code_verifier: pending.verifier,
        }),
      });
      if (!response.ok) throw new Error('QuantID code exchange failed');
      const tokens = await response.json();
      if (typeof tokens?.id_token !== 'string' || !tokens.id_token) {
        throw new Error('QuantID id_token is missing');
      }
      const verifiedClaims = await verifyQuantIdToken(tokens.id_token, discovery.jwks_uri, {
        fetchImpl: this._fetch,
        cryptoImpl: this._crypto,
        allowedAlgorithms: discovery.id_token_signing_alg_values_supported,
      });
      validateIdTokenClaims(verifiedClaims, {
        issuer: this.config.issuer,
        clientId: this.config.clientId,
        nonce: pending.nonce,
        nowMs: this._now(),
      });
      const claims = await this._enrichProfileClaims(verifiedClaims, tokens.access_token, discovery);
      this.session = { claims, accessToken: tokens.access_token, idToken: tokens.id_token };
      finalizeCallback();
      this.onChange(this.session);
      return this.session;
    } finally {
      finalizeCallback();
    }
  }

  signOut() {
    this.session = null;
    this._getStorage().removeItem('quanty.oidc');
    this.onChange(null);
  }
}
