import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { PATHS, fileProblem, hasSshKey, pinnedKeys, vetHost } from './device-security.mjs'

/**
 * Reaching an enrolled computer through a service it already runs, so it
 * needs no MERV of its own.
 *
 * SSH (Linux, macOS, and Windows with its built-in OpenSSH Server): the
 * system's own OpenSSH client, with MERV's own key and nothing else from the
 * user's SSH setup (-F /dev/null), host keys checked against the ones pinned
 * at enrollment and never accepted on the fly, and no password prompts
 * (BatchMode). A session is an OpenSSH control connection: "connect" opens
 * it, commands reuse it, "disconnect" closes it, and it closes itself after
 * the idle timeout.
 *
 * SSH is a terminal: it never shows a desktop. Remote desktop (RDP, VNC) is a
 * separate adapter.
 */

const MAX_OUTPUT = 64 * 1024

export const hostAlias = (name) => `merv-${String(name).toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`

/** The control socket for one computer. Short: Unix sockets have a ~100 byte limit. */
export function controlPath(name, dir = PATHS.controlDir) {
  return join(dir, createHash('sha256').update(String(name)).digest('hex').slice(0, 16))
}

/**
 * The ssh arguments. `extra` are ssh options for this call (control master
 * and the like); the command goes last, after the destination.
 */
export function sshArgs({ computer, address, keyPath = PATHS.sshKey, knownHosts = PATHS.knownHosts, timeoutS = 10, extra = [], command }) {
  const { ssh } = computer
  const args = [
    '-F', '/dev/null',
    '-T',
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', `UserKnownHostsFile=${knownHosts}`,
    '-o', 'GlobalKnownHostsFile=/dev/null',
    '-o', `HostKeyAlias=${hostAlias(computer.name)}`,
    '-o', 'CheckHostIP=no',
    '-o', 'UpdateHostKeys=no',
    '-o', `ConnectTimeout=${timeoutS}`,
    '-o', 'IdentitiesOnly=yes',
    '-o', 'IdentityAgent=none',
    '-o', 'PasswordAuthentication=no',
    '-o', 'KbdInteractiveAuthentication=no',
    '-o', 'ForwardAgent=no',
    '-o', 'ForwardX11=no',
    '-o', 'ClearAllForwardings=yes',
    '-o', 'ServerAliveInterval=10',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'LogLevel=ERROR',
    '-i', keyPath,
    '-p', String(ssh.port ?? 22),
    '-l', ssh.user,
    ...extra,
    '--',
    address,
  ]
  if (command !== undefined) args.push(command)
  return args
}

/** Why an ssh call failed, in words, from its exit code and stderr. */
export function classifySsh(code, stderr, timedOut = false) {
  const e = String(stderr ?? '')
  if (timedOut) return { kind: 'timeout', message: 'The command did not finish in time and was stopped.' }
  if (code !== 255) return null
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|host key .* (?:mismatch|differs)/i.test(e)) {
    return {
      kind: 'hostkey',
      message:
        "The computer's identity (SSH host key) is not the one pinned at enrollment, so MERV refused to connect. " +
        'If it was reinstalled, enroll it again on the Core (merv-core enroll); otherwise, something may be pretending to be it.',
    }
  }
  if (/No .*host key is known|not in known_hosts/i.test(e)) {
    return { kind: 'hostkey', message: 'This computer has no pinned host key. Enroll it on the Core first (merv-core enroll).' }
  }
  if (/Permission denied|Authentication failed|Too many authentication failures/i.test(e)) {
    return {
      kind: 'auth',
      message:
        "The computer refused MERV's key. Add MERV Core's public key (merv-core ssh-key) to the account's authorized_keys " +
        '(on Windows administrators: C:\\ProgramData\\ssh\\administrators_authorized_keys).',
    }
  }
  if (/timed out|Connection timed out|Operation timed out/i.test(e)) {
    return { kind: 'unreachable', message: 'The computer did not answer (connection timed out). Is it on, and is it on the network?' }
  }
  if (/Connection refused/i.test(e)) return { kind: 'unavailable', message: 'The computer is there, but its SSH service is not running.' }
  if (/No route to host|Network is unreachable|Could not resolve/i.test(e)) {
    return { kind: 'unreachable', message: 'There is no route to the computer from the Core (offline, or on a network the Core is not on).' }
  }
  if (/Identity file .* not accessible|Load key .*: No such file/i.test(e)) {
    return { kind: 'setup', message: 'MERV Core has no SSH key yet. Run merv-core ssh-key on the Core.' }
  }
  if (/Connection closed|Connection reset|kex_exchange_identification/i.test(e)) {
    return { kind: 'unreachable', message: 'The computer closed the connection before signing in (a firewall, or too many attempts).' }
  }
  return { kind: 'ssh', message: `SSH failed: ${e.trim().split('\n').pop()?.slice(0, 200) || 'unknown error'}` }
}

