import type { ClientRequest, IncomingMessage } from 'node:http'
import { defineConfig, type ProxyOptions } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * The bridge, reachable through this server at /bridge.
 *
 * On this machine the page talks to the bridge directly on localhost:8787. From
 * a phone that address is the phone, so the page asks its own server instead and
 * this forwards to the bridge on loopback. The bridge itself never leaves
 * 127.0.0.1, and it still checks the browser's Origin: the public address has to
 * be named in MERV_ALLOWED_ORIGINS, which `npm run remote` does for you.
 */
const bridgePort = Number(process.env.MERV_BRIDGE_PORT) || 8787
const bridgeProxy: Record<string, ProxyOptions> = {
  '/bridge': {
    target: `http://127.0.0.1:${bridgePort}`,
    ws: true,
    // The bridge only answers to loopback Host names (DNS-rebinding guard), so
    // the Host is rewritten. The Origin is deliberately NOT: it is the browser's
    // real one, and the bridge's allowlist is the thing that judges it.
    changeOrigin: true,
    rewrite: (path) => {
      const rest = path.replace(/^\/bridge(?=[/?]|$)/, '')
      return rest.startsWith('/') ? rest : `/${rest}`
    },
    // The desktop lock (bridge/lock.mjs) does not cover the phone. A request
    // that reached this server under a name other than localhost is the phone,
    // and the bridge is told so; no caller may set the mark itself.
    configure: (proxy) => {
      const mark = (proxyReq: ClientRequest, req: IncomingMessage) => {
        proxyReq.removeHeader('x-merv-remote')
        // Only Caddy, on the Core's own VPN, may name a VPN device, and it
        // talks to the bridge directly; through here (Tailscale Serve) nobody can.
        proxyReq.removeHeader('merv-vpn-peer')
        if (!isLoopbackName(req.headers.host)) proxyReq.setHeader('x-merv-remote', '1')
      }
      proxy.on('proxyReq', mark)
      proxy.on('proxyReqWs', mark)
    },
  },
}

function isLoopbackName(host: string | undefined): boolean {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(`http://${host}`).hostname)
  } catch {
    return false
  }
}

/**
 * Names this server answers to besides localhost. Vite refuses unknown Host
 * headers (the same DNS-rebinding guard), so the Tailscale name has to be
 * listed. `.ts.net` covers every tailnet; MERV_PUBLIC_HOSTS adds others.
 */
const allowedHosts = [
  '.ts.net',
  ...(process.env.MERV_PUBLIC_HOSTS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
]

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Honour PORT so a second instance can run alongside the first. The bridge
    // only accepts sockets from localhost:5173-5199, so stay inside that range
    // or set MERV_ALLOWED_ORIGINS to match.
    port: Number(process.env.PORT) || 5173,
    proxy: bridgeProxy,
    allowedHosts,
  },
  preview: {
    port: Number(process.env.PORT) || 4173,
    proxy: bridgeProxy,
    allowedHosts,
  },
  optimizeDeps: {
    // kokoro-js pulls in `phonemizer`, which carries espeak-ng as inline WASM.
    // Vite's dependency pre-bundler rewrites that initialisation and the
    // language table ends up empty — the symptom is
    // `Invalid language identifier: "en". Should be one of: .` at generate()
    // time, long after the model has loaded successfully. Serving these
    // untouched fixes it.
    exclude: ['kokoro-js', 'phonemizer', '@huggingface/transformers'],
  },
})
