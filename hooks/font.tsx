// The font check for Apple Terminal. Frames, bars and blocks are drawn with glyphs some fonts
// lack; macOS then takes them from another font, and the lines show seams. At the start of an
// interactive session there the profile of this session's own window is read (scripts/font.js), and
// where something is missing the person is asked once, in their own words of change: profile, font,
// smoothing. Nothing is changed without their yes. /app-look font shows, sets or puts back.
// Any other terminal or system, a background or a non-interactive session: nothing is run.

import type { EngineInterface } from 'claude-code'

/** The glyphs app-look and dispatch draw. */
export const GLYPHS = '█▄▀▌│─╭╮╰╯┃▍●'
export const MENLO = 'Menlo-Regular'

/** Set before the person is asked, so it is asked once whatever becomes of the question; then their answer. */
export const ASKED_STORE = 'font-asked'
/** What each profile was before this mod's first change to it, until it is put back. */
export const BEFORE_STORE = 'font-before'

const ASK_DELAY_MS = 1_500
// Long enough for the person to answer macOS's own permission question.
const SCRIPT_MS = 60_000
// Never the first choice: the question may come while the person types, and Enter takes the first.
const CHANGE = 'Change it'

export type FontState = { profile: string; font: string; size: number; isSmooth: boolean }
/** `missing`: the glyphs the font lacks; null where the font is not known. */
type FontRead = FontState & { missing: string | null }
type Failed = { why: string }
type Log = (line: string) => void

/** Whether this session draws in Apple Terminal itself, here and not in the background. */
async function isAppleTerminal($: EngineInterface): Promise<boolean> {
  const terminal = await $.env.get('TERM_PROGRAM').catch(() => undefined)
  if (terminal !== 'Apple_Terminal') return false
  // Set for a background session, whose own terminal is not one of Terminal's windows.
  const kind = await $.env.get('CLAUDE_CODE_SESSION_KIND').catch(() => undefined)
  if (kind !== undefined && kind !== '' && kind !== 'interactive') return false
  const info = await $.session.info().catch(() => undefined)

  return info?.platform === 'macos' && info.isWorkspaceRemote !== true
}

function stateFrom(value: unknown): FontState | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { profile, font, size, isSmooth } = value as Record<string, unknown>
  if (typeof profile !== 'string' || typeof font !== 'string' || typeof size !== 'number' || typeof isSmooth !== 'boolean') return undefined

  return { profile, font, size, isSmooth }
}

/** Runs scripts/font.js, every value an argument of its own; its state, or why there is none. */
async function ask($: EngineInterface, args: string[]): Promise<FontRead | Failed> {
  const ran = await $.process.run(['/usr/bin/osascript', '-l', 'JavaScript', `${$.plugin.root}/scripts/font.js`, ...args], { timeoutMs: SCRIPT_MS }).catch((error: unknown) => ({ failed: String(error).slice(0, 120) }))
  if ('failed' in ran) return { why: ran.failed }
  let said: unknown
  try {
    said = JSON.parse(ran.stdout)
  } catch {
    return { why: ran.stderr.trim().slice(0, 120) || 'osascript gave no answer' }
  }
  const state = stateFrom(said)
  if (state !== undefined) {
    const missing = (said as { missing?: unknown }).missing

    return { ...state, missing: typeof missing === 'string' ? missing : null }
  }
  const { error, number } = (said ?? {}) as { error?: unknown; number?: unknown }
  // macOS: not authorised to send Apple events.
  if (number === -1743) return { why: 'macOS does not let this app control Terminal (System Settings, Privacy & Security, Automation)' }

  return { why: typeof error === 'string' ? error.slice(0, 160) : 'osascript gave no answer' }
}

async function readFont($: EngineInterface): Promise<FontRead | Failed> {
  return ask($, ['read', GLYPHS])
}

async function setFont($: EngineInterface, to: FontState): Promise<FontRead | Failed> {
  return ask($, ['set', to.profile, to.font, String(to.size), to.isSmooth ? 'on' : 'off'])
}

const isSame = (one: FontState, other: FontState): boolean => one.profile === other.profile && one.font === other.font && one.size === other.size && one.isSmooth === other.isSmooth

const say = (state: FontState): string => `${state.font} ${state.size}, smoothing ${state.isSmooth ? 'on' : 'off'}`

const glyphList = (glyphs: string): string => [...glyphs].join(' ')

/** What the check would change: Menlo where glyphs are missing, smoothing where it is off; undefined where all is fine. */
export function wantedOf(now: FontRead): FontState | undefined {
  const hasAll = now.missing === null || now.missing === ''
  if (hasAll && now.isSmooth) return undefined

  return { profile: now.profile, font: hasAll ? now.font : MENLO, size: now.size, isSmooth: true }
}

/** The question, saying all that would change and where. */
export function questionOf(now: FontRead, to: FontState): string {
  const faults = [now.missing ? `the font ${now.font} lacks ${glyphList(now.missing)}` : '', now.isSmooth ? '' : 'font smoothing is off'].filter(one => one !== '')
  const font = now.font === to.font ? `font ${now.font} ${now.size} (kept)` : `font ${now.font} ${now.size} to ${to.font} ${to.size}`
  const smooth = now.isSmooth ? 'smoothing on (kept)' : 'smoothing off to on'

  return `In this Terminal window ${faults.join(' and ')}, so lines and frames can show seams. Change the Terminal profile "${now.profile}": ${font}, ${smooth}? It affects every Terminal window that uses this profile. /app-look font restore puts it back.`
}