/** Run ssh; resolve with its result, never reject. */
export function runSsh(args, { timeoutMs = 60_000, maxBytes = MAX_OUTPUT, spawnFn = spawn, bin = 'ssh' } = {}) {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let truncated = false
    let timedOut = false
    let child
    try {
      child = spawnFn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (err) {
      return resolve({ code: -1, stdout: '', stderr: String(err?.message ?? err), timedOut: false, truncated: false })
    }
    const take = (which) => (d) => {
      const s = d.toString('utf8')
      if (which === 'out') {
        if (stdout.length + s.length > maxBytes) {
          stdout += s.slice(0, Math.max(0, maxBytes - stdout.length))
          truncated = true
        } else stdout += s
      } else if (stderr.length < 16 * 1024) stderr += s
    }
    child.stdout?.on('data', take('out'))
    child.stderr?.on('data', take('err'))
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.on('error', (err) => {
      stderr += String(err?.message ?? err)
      done(-1)
    })
    let settled = false
    const done = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout, stderr, timedOut, truncated })
    }
    child.on('close', done)
    // A backgrounded control connection (-f, ControlPersist) can keep the
    // pipes open after ssh itself has exited: don't wait for them.
    child.on('exit', (code) => setTimeout(() => done(code), 250))
  })
}

/**
 * Close SSH control connections left from before a restart. They belong to no
 * session MERV knows of, so nothing would list them or close them when idle
 * (ControlPersist would, eventually). Returns how many were closed.
 */
export async function closeStaleMasters({ dir = PATHS.controlDir, run = runSsh, list = (d) => readdirSync(d), remove = (p) => rmSync(p, { force: true }) } = {}) {
  let names = []
  try {
    names = list(dir)
  } catch {
    return 0
  }
  let closed = 0
  for (const n of names) {
    const p = join(dir, n)
    const r = await run(['-F', '/dev/null', '-o', `ControlPath=${p}`, '-O', 'exit', 'merv-stale'], { timeoutMs: 5000 })
    if (r.code === 0) closed++
    remove(p)
  }
  return closed
}

// ---------------------------------------------------------------------------
// System metrics, per platform: one command, parsed.

export const METRICS_COMMAND = {
  linux:
    'echo "@host $(hostname)"; echo "@os $(uname -sr)"; echo "@cpus $(nproc 2>/dev/null || echo 1)"; ' +
    'echo "@load $(cut -d" " -f1-3 /proc/loadavg)"; echo "@uptime $(cut -d" " -f1 /proc/uptime)"; ' +
    'awk \'/^MemTotal:/{t=$2}/^MemAvailable:/{a=$2}END{print "@mem " t*1024 " " a*1024}\' /proc/meminfo; ' +
    'df -P -B1 / | awk \'NR==2{print "@disk " $2 " " $4}\'',
  mac:
    'echo "@host $(hostname)"; echo "@os $(sw_vers -productName) $(sw_vers -productVersion)"; echo "@cpus $(sysctl -n hw.ncpu)"; ' +
    'echo "@load $(sysctl -n vm.loadavg | tr -d "{}" | awk \'{print $1, $2, $3}\')"; ' +
    'echo "@boot $(sysctl -n kern.boottime | sed -E \'s/.*sec = ([0-9]+).*/\\1/\')"; echo "@now $(date +%s)"; ' +
    'echo "@mem $(sysctl -n hw.memsize) $(( $(vm_stat | awk \'/Pages free/{f=$3}/Pages inactive/{i=$3}END{print f+i}\' | tr -d .) * $(pagesize) ))"; ' +
    'df -k / | awk \'NR==2{print "@disk " $2*1024 " " $4*1024}\'',
  // Windows OpenSSH runs cmd.exe by default; PowerShell does the work and
  // prints the same "@key value" lines.
  windows:
    'powershell -NoProfile -NonInteractive -Command "' +
    "$o=Get-CimInstance Win32_OperatingSystem; $c=Get-CimInstance Win32_Processor; $d=Get-PSDrive C; " +
    "'@host '+$env:COMPUTERNAME; '@os '+$o.Caption+' '+$o.Version; '@cpus '+($c|Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum; " +
    "'@cpu '+[math]::Round(($c|Measure-Object -Property LoadPercentage -Average).Average); " +
    "'@uptime '+[int]((Get-Date)-$o.LastBootUpTime).TotalSeconds; '@mem '+($o.TotalVisibleMemorySize*1024)+' '+($o.FreePhysicalMemory*1024); " +
    "'@disk '+($d.Used+$d.Free)+' '+$d.Free" +
    '"',
}

