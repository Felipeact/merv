import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chmodSync, chownSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileProblem } from './device-security.mjs'

/**
 * Remote-desktop passwords (RDP and VNC have no keys the way SSH does).
 *
 * They are never stored in plain text and never in the inventory:
 *
 *   /etc/merv/desktop-secrets.json   the passwords, encrypted with AES-256-GCM,
 *                                    written by root (merv-core enroll), mode
 *                                    0640, readable by the service's group only
 *   ~/.merv/secret.key               the key, 32 random bytes, mode 0600,
 *                                    owned by the service user
 *
 * The two live apart so a copy of /etc (a backup, a config repo) holds
 * nothing usable, and the service can read but not change what the
 * administrator stored. Each entry is bound to its computer's name, so an
 * entry copied onto another computer fails to decrypt.
 */

const MERV_HOME = process.env.MERV_HOME?.trim() || join(homedir(), '.merv')
export const SECRET_PATHS = Object.freeze({
  store: process.env.MERV_DESKTOP_SECRETS?.trim() || '/etc/merv/desktop-secrets.json',
  key: process.env.MERV_SECRET_KEY?.trim() || join(MERV_HOME, 'secret.key'),
})

export function readKey(path = SECRET_PATHS.key) {
  try {
    const key = readFileSync(path)
    return key.length === 32 ? key : null
  } catch {
    return null
  }
}

/** For the administrator's CLI: the key, made if there is none yet. */
export function ensureKey(path = SECRET_PATHS.key) {
  const have = readKey(path)
  if (have) return have
  if (existsSync(path)) throw new Error(`${path} is not a 32-byte key; move it aside and try again.`)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const key = randomBytes(32)
  writeFileSync(path, key, { mode: 0o600, flag: 'wx' })
  chmodSync(path, 0o600)
  return key
}

const aadFor = (name) => Buffer.from(`merv-desktop:${String(name).toLowerCase()}`)

export function seal(key, name, plaintext) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  c.setAAD(aadFor(name))
  const data = Buffer.concat([c.update(String(plaintext), 'utf8'), c.final()])
  return { v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }
}

export function unseal(key, name, box) {
  if (box?.v !== 1) throw new Error('unknown secret format')
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'))
  d.setAAD(aadFor(name))
  d.setAuthTag(Buffer.from(box.tag, 'base64'))
  return Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8')
}

function readStore(path) {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    return raw && typeof raw === 'object' && raw.secrets && typeof raw.secrets === 'object' ? raw : { secrets: {} }
  } catch (err) {
    if (err?.code === 'ENOENT') return { secrets: {} }
    throw err
  }
}

/**
 * A computer's stored desktop password, or why there is none.
 * @returns {{ password?: string, error?: string }}
 */
export function loadDesktopSecret(name, protocol, { store = SECRET_PATHS.store, keyPath = SECRET_PATHS.key, checkFile = fileProblem } = {}) {
  // Loose permissions mean someone else may have read or replaced them: not used until fixed.
  const loose = checkFile(store, 'sealed') ?? checkFile(keyPath, 'private')
  if (loose) return { error: `The stored desktop passwords are not used: ${loose} Fix it on the Core with merv-core doctor --fix.` }
  let entry
  try {
    entry = readStore(store).secrets[`${String(name).toLowerCase()}/${protocol}`]
  } catch (err) {
    return { error: `Could not read the stored desktop passwords (${err.code ?? err.message}).` }
  }
  if (!entry) return {}
  const key = readKey(keyPath)
  if (!key) return { error: `The key for the stored desktop passwords (${keyPath}) is missing; set the password again with merv-core enroll.` }
  try {
    return { password: unseal(key, `${name}/${protocol}`, entry) }
  } catch {
    return { error: `The stored ${protocol.toUpperCase()} password for ${name} could not be decrypted (the key changed?). Set it again with merv-core enroll.` }
  }
}

/**
 * For the administrator's CLI (as root): store or remove a password. The file
 * stays readable by the group that owns the service's folder, nobody else.
 */
export function storeDesktopSecret(name, protocol, password, { store = SECRET_PATHS.store, keyPath = SECRET_PATHS.key } = {}) {
  const data = readStore(store)
  const id = `${String(name).toLowerCase()}/${protocol}`
  if (password == null) delete data.secrets[id]
  else data.secrets[id] = seal(ensureKey(keyPath), `${name}/${protocol}`, password)
  mkdirSync(dirname(store), { recursive: true })
  const tmp = `${store}.tmp-${process.pid}`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o640 })
  chmodSync(tmp, 0o640)
  try {
    // root:<the service's group>, so the service reads it and cannot write it.
    const gid = statSync(dirname(keyPath)).gid
    if (process.getuid?.() === 0) chownSync(tmp, 0, gid)
  } catch {}
  renameSync(tmp, store)
}

/** Forget every password a computer had. */
export function removeDesktopSecrets(name, opts = {}) {
  for (const p of ['rdp', 'vnc']) {
    try {
      if (readStore(opts.store ?? SECRET_PATHS.store).secrets[`${String(name).toLowerCase()}/${p}`]) storeDesktopSecret(name, p, null, opts)
    } catch {}
  }
}
