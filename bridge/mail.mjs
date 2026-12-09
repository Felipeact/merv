import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'
import { z } from 'zod'

/**
 * Gmail with an app password: no Google app, no client ID.
 *
 * Google's own Gmail connector only works with an OAuth client registered in
 * Google Cloud (see connector-catalog.mjs). An app password — sixteen letters
 * made at myaccount.google.com/apppasswords, for an account with 2-Step
 * Verification — works over plain IMAP and SMTP instead, so MERV can read,
 * draft and send with nothing registered anywhere. It reaches all the mail,
 * and is removed at that page whenever the user likes.
 *
 * The address and password come from connectors.mjs (mailGet), the password
 * sealed there; this file only opens a connection when a tool runs, and
 * closes it again. The hosts are fixed and their certificates always checked.
 *
 * Sending is the one thing here that reaches other people, so mail_send is
 * built only with actions on and a screen to confirm on: the page shows the
 * whole mail with SEND and CANCEL, and only the button sends. The model
 * cannot say yes for the user. The audit log records that a mail went and to
 * how many people, never who, the subject or the text.
 */

const IMAP = { host: 'imap.gmail.com', port: 993, secure: true }
const SMTP = { host: 'smtp.gmail.com', port: 465, secure: true }
const MAX_TEXT = 30_000
const MAX_THREAD = 15