/** "@key value" lines into numbers people read. */
export function parseMetrics(text) {
  const v = {}
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^@(\w+)\s+(.*)$/.exec(line.trim())
    if (m) v[m[1]] = m[2].trim()
  }
  const num = (x) => (x === undefined || x === '' || Number.isNaN(Number(x)) ? null : Number(x))
  const pair = (x) => String(x ?? '').split(/\s+/).map(num)
  const out = { host: v.host ?? null, os: v.os ?? null, cpus: num(v.cpus) }
  if (v.cpu !== undefined) out.cpuPercent = num(v.cpu)
  if (v.load) {
    const [l1, l5, l15] = pair(v.load)
    out.load = { '1m': l1, '5m': l5, '15m': l15 }
    if (out.cpus && l1 != null) out.cpuPercent = Math.min(100, Math.round((l1 / out.cpus) * 100))
  }
  out.uptimeSeconds = v.uptime !== undefined ? Math.round(num(v.uptime) ?? 0) : v.boot && v.now ? num(v.now) - num(v.boot) : null
  if (v.mem) {
    const [total, free] = pair(v.mem)
    out.memory = total ? { total, free, usedPercent: Math.round(((total - free) / total) * 100) } : null
  }
  if (v.disk) {
    const [total, free] = pair(v.disk)
    out.disk = total ? { total, free, usedPercent: Math.round(((total - free) / total) * 100) } : null
  }
  return out
}

const GB = 1024 ** 3
export function describeMetrics(m) {
  const parts = []
  if (m.os) parts.push(m.os)
  if (m.cpuPercent != null) parts.push(`CPU ${m.cpuPercent}%${m.cpus ? ` of ${m.cpus} cores` : ''}`)
  if (m.memory) parts.push(`memory ${m.memory.usedPercent}% used (${((m.memory.total - m.memory.free) / GB).toFixed(1)} of ${(m.memory.total / GB).toFixed(1)} GB)`)
  if (m.disk) parts.push(`disk ${m.disk.usedPercent}% used (${(m.disk.free / GB).toFixed(0)} GB free)`)
  if (m.uptimeSeconds != null) {
    const d = Math.floor(m.uptimeSeconds / 86400)
    const h = Math.floor((m.uptimeSeconds % 86400) / 3600)
    parts.push(`up ${d ? `${d} day${d === 1 ? '' : 's'} ` : ''}${h} hour${h === 1 ? '' : 's'}`)
  }
  return parts.join('; ')
}

// ---------------------------------------------------------------------------

/**
 * The SSH side of remote access for the bridge. Every call checks the
 * computer is enrolled with SSH, its host key is pinned, MERV has a key, and
 * its address is inside the user's networks; then audits what happened.
 */
