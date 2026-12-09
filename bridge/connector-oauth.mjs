import { randomBytes } from 'node:crypto'
import { auth } from '@modelcontextprotocol/sdk/client/auth.js'

/**
 * Signing in to connectors, the way Claude's own connectors do it: MCP's
 * OAuth (discovery, dynamic client registration, PKCE, refresh), done by the
 * MCP SDK's own `auth()`; this only keeps its state.
 *
 *   start(name, redirectUrl)  registers MERV with the service if needed and
 *                             returns the address of its sign-in page, for the
 *                             user's browser to open. The service sends the
 *                             browser back to redirectUrl (the bridge's
 *                             /os/connectors/callback, on the page's own origin)
 *   callback(state, code)     trades the code for tokens; each state works once,
 *                             for ten minutes, and only for the flow that made it
 *   refreshDue()              renews tokens that run out within five minutes;
 *                             one that can't be renewed is marked to sign in again
 *
 * The password is only ever typed on the service's own site. Registration and
 * tokens are kept sealed with MERV's key (connectors.mjs). The PKCE verifier
 * lives in memory only, for the one sign-in.
 */

const FLOW_MS = 10 * 60_000
const EARLY_MS = 5 * 60_000

/** Not every refresh failure means signing in again: only these do. */
const SIGN_IN_AGAIN = /invalid_grant|invalid_client|unauthorized_client|invalid_token|access_denied/i

/**
 * @param {{ connectors: any, fetchFn?: any, now?: () => number, log?: (m: string) => void }} deps
 */