export const ADDRESS = /^[^\s@<>(),;:"]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/

/** Google shows the password as four groups of four; any spacing is fine. */
export function cleanPassword(p) {
  const s = String(p ?? '').replace(/\s+/g, '')
  return /^[a-z]{16}$/i.test(s) ? s.toLowerCase() : null
}

/** Plain words for what a server said, never with the password in them. */
function plain(err) {
  const t = String(err?.responseText ?? err?.response ?? err?.message ?? err)
  if (err?.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials|535|Username and Password not accepted/i.test(t)) {
    return 'Google refused the address or app password. Check both, or make a new app password at myaccount.google.com/apppasswords.'
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|getaddrinfo/i.test(t)) return 'Gmail could not be reached from here.'
  return t.slice(0, 200)
}

const one = (a) => (a?.name ? `${a.name} <${a.address}>` : (a?.address ?? ''))
const many = (l) => (l ?? []).map(one).filter(Boolean).join(', ')

/** Text from an HTML part, good enough to read aloud. */
function fromHtml(h) {
  return String(h)
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** The part to read: the first text/plain, else the first text/html. */
function textPart(node, want = 'text/plain') {
  if (!node) return null
  if (node.type === want && node.disposition !== 'attachment') return node.part ?? '1'
  for (const c of node.childNodes ?? []) {
    const f = textPart(c, want)
    if (f) return f
  }
  return null
}

async function readStream(s, cap) {
  const chunks = []
  let size = 0
  for await (const chunk of s) {
    chunks.push(Buffer.from(chunk))
    size += chunk.length
    if (size > cap * 4) break
  }
  return Buffer.concat(chunks).toString('utf8').slice(0, cap)
}

/**
 * The Gmail account itself, over IMAP and SMTP. Each call is one connection.
 * @param {{ address: string, password: string }} creds
 * @param {{ imap?: any, smtp?: any }} [hosts] tests point these at loopback
 */
export function gmailClient(creds, hosts = {}) {
  const imapOpts = { ...IMAP, ...hosts.imap }
  const smtpOpts = { ...SMTP, ...hosts.smtp }

  async function withImap(fn) {
    const client = new ImapFlow({ ...imapOpts, auth: { user: creds.address, pass: creds.password }, logger: false, emitLogs: false })
    try {
      await client.connect()
    } catch (err) {
      throw new Error(plain(err))
    }
    try {
      return await fn(client)
    } finally {
      await client.logout().catch(() => client.close())
    }
  }

  /** Gmail's folders have local names ("Todos os e-mails"); find them by use. */
  async function folder(client, use, fallback) {
    const list = await client.list()
    return list.find((b) => b.specialUse === use)?.path ?? fallback
  }

  function compose(m, extra = {}) {
    return { from: creds.address, to: m.to, cc: m.cc || undefined, subject: m.subject, text: m.body, ...extra }
  }

  /** For a reply: the last message of the thread, so it threads in Gmail. */
  async function replyHeaders(client, thread) {
    if (!thread) return {}
    const uids = (await client.search({ threadId: String(thread) }, { uid: true })) || []
    const last = uids.at(-1)
    if (!last) throw new Error('That conversation was not found.')
    const m = await client.fetchOne(String(last), { envelope: true }, { uid: true })
    const id = m?.envelope?.messageId
    if (!id) return {}
    const subj = m.envelope.subject ?? ''
    return { inReplyTo: id, references: id, subjectHint: /^re:/i.test(subj) ? subj : `Re: ${subj}` }
  }

  return {
    async test() {
      await withImap(async () => {})
      return { ok: true }
    },

    async search(query, limit = 10) {
      return withImap(async (client) => {
        const lock = await client.getMailboxLock(await folder(client, '\\All', 'INBOX'))
        try {
          const uids = (await client.search({ gmraw: String(query || 'in:inbox') }, { uid: true })) || []
          const pick = uids.slice(-Math.min(Math.max(1, limit), 25)).reverse()
          if (!pick.length) return []
          const out = []
          for await (const m of client.fetch(pick.join(','), { envelope: true, threadId: true, flags: true }, { uid: true })) {
            out.push({
              thread: m.threadId ?? null,
              from: many(m.envelope?.from),
              subject: m.envelope?.subject ?? '',
              date: m.envelope?.date ? new Date(m.envelope.date).toISOString() : null,
              unread: !m.flags?.has?.('\\Seen'),
            })
          }
          return out.sort((a, b) => String(b.date).localeCompare(String(a.date)))
        } finally {
          lock.release()
        }
      })
    },

    async thread(thread) {
      return withImap(async (client) => {
        const lock = await client.getMailboxLock(await folder(client, '\\All', 'INBOX'))
        try {
          const uids = ((await client.search({ threadId: String(thread) }, { uid: true })) || []).slice(-MAX_THREAD)
          if (!uids.length) throw new Error('That conversation was not found.')
          const metas = []
          for await (const m of client.fetch(uids.join(','), { envelope: true, bodyStructure: true }, { uid: true })) metas.push(m)
          const parts = []
          let room = MAX_TEXT
          for (const m of metas) {
            if (room <= 0) break
            const plainPart = textPart(m.bodyStructure)
            const htmlPart = plainPart ? null : textPart(m.bodyStructure, 'text/html')
            const part = plainPart ?? htmlPart
            let text = ''
            if (part) {
              const d = await client.download(String(m.uid), part, { uid: true })
              if (d?.content) text = await readStream(d.content, room)
              if (htmlPart) text = fromHtml(text)
            }
            text = text.trim().slice(0, room)
            room -= text.length
            parts.push({
              from: many(m.envelope?.from),
              to: many(m.envelope?.to),
              cc: many(m.envelope?.cc),
              subject: m.envelope?.subject ?? '',
              date: m.envelope?.date ? new Date(m.envelope.date).toISOString() : null,
              text,
            })
          }
          return parts
        } finally {
          lock.release()
        }
      })
    },

    async draft(m) {
      return withImap(async (client) => {
        const lock = await client.getMailboxLock(await folder(client, '\\All', 'INBOX'))
        let extra = {}
        try {
          const r = await replyHeaders(client, m.thread)
          extra = r.inReplyTo ? { inReplyTo: r.inReplyTo, references: r.references, subject: m.subject || r.subjectHint } : {}
        } finally {
          lock.release()
        }
        const raw = await new MailComposer(compose(m, extra)).compile().build()
        await client.append(await folder(client, '\\Drafts', '[Gmail]/Drafts'), raw, ['\\Draft', '\\Seen'])
        return { ok: true }
      })
    },

    async send(m) {
      let extra = {}
      if (m.thread) {
        extra = await withImap(async (client) => {
          const lock = await client.getMailboxLock(await folder(client, '\\All', 'INBOX'))
          try {
            const r = await replyHeaders(client, m.thread)
            return r.inReplyTo ? { inReplyTo: r.inReplyTo, references: r.references, subject: m.subject || r.subjectHint } : {}
          } finally {
            lock.release()
          }
        })
      }
      const t = nodemailer.createTransport({ ...smtpOpts, auth: { user: creds.address, pass: creds.password } })
      try {
        // Gmail files a copy in Sent by itself.
        await t.sendMail(compose(m, extra))
      } catch (err) {
        throw new Error(plain(err))
      } finally {
        t.close()
      }
      return { ok: true }
    },
  }
}

/** Addresses as the model gives them: a list, or one string with commas. */
function addresses(v) {
  const list = (Array.isArray(v) ? v : String(v ?? '').split(','))
    .map((s) => String(s).trim())
    .filter(Boolean)
  const bare = (s) => s.match(/<([^>]+)>$/)?.[1] ?? s
  for (const a of list) if (!ADDRESS.test(bare(a))) throw new Error(`"${a}" is not an email address.`)
  return list
}

const text = (t) => ({ content: [{ type: /** @type {const} */ ('text'), text: typeof t === 'string' ? t : JSON.stringify(t) }] })
const failed = (err) => ({ content: [{ type: /** @type {const} */ ('text'), text: `Mail: ${err?.message ?? err}` }], isError: true })

const mailShape = {
  to: z.union([z.string(), z.array(z.string())]).describe('Recipients: one address, a comma-separated list, or an array.'),
  cc: z.union([z.string(), z.array(z.string())]).optional().describe('Copies, the same way. Optional.'),
  subject: z.string().max(300).optional().describe('Subject. For a reply it may be left out: "Re: …" of the conversation is used.'),
  body: z.string().max(20_000).describe('The whole text of the mail, plain text.'),
  thread: z.string().max(40).optional().describe('To reply inside a conversation: its thread id from mail_search.'),
}

/**
 * The tools. `client()` gives a gmailClient, or null when no app password is
 * set up. `confirm(mail)` asks the screen and resolves true only for SEND;
 * without it, or without writes, mail_send is not built at all.
 * @param {{ client: () => any, allowWrites?: boolean, confirm?: ((m: any) => Promise<boolean>) | null, audit?: any, who?: string }} opts
 */
export function mailServer({ client, allowWrites = false, confirm = null, audit = null, who = 'MERV' }) {
  const need = () => {
    const c = client()
    if (!c) throw new Error('Gmail with an app password is not set up. Settings → Connectors → Gmail.')
    return c
  }
  const mail = (a) => ({
    to: addresses(a.to),
    cc: a.cc ? addresses(a.cc) : [],
    subject: String(a.subject ?? '').trim(),
    body: String(a.body ?? ''),
    thread: a.thread ? String(a.thread) : null,
  })
  const tools = [
    tool(
      'mail_search',
      'Search the Gmail account set up with an app password, with Gmail search words (from:, to:, subject:, is:unread, newer_than:2d, in:inbox…). Returns each message\'s thread id, sender, subject, date and whether it is unread; newest first.',
      { query: z.string().max(300).describe('Gmail search, e.g. "is:unread in:inbox" or "from:ana newer_than:7d".'), limit: z.number().int().min(1).max(25).optional() },
      async (a) => {
        try {
          return text(await need().search(a.query, a.limit ?? 10))
        } catch (err) {
          return failed(err)
        }
      },
    ),
    tool(
      'mail_read_thread',
      'Read a whole Gmail conversation as plain text, oldest first, by the thread id mail_search gave.',
      { thread: z.string().max(40) },
      async (a) => {
        try {
          return text(await need().thread(a.thread))
        } catch (err) {
          return failed(err)
        }
      },
    ),
    tool(
      'mail_draft',
      'Save a mail as a draft in Gmail\'s Drafts, for the user to look at and send themselves. Nobody receives anything. Pass thread to make it a reply in that conversation.',
      mailShape,
      async (a) => {
        try {
          await need().draft(mail(a))
          return text('Saved in Gmail → Drafts.')
        } catch (err) {
          return failed(err)
        }
      },
    ),
  ]
  if (allowWrites && confirm) {
    tools.push(
      tool(
        'mail_send',
        'Send a mail from the Gmail account. The screen shows the whole mail with SEND and CANCEL and only the user\'s press sends it; say in a few words what it says first. If they cancel, it is not sent; do not try again unless they ask. Pass thread to reply in that conversation.',
        mailShape,
        async (a) => {
          try {
            const m = mail(a)
            if (!m.subject && !m.thread) throw new Error('A new mail needs a subject.')
            const c = need()
            const yes = await confirm({ to: m.to, cc: m.cc, subject: m.subject || '(reply)', body: m.body })
            if (!yes) return text('Not sent: the user did not press SEND.')
            await c.send(m)
            audit?.log?.('mail-sent', { recipients: m.to.length + m.cc.length, who })
            return text('Sent.')
          } catch (err) {
            return failed(err)
          }
        },
      ),
    )
  }
  return createSdkMcpServer({
    name: 'merv_mail',
    version: '1.0.0',
    instructions: 'The user\'s Gmail, through an app password: search, read, draft, and send with the user\'s press on the screen.',
    tools,
  })
}