export function makeRemoteAccess({ network, sessions, audit, config, run = runSsh, vet = vetHost, keyExists = hasSshKey, pinned = pinnedKeys, controlDir = PATHS.controlDir, checkFile = fileProblem }) {
  const limits = config.limits

  /** @returns {Promise<any>} */
  async function prepare(record) {
    if (!config.remoteAccess.ssh) return { error: 'SSH is turned off in the network settings on the Core.' }
    const locked = record?.id ? sessions.lockedOut?.(record.id) : null
    if (locked) return { error: locked }
    const loose = checkFile(PATHS.knownHosts, 'admin')
    if (loose) return { error: `MERV won't trust its pinned host keys: ${loose} Fix it on the Core with merv-core doctor --fix.` }
    const c = record?.enrolled
    if (!c) {
      return {
        error:
          `${record?.name ?? 'That device'} is not enrolled for remote management, so MERV may not connect to it. ` +
          'The administrator enrolls it on the Core: merv-core enroll.',
      }
    }
    if (!c.ssh) return { error: `${c.name} is enrolled without SSH, so it has no terminal.` }
    if (c.platform === 'windows' && !config.remoteAccess.windowsOpenSSH) return { error: 'Windows OpenSSH is turned off in the network settings.' }
    if (!keyExists()) return { error: 'MERV Core has no SSH key yet. Run merv-core ssh-key on the Core.' }
    if (!pinned(hostAlias(c.name)).length) {
      return { error: `${c.name} has no pinned host key, so MERV can't check it is really that computer. Enroll it again on the Core.` }
    }
    const v = await vet(c.host, config)
    if (v.error) return { error: v.error }
    return { computer: c, address: v.address }
  }

  const failure = (record, r, what) => {
    const f = classifySsh(r.code, r.stderr, r.timedOut)
    if (f) {
      audit?.log(f.kind === 'auth' ? 'auth-failure' : 'connection-failure', { device: record.name, protocol: 'ssh', what, reason: f.kind })
      if (f.kind === 'hostkey' || f.kind === 'auth') {
        network?.forgetVerified(record.id)
        sessions.authFailed?.(record.id, record.name)
      }
    }
    return f
  }

  /** Is the session's control connection still up? */
  async function masterAlive(prep) {
    const r = await run(sshArgs({ ...prep, extra: ['-o', `ControlPath=${controlPath(prep.computer.name, controlDir)}`, '-O', 'check'] }), {
      timeoutMs: 5000,
    })
    return r.code === 0
  }

  return {
    /** Open a session: a control connection that later commands reuse. */
    async connect(record, { identity = 'MERV' } = {}) {
      const prep = await prepare(record)
      if (prep.error) return prep
      const existing = sessions.find(record.id, 'ssh')
      if (existing && (await masterAlive(prep))) {
        sessions.touch(existing.id)
        return { session: existing, reused: true }
      }
      if (existing) sessions.end(existing.id, 'connection lost')
      try {
        mkdirSync(controlDir, { recursive: true, mode: 0o700 })
      } catch {}
      const cp = controlPath(prep.computer.name, controlDir)
      const idle = `${limits.sessionIdleTimeoutMinutes}m`
      const made = sessions.create({
        deviceId: record.id,
        device: record.name,
        protocol: 'ssh',
        identity: `${prep.computer.ssh.user}@${prep.computer.name} (MERV Core key) for ${identity}`,
        close: () => run(sshArgs({ ...prep, extra: ['-o', `ControlPath=${cp}`, '-O', 'exit'] }), { timeoutMs: 5000 }),
      })
      if (made.error) return made
      const r = await run(
        sshArgs({
          ...prep,
          timeoutS: limits.connectionTimeoutSeconds,
          extra: ['-o', 'ControlMaster=yes', '-o', `ControlPath=${cp}`, '-o', `ControlPersist=${idle}`, '-f', '-N'],
        }),
        { timeoutMs: (limits.connectionTimeoutSeconds + 5) * 1000 },
      )
      if (r.code !== 0) {
        sessions.end(made.session.id, 'failed')
        const f = failure(record, r, 'connect')
        return { error: f?.message ?? `Could not connect (exit ${r.code}).` }
      }
      sessions.opened(made.session.id)
      sessions.authOk?.(record.id)
      network?.markVerified(record.id, { platform: prep.computer.platform })
      audit?.log('auth-success', { device: record.name, protocol: 'ssh', user: prep.computer.ssh.user })
      return { session: made.session }
    },

    async disconnect(record) {
      const s = sessions.find(record.id, 'ssh')
      if (!s) return { error: `There is no open session with ${record.name}.` }
      sessions.end(s.id, 'disconnected by request')
      return { ok: true, session: s }
    },

    /** Run one command; through the session if one is open. */
    async exec(record, command, { timeoutS = limits.commandTimeoutSeconds, what = 'command' } = {}) {
      const prep = await prepare(record)
      if (prep.error) return prep
      if (what === 'command' && !prep.computer.allowCommands) {
        return { error: `${prep.computer.name} is enrolled without command access (allowCommands is off).` }
      }
      const s = sessions.find(record.id, 'ssh')
      const extra = s ? ['-o', `ControlPath=${controlPath(prep.computer.name, controlDir)}`, '-o', 'ControlMaster=no'] : []
      if (!s && sessions.open().length >= limits.maxConcurrentSessions) {
        return { error: `There are already ${limits.maxConcurrentSessions} remote sessions open (the limit). Disconnect one first.` }
      }
      if (what === 'command') audit?.log('terminal', { device: record.name, user: prep.computer.ssh.user, command })
      const started = Date.now()
      const r = await run(sshArgs({ ...prep, timeoutS: limits.connectionTimeoutSeconds, extra, command }), { timeoutMs: timeoutS * 1000 })
      if (s) sessions.touch(s.id)
      const f = failure(record, r, what)
      if (f && f.kind !== 'timeout') return { error: f.message }
      if (!f) sessions.authOk?.(record.id)
      network?.markVerified(record.id, { platform: prep.computer.platform })
      if (what === 'command') audit?.log('terminal-result', { device: record.name, exit: r.code, ms: Date.now() - started, timedOut: r.timedOut || undefined })
      return { code: r.code, stdout: r.stdout, stderr: r.stderr, timedOut: r.timedOut, truncated: r.truncated, viaSession: Boolean(s) }
    },

    async metrics(record) {
      const platform = record?.enrolled?.platform ?? record?.platform
      const cmd = METRICS_COMMAND[platform]
      if (!cmd) return { error: `MERV doesn't know how to read metrics on ${record?.name} (platform unknown). Enroll it with --platform.` }
      const r = await this.exec(record, cmd, { timeoutS: 30, what: 'metrics' })
      if (r.error) return r
      const m = parseMetrics(r.stdout)
      if (!m.host && !m.memory) return { error: `${record.name} answered, but not with metrics: ${(r.stderr || r.stdout).trim().slice(0, 200)}` }
      return { metrics: m }
    },

    /**
     * The arguments for an interactive shell through the session: the same
     * key, pinned host key and options as a command, with a terminal asked
     * for (-tt) because the page is the terminal. Opens the session first if
     * there isn't one, so the shell rides the session's control connection
     * and closes with it.
     */
    async shellArgs(record, { cols = 100, rows = 30, identity = 'MERV' } = {}) {
      const prep = await prepare(record)
      if (prep.error) return prep
      if (!prep.computer.allowCommands) {
        return { error: `${prep.computer.name} is enrolled without command access (allowCommands is off), so it has no terminal.` }
      }
      const c = await this.connect(record, { identity })
      if (c.error) return c
      const cp = controlPath(prep.computer.name, controlDir)
      const args = sshArgs({ ...prep, timeoutS: limits.connectionTimeoutSeconds, extra: ['-o', `ControlPath=${cp}`, '-o', 'ControlMaster=no'] })
      args[args.indexOf('-T')] = '-tt'
      // The size the page's terminal has. Unix shells only: Windows' OpenSSH
      // sizes its console from the client.
      const c2 = Math.max(20, Math.min(400, cols | 0))
      const r2 = Math.max(5, Math.min(200, rows | 0))
      if (prep.computer.platform !== 'windows') args.push(`stty cols ${c2} rows ${r2} 2>/dev/null; exec "\${SHELL:-/bin/sh}" -l`)
      return { args, session: c.session, computer: prep.computer }
    },

    /** Sign in and out again: proves the key, the host key and the route. */
    async verify(record) {
      const r = await this.exec(record, 'echo merv-ok', { timeoutS: limits.connectionTimeoutSeconds + 5, what: 'verify' })
      if (r.error) return r
      if (!/merv-ok/.test(r.stdout)) return { error: `Signed in to ${record.name}, but the test command did not run (exit ${r.code}).` }
      audit?.log('auth-success', { device: record.name, protocol: 'ssh', user: record.enrolled.ssh.user, what: 'verify' })
      return { ok: true }
    },
  }
}