async function beforeOf($: EngineInterface): Promise<FontState[]> {
  const kept = await $.store.get(BEFORE_STORE)

  return Array.isArray(kept) ? kept.map(stateFrom).filter((one): one is FontState => one !== undefined) : []
}

/** Changes a profile, what it was kept first (only the first time); a change that failed leaves nothing kept. */
async function change($: EngineInterface, now: FontState, to: FontState): Promise<FontRead | Failed> {
  let before: FontState[]
  let isFirst = false
  try {
    before = await beforeOf($)
    isFirst = !before.some(one => one.profile === now.profile)
    if (isFirst) await $.store.set(BEFORE_STORE, [...before, { profile: now.profile, font: now.font, size: now.size, isSmooth: now.isSmooth }])
  } catch {
    return { why: 'what the profile is now could not be kept, so nothing was changed' }
  }
  const done = await setFont($, to)
  if ('why' in done && isFirst) await $.store.set(BEFORE_STORE, before).catch(() => undefined)

  return done
}

/** The check at the start of a session: silent where all is fine, else one question, once ever. */
export async function checkFont($: EngineInterface, log: Log): Promise<void> {
  if (!(await isAppleTerminal($))) return
  try {
    if ((await $.store.get(ASKED_STORE)) !== undefined) return
    const now = await readFont($)
    if ('why' in now) return log(`font: not checked: ${now.why}`)
    const to = wantedOf(now)
    if (to === undefined) return
    // Written only while unset: of two sessions starting together, one asks.
    const { isSet } = await $.store.set(ASKED_STORE, 'asked', { ifVersion: 0 })
    if (!isSet) return
    const answer = await $.ui.ask(questionOf(now, to), { options: ['Leave it', CHANGE], header: 'Font' }).catch(() => undefined)
    if (answer !== undefined) await $.store.set(ASKED_STORE, answer === CHANGE ? 'yes' : 'no').catch(() => undefined)
    if (answer !== CHANGE) return log(`font: left as it is (${answer === undefined ? 'no answer' : 'the person said no'})`)
    // The question may have been open for long: only what it said is changed.
    const still = await readFont($)
    if ('why' in still) return log(`font: not changed: ${still.why}`)
    if (!isSame(now, still)) return log('font: not changed: the profile changed while the question was open')
    const done = await change($, now, to)
    log('why' in done ? `font: not changed: ${done.why}` : `font: profile "${done.profile}" set to ${say(done)}, was ${say(now)}`)
  } catch (error) {
    log(`font: not checked: ${String(error).slice(0, 160)}`)
  }
}

/** Starts the check a moment after the session has, never waited for. */
export function checkFontSoon($: EngineInterface, log: Log): void {
  try {
    $.clock.after(ASK_DELAY_MS, () => void checkFont($, log).catch(() => undefined))
  } catch {
    // no clock: no check
  }
}

/** /app-look font [menlo|restore]: the text it answers. */
export async function fontCommand($: EngineInterface, word: string): Promise<string> {
  if (!(await isAppleTerminal($))) return 'app-look: the font check is for a session in a window of Apple Terminal on macOS; nothing to do here.'
  if (word === 'restore') {
    let left = await beforeOf($).catch(() => [])
    if (left.length === 0) return 'app-look: nothing to put back: app-look has not changed a Terminal profile.'
    await $.store.set(ASKED_STORE, 'no').catch(() => undefined)
    const lines: string[] = []
    for (const one of left) {
      const done = await setFont($, one)
      if ('why' in done) {
        lines.push(`profile "${one.profile}" not put back: ${done.why}`)
        continue
      }
      lines.push(`profile "${one.profile}" is back to ${say(done)}`)
      left = left.filter(other => other !== one)
      await $.store.set(BEFORE_STORE, left).catch(() => undefined)
    }

    return `app-look: ${lines.join('; ')}.`
  }
  const now = await readFont($)
  if ('why' in now) return `app-look: the font could not be read: ${now.why}.`
  if (word === 'menlo') {
    const to = { profile: now.profile, font: MENLO, size: now.size, isSmooth: true }
    if (isSame(now, to)) return `app-look: Terminal profile "${now.profile}" already has ${say(now)}.`
    await $.store.set(ASKED_STORE, 'yes').catch(() => undefined)
    const done = await change($, now, to)
    if ('why' in done) return `app-look: not changed: ${done.why}.`

    return `app-look: Terminal profile "${done.profile}" now has ${say(done)} (it had ${say(now)}), in every window that uses it. /app-look font restore puts back what it was before app-look's first change.`
  }
  const glyphs = now.missing === null ? 'Whether it has every glyph drawn here is not known' : now.missing === '' ? 'It has every glyph drawn here' : `It lacks ${glyphList(now.missing)}`
  const kept = (await beforeOf($).catch(() => [])).map(one => ` /app-look font restore puts profile "${one.profile}" back to ${say(one)}.`).join('')

  return `app-look: this window uses the Terminal profile "${now.profile}": ${say(now)}. ${glyphs}. /app-look font menlo sets ${MENLO} ${now.size}, smoothing on, for every window that uses the profile.${kept}`
}