export function makeConnectorOAuth({ connectors, fetchFn = undefined, now = () => Date.now(), log = () => {} }) {
  /** state -> the sign-in it belongs to */
  const flows = new Map()

  function sweep() {
    for (const [k, f] of flows) if (now() - f.at > FLOW_MS) flows.delete(k)
  }

  /**
   * The SDK's OAuthClientProvider for one connector. `flow` holds this one
   * sign-in's redirect address, state, verifier and the sign-in page it found.
   */
  function provider(name, flow) {
    const st = () => connectors.oauthGet(name)
    return {
      get redirectUrl() {
        return flow.redirectUrl
      },
      get clientMetadata() {
        return {
          client_name: 'MERV',
          redirect_uris: [flow.redirectUrl],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        }
      },
      state: () => flow.state,
      clientInformation: () => st()?.client,
      // A client made by hand is never replaced by a registration.
      saveClientInformation: st()?.ownClient
        ? undefined
        : (info) => connectors.oauthPut(name, { client: info, redirectUrl: flow.redirectUrl }),
      tokens: () => st()?.tokens,
      saveTokens: (tokens) => {
        const life = Number(tokens.expires_in)
        connectors.oauthPut(name, {
          tokens,
          expiresAt: Number.isFinite(life) && life > 0 ? now() + life * 1000 : null,
          needsSignIn: false,
          redirectUrl: flow.redirectUrl,
        })
      },
      redirectToAuthorization: (u) => {
        flow.authUrl = u.href
      },
      saveCodeVerifier: (v) => {
        flow.verifier = v
      },
      codeVerifier: () => {
        if (!flow.verifier) throw new Error('This sign-in has no verifier; start it again.')
        return flow.verifier
      },
      discoveryState: () => st()?.discovery,
      saveDiscoveryState: (d) => connectors.oauthPut(name, { discovery: JSON.parse(JSON.stringify(d)) }),
      invalidateCredentials: (scope) => {
        const patch = {}
        if (scope === 'all' || scope === 'tokens') patch.tokens = null
        if ((scope === 'all' || scope === 'client') && !st()?.ownClient) patch.client = null
        if (scope === 'all' || scope === 'discovery') patch.discovery = undefined
        if (Object.keys(patch).length) connectors.oauthPut(name, patch)
      },
    }
  }

  return {
    /** Begin signing in. `{ url }` to open in the browser, or `{ connected: true }` if nothing was needed. */
    async start(name, redirectUrl) {
      const s = connectors.oauthGet(name)
      if (!s) throw new Error('No connector by that name signs in.')
      sweep()
      // A registration is tied to the address it was made for; on another
      // (the page opened from the Core, then from this PC), register again.
      if (!s.ownClient && s.client && s.redirectUrl !== redirectUrl) connectors.oauthPut(name, { client: null })
      // Signing in means a fresh sign-in, not the old tokens.
      connectors.oauthPut(name, { tokens: null })
      const flow = { name, redirectUrl, state: randomBytes(24).toString('base64url'), at: now(), verifier: null, authUrl: null }
      const result = await auth(provider(name, flow), { serverUrl: s.url, fetchFn })
      if (result === 'AUTHORIZED') return { connected: true }
      if (!flow.authUrl) throw new Error('The service gave no sign-in page.')
      flows.set(flow.state, flow)
      return { url: flow.authUrl }
    },

    /** The browser is back from the service. `{ name }` once signed in. */
    async callback({ state, code, error }) {
      sweep()
      const flow = flows.get(String(state ?? ''))
      // Each sign-in works once.
      if (flow) flows.delete(flow.state)
      if (!flow) throw new Error('This sign-in is unknown or has expired. Start it again from Settings → Connectors.')
      if (error) throw new Error(`The service did not sign MERV in (${String(error).slice(0, 80)}).`)
      if (!code) throw new Error('The service sent no sign-in code back.')
      const s = connectors.oauthGet(flow.name)
      if (!s) throw new Error('That connector was removed.')
      const result = await auth(provider(flow.name, flow), { serverUrl: s.url, authorizationCode: String(code), fetchFn })
      if (result !== 'AUTHORIZED') throw new Error('The service did not hand over a token.')
      return { name: flow.name }
    },

    /** Renew what runs out soon. Returns the names that now need signing in again. */
    async refreshDue() {
      const lost = []
      for (const name of connectors.oauthNames()) {
        const s = connectors.oauthGet(name)
        if (!s?.tokens || s.needsSignIn || !s.expiresAt || s.expiresAt - now() > EARLY_MS) continue
        if (!s.tokens.refresh_token) {
          if (s.expiresAt <= now()) {
            connectors.oauthPut(name, { needsSignIn: true })
            lost.push(name)
          }
          continue
        }
        // A refresh never opens a sign-in page: if one would be needed, it is marked instead.
        const flow = { name, redirectUrl: s.redirectUrl ?? 'http://localhost/', state: randomBytes(16).toString('base64url'), at: now(), verifier: null, authUrl: null }
        try {
          const result = await auth(provider(name, flow), { serverUrl: s.url, fetchFn })
          if (result !== 'AUTHORIZED') {
            connectors.oauthPut(name, { needsSignIn: true })
            lost.push(name)
          }
        } catch (err) {
          // Offline or the service down: tried again next minute, until it runs out.
          const final = SIGN_IN_AGAIN.test(String(err?.message ?? err)) || s.expiresAt <= now()
          log(`[merv] connector ${name}: could not renew its sign-in${final ? '; it needs signing in again' : ', will try again'} (${String(err?.message ?? err).slice(0, 120)})`)
          if (final) {
            connectors.oauthPut(name, { needsSignIn: true })
            lost.push(name)
          }
        }
      }
      return lost
    },

    /** Best effort: tell the service to forget a removed connector's tokens. */
    async revoke(unsealed) {
      const endpoint = unsealed?.discovery?.authorizationServerMetadata?.revocation_endpoint
      const t = unsealed?.tokens
      if (!endpoint || !t || !/^https:\/\//.test(endpoint)) return false
      const doFetch = fetchFn ?? fetch
      let ok = false
      for (const [token, hint] of [[t.refresh_token, 'refresh_token'], [t.access_token, 'access_token']]) {
        if (!token) continue
        const body = new URLSearchParams({ token, token_type_hint: hint })
        if (unsealed.client?.client_id) body.set('client_id', unsealed.client.client_id)
        if (unsealed.client?.client_secret) body.set('client_secret', unsealed.client.client_secret)
        ok = (await doFetch(endpoint, { method: 'POST', body, signal: AbortSignal.timeout(5000) }).catch(() => null))?.ok || ok
      }
      return ok
    },

    /** Renew every minute in the background. */
    startRefresher(everyMs = 60_000) {
      const tick = () => this.refreshDue().catch((err) => log(`[merv] connector refresh: ${err?.message ?? err}`))
      void tick()
      const t = setInterval(tick, everyMs)
      t.unref?.()
      return () => clearInterval(t)
    },
  }
}
