const encoder = new TextEncoder();

function base64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function randomValue() {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

function decodeSegment(segment) {
  const padded = segment.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(segment.length / 4) * 4, '=');
  return JSON.parse(atob(padded));
}

async function verifyRs256(token, jwksUri) {
  const [headerPart, payloadPart, signaturePart] = token.split('.');
  const header = decodeSegment(headerPart);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Unsupported QuantID token algorithm');
  const response = await fetch(jwksUri, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error('QuantID key discovery failed');
  const { keys } = await response.json();
  const jwk = keys.find((key) => key.kid === header.kid && key.use === 'sig');
  if (!jwk) throw new Error('QuantID signing key was not found');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const signature = Uint8Array.from(atob(signaturePart.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, encoder.encode(`${headerPart}.${payloadPart}`));
  if (!valid) throw new Error('QuantID token signature validation failed');
}

export class QuantIdSession {
  constructor(config, onChange) {
    this.config = config;
    this.onChange = onChange;
    this.session = null;
  }

  get configured() {
    return Boolean(this.config?.issuer && this.config?.clientId);
  }

  async discovery() {
    if (this._discovery) return this._discovery;
    const issuer = this.config.issuer.replace(/\/$/, '');
    const response = await fetch(`${issuer}/.well-known/openid-configuration`);
    if (!response.ok) throw new Error('QuantID discovery failed');
    this._discovery = await response.json();
    if (this._discovery.issuer.replace(/\/$/, '') !== issuer) throw new Error('QuantID issuer mismatch');
    return this._discovery;
  }

  async signIn() {
    if (!this.configured) throw new Error('QuantID sign-in is not configured for this environment');
    const discovery = await this.discovery();
    const verifier = randomValue();
    const state = randomValue();
    const nonce = randomValue();
    sessionStorage.setItem('quanty.oidc', JSON.stringify({ verifier, state, nonce }));
    const challenge = base64url(await crypto.subtle.digest('SHA-256', encoder.encode(verifier)));
    const redirect = new URL(discovery.authorization_endpoint);
    redirect.searchParams.set('response_type', 'code');
    redirect.searchParams.set('client_id', this.config.clientId);
    redirect.searchParams.set('redirect_uri', `${location.origin}/`);
    redirect.searchParams.set('scope', 'openid profile');
    redirect.searchParams.set('code_challenge', challenge);
    redirect.searchParams.set('code_challenge_method', 'S256');
    redirect.searchParams.set('state', state);
    redirect.searchParams.set('nonce', nonce);
    location.assign(redirect);
  }

  async completeCallback() {
    if (!this.configured) return;
    const params = new URLSearchParams(location.search);
    const code = params.get('code');
    if (!code) return;
    const pending = JSON.parse(sessionStorage.getItem('quanty.oidc') ?? 'null');
    if (!pending || params.get('state') !== pending.state) throw new Error('QuantID state validation failed');
    const discovery = await this.discovery();
    const response = await fetch(discovery.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: this.config.clientId, redirect_uri: `${location.origin}/`, code_verifier: pending.verifier }),
    });
    if (!response.ok) throw new Error('QuantID code exchange failed');
    const tokens = await response.json();
    const claims = decodeSegment(tokens.id_token.split('.')[1]);
    await verifyRs256(tokens.id_token, discovery.jwks_uri);
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss.replace(/\/$/, '') !== this.config.issuer.replace(/\/$/, '') || !audiences.includes(this.config.clientId) || claims.nonce !== pending.nonce || claims.exp * 1000 <= Date.now()) {
      throw new Error('QuantID token claims validation failed');
    }
    this.session = { claims, accessToken: tokens.access_token };
    sessionStorage.removeItem('quanty.oidc');
    history.replaceState(null, '', '/');
    this.onChange(this.session);
  }

  signOut() {
    this.session = null;
    sessionStorage.removeItem('quanty.oidc');
    this.onChange(null);
  }
}
