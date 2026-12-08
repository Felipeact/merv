import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { TEXT } from './blocks.mjs'

/**
 * The phone: Apple Shortcuts, run on whatever iPhone (or Mac) the interface is
 * open on.
 *
 * iOS lets no app drive another, so there is no tapping through apps the way
 * the android server does. What iOS does allow is a page opening
 * `shortcuts://run-shortcut?name=…`, which hands a named Shortcut to the
 * Shortcuts app with optional text input. That turns out to be most of what an
 * assistant wants on a phone — send a message, call someone, set an alarm,
 * start a Focus, play a playlist, toggle a HomeKit scene — and none of it needs
 * Siri switched on: Shortcuts is its own app.
 *
 * The user builds the Shortcuts; MERV only runs them by name. MERV_SHORTCUTS
 * lists them so the model knows what exists, as `Name` or `Name: what it does`,
 * separated by `;` or new lines.
 *
 * Effectful by nature (a Shortcut can text someone), so the server is only
 * built when writes are allowed, the same gate as the acting browser tools.
 * iOS adds its own: the first time a page opens Shortcuts it asks, and a
 * Shortcut can be set to ask before running.
 *
 * @param {(op: string, args: object) => void} emit - pushes one ui message
 * @param {{ shortcuts?: string }} [opts]
 */
export function phoneServer(emit, { shortcuts = process.env.MERV_SHORTCUTS ?? '' } = {}) {
  const known = parseShortcuts(shortcuts)
  const list = known.length
    ? 'Shortcuts the user has set up:\n' +
      known.map((s) => `- "${s.name}"${s.does ? `: ${s.does}` : ''}`).join('\n')
    : 'The user has not listed their Shortcuts. Run one only when they name it.'

  return createSdkMcpServer({
    name: 'merv_phone',
    version: '1.0.0',
    instructions:
      "Runs Apple Shortcuts on the user's iPhone (or Mac), where the interface " +
      'is open. This is how you act on their phone: texts, calls, alarms, ' +
      'Focus modes, music, smart-home scenes.\n\n' +
      list,
    alwaysLoad: true,
    tools: [
      tool(
        'run_shortcut',
        'Run one of the user\'s Apple Shortcuts on their phone, by its exact ' +
          'name, optionally passing text as its input (a message body, a ' +
          'contact, a time). The phone switches to the Shortcuts app to run ' +
          'it, so say what you are doing first, briefly, and do not expect a ' +
          'result back: the tool reports that the request reached the phone, ' +
          'not what the Shortcut did. Use only names the user has set up or ' +
          'just told you.\n\n' +
          list,
        {
          name: z.string().describe('The Shortcut\'s exact name, as shown in the Shortcuts app.'),
          input: z
            .union([z.string(), z.null()])
            .optional()
            .catch(undefined)
            .describe('Text to pass to the Shortcut as its input. Leave out if it takes none.'),
        },
        async (args) => {
          const name = String(args.name ?? '').trim()
          if (!name) return refuse('Not run: give the Shortcut\'s name.')
          if (name.length > 120) return refuse('Not run: that name is too long to be a Shortcut.')
          const input = typeof args.input === 'string' ? args.input.slice(0, 4000) : ''
          emit('shortcut', { name, input })
          return ok(
            `Sent "${name}" to the phone. It will open Shortcuts to run it; ` +
              'iOS may ask the user to confirm the first time.',
          )
        },
      ),
    ],
  })
}

/** "A: does x; B" or one per line -> [{ name, does }]. Exported for tests. */
export function parseShortcuts(raw) {
  return String(raw)
    .split(/[;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.indexOf(':')
      return i > 0
        ? { name: s.slice(0, i).trim(), does: s.slice(i + 1).trim() }
        : { name: s, does: '' }
    })
    .filter((s) => s.name)
}

const ok = (text) => ({ content: [{ type: TEXT, text }] })
const refuse = (text) => ({ isError: true, content: [{ type: TEXT, text }] })
