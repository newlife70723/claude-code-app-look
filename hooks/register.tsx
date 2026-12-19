import type { EngineInterface, Register, RenderComponent, RenderElement, ResolveInput } from 'claude-code'
import type { TaskMark, TaskMarks } from '../types'
import { checkFontSoon, fontCommand } from './font'
import { drawRich, drawTyped, extraRowsOf, isRichOn, RICH, rich, RICH_STORE, typedHeightOf, typedRowsOf, typedTextOf, wrappedRows } from './rich'

// The terminal's conversation, laid out the way the Claude Code app lays it:
//   - what the person typed is a bubble on the right;
//   - a reply is clean text at a reading width, with no bullet;
//   - a tool call is one quiet line (a mark, a verb, what it worked on), and
//     the output of the calls that only look things up is folded away;
//   - the line that closes a turn says "Worked for 3s".
// ctrl+o still shows everything in full: every hook here passes when the row
// is drawn expanded.

const BUBBLE = '#343b4a'
const READING_COLUMNS = 104
const BUBBLE_SHARE = 0.72
const BUBBLE_MAX_LINES = 14
const OUTPUT_LINES = 3

/** The calls drawn as one quiet line; any other keeps the engine's row. */
const QUIET = new Set([
  'Read',
  'Edit',
  'Write',
  'NotebookEdit',
  'Bash',
  'PowerShell',
  'Grep',
  'Glob',
  'WebFetch',
  'WebSearch',
  'Skill',
  'ToolSearch',
])
/** Of those, the ones whose result is folded away: they only look things up. */
const FOLDED = new Set(['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'Skill', 'ToolSearch'])
const SHELLS = new Set(['Bash', 'PowerShell'])

function isQuiet(tool: string): boolean {
  return QUIET.has(tool) || tool.startsWith('mcp__')
}

/** How many terminal cells a character takes: two for a wide (CJK) one. */
function cellsOf(char: string): number {
  const code = char.codePointAt(0) ?? 0
  const isWide =
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)

  return isWide ? 2 : 1
}

function widthOf(line: string): number {
  let cells = 0
  for (const char of line) cells += cellsOf(char)

  return cells
}

function field(input: unknown, name: string): string {
  if (typeof input !== 'object' || input === null) return ''
  const value: unknown = (input as Record<string, unknown>)[name]

  return typeof value === 'string' ? value : ''
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(part => part !== '')

  return parts[parts.length - 1] ?? path
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

type Row = { done: string; doing: string; what: string }

/** A call in a few words: what it did, what it is doing, and to what. */
function rowOf(tool: string, input: unknown): Row {
  if (tool === 'Read') return { done: 'Read', doing: 'Reading', what: baseName(field(input, 'file_path')) }
  if (tool === 'Edit' || tool === 'NotebookEdit') {
    const path = field(input, 'file_path') || field(input, 'notebook_path')

    return { done: 'Edited', doing: 'Editing', what: baseName(path) }
  }
  if (tool === 'Write') return { done: 'Wrote', doing: 'Writing', what: baseName(field(input, 'file_path')) }
  if (SHELLS.has(tool)) {
    // What the command is for, where the model said; the command itself otherwise.
    const what = oneLine(field(input, 'description')) || oneLine(field(input, 'command'))

    return { done: 'Ran', doing: 'Running', what }
  }
  if (tool === 'Grep') return { done: 'Searched for', doing: 'Searching for', what: field(input, 'pattern') }
  if (tool === 'Glob') return { done: 'Looked for files', doing: 'Looking for files', what: field(input, 'pattern') }
  if (tool === 'WebFetch') return { done: 'Fetched', doing: 'Fetching', what: field(input, 'url') }
  if (tool === 'WebSearch') return { done: 'Searched the web for', doing: 'Searching the web for', what: field(input, 'query') }
  if (tool === 'Skill') return { done: 'Used skill', doing: 'Loading skill', what: field(input, 'skill') }
  if (tool === 'ToolSearch') return { done: 'Looked up tools', doing: 'Looking up tools', what: field(input, 'query') }
  if (tool.startsWith('mcp__')) {
    const [, server = '', ...name] = tool.split('__')

    return { done: 'Used', doing: 'Using', what: `${server.replace(/_/g, ' ')}: ${name.join(' ').replace(/_/g, ' ')}` }
  }

  return { done: 'Used', doing: 'Using', what: tool }
}

/** The last lines a shell command printed, and how many came before them. */
function tailOf(output: unknown): { lines: string[]; hidden: number } {
  const text = [field(output, 'stdout'), field(output, 'stderr')].filter(part => part.trim() !== '').join('\n')
  const all = text.split(/\r?\n/).filter(line => line.trim() !== '')

  return { lines: all.slice(-OUTPUT_LINES), hidden: Math.max(0, all.length - OUTPUT_LINES) }
}

type Item = { level: number; mark: string; text: string }
type Part = { kind: 'text'; text: string } | { kind: 'list'; items: Item[]; isRoomy: boolean }

const ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(\S.*)$/
const FENCE = /^\s*(```|~~~)/
const MARK_COLUMNS = 4
const ROOMY_FROM = 56

/**
 * A reply cut into its lists and everything else, so a list can be laid out
 * as entries: a mark in a column of its own, the entry's text beside it, its
 * wrapped lines under the text and never under the mark. A code fence is
 * never read as a list.
 */
function partsOf(markdown: string): Part[] {
  const parts: Part[] = []
  let plain: string[] = []
  let items: Item[] = []
  let hasGap = false
  let isFenced = false
  const endPlain = (): void => {
    const text = plain.join('\n').replace(/^\s*\n/, '').replace(/\s+$/, '')
    if (text !== '') parts.push({ kind: 'text', text })
    plain = []
  }
  const endList = (): void => {
    if (items.length === 0) return
    const isRoomy = hasGap || items.some(item => item.text.includes('\n') || widthOf(item.text) > ROOMY_FROM)
    parts.push({ kind: 'list', items, isRoomy })
    items = []
    hasGap = false
  }
  const lines = markdown.split(/\r?\n/)
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? ''
    if (FENCE.test(line)) {
      // A fence under an entry belongs to it; any other is plain text.
      const last = items[items.length - 1]
      if (last !== undefined && /^\s{2,}/.test(line)) {
        last.text += `\n${line.trim()}`
        isFenced = !isFenced
        continue
      }
      endList()
      isFenced = !isFenced
      plain.push(line)
      continue
    }
    if (isFenced) {
      const last = items[items.length - 1]
      if (last !== undefined) last.text += `\n${line.replace(/^\s{2,4}/, '')}`
      else plain.push(line)
      continue
    }
    const found = ITEM.exec(line)
    if (found !== null) {
      if (items.length === 0) endPlain()
      const indent = (found[1] ?? '').replace(/\t/g, '    ').length
      const mark = found[2] ?? '-'
      items.push({ level: indent >= 5 ? 2 : indent >= 2 ? 1 : 0, mark: /\d/.test(mark) ? mark : '', text: found[3] ?? '' })
      continue
    }
    const last = items[items.length - 1]
    if (last !== undefined) {
      if (line.trim() === '') {
        // A blank line stays in the list only when an entry follows it.
        const following = lines.slice(at + 1).find(one => one.trim() !== '') ?? ''
        if (ITEM.test(following) || /^\s{2,}\S/.test(following)) {
          hasGap = true
          continue
        }
      } else if (/^\s{2,}\S/.test(line)) {
        last.text += `\n${line.trim()}`
        continue
      }
      endList()
    }
    plain.push(line)
  }
  endList()
  endPlain()

  return parts
}

// Which replies are working notes: text the model wrote and then went on to
// call a tool, as against the answer a turn ends on. Known only for what was
// written while this copy of the mod was loaded; anything older draws bright.
const run = {
  isTurnRunning: false,
  // The newest reply text drawn in the running turn, not yet followed by a call.
  latest: undefined as string | undefined,
  seen: new Set<string>(),
  notes: new Set<string>(),
  // Replies already told in the log (one line each, the first time they are drawn).
  logged: new Set<string>(),
}

// A new message of the person's goes to the top of the window, as in the app,
// and the reply grows under it. The engine moves a transcript row only where
// the transcript scrolls (the fullscreen terminal) and only in answer to the
// person's own input, so the move is asked for inside the prompt.submit hook,
// once the new row has been drawn. (A session.append hook is too late: there
// the engine answers 'not person-initiated'.)
// What came of each try is kept in ~/.claude/app-look-log.txt.
const top = {
  logged: new Set<string>(),
  writes: Promise.resolve() as Promise<unknown>,
  // Log lines whose write took too long (told with the next line written).
  lateWrites: 0,
  // Told the id of the next message row drawn for the first time.
  waiter: undefined as ((id: string) => void) | undefined,
}

// A view scrolls no further than its content: a message just typed is the
// last thing there is, so it cannot rise to the top by itself. As the app
// does, the mod keeps blank rows under the newest row of the reply, as many
// as the window has left below the message and what was answered so far;
// they shrink as the reply grows and are gone once it fills the window.
const RESERVED_ROWS = 8 // the prompt, its rule and hints, the working line
const space = {
  // The row of the message at the top, as `component:requestId`; undefined
  // until the person types one while this copy of the mod is loaded.
  anchor: undefined as string | undefined,
  // The rows drawn since, in the order they came, and how tall each is.
  order: [] as string[],
  heights: new Map<string, number>(),
  // How many blank rows each was last drawn with.
  filled: new Map<string, number>(),
  // Rows of earlier turns: never given space.
  old: new Set<string>(),
  // A row of this turn was drawn out of view: the reply already reaches past the window, so no
  // blank rows until the next message (a row's height out of view is only a guess, and a
  // low guess left a block of blank rows under a long reply).
  isOverflowed: false,
  endedAt: 0,
  isDue: false,
}

type Spaced = {
  component: string
  requestId?: string
  viewport?: { rows: number; isFullscreen?: boolean }
  props: { onScreen?: { of: number } | null }
}

/** Every row draws again soon: the one that was last gives its space up. */
function redrawSoon($: EngineInterface): void {
  if (space.isDue) return
  space.isDue = true
  try {
    $.clock.after(20, () => {
      space.isDue = false
      $.ui.invalidate('ui.render')
    })
  } catch {
    space.isDue = false
  }
}

/**
 * How tall a row of the reply counts: its real height once the engine has
 * laid it out without space under it (`had` 0, `laid` its onScreen `of`).
 * Scrolled out of view (onScreen null: `laid` null), a row keeps the height it
 * last counted: falling back to the estimate there changed the blank rows
 * under the newest row, which moved the view, which scrolled the row at the
 * top in and out of view again, so the transcript shook by the difference.
 * Otherwise (drawn with blank rows under it, or a surface that does not say)
 * it counts its estimate, which follows the reply as it grows.
 */
export function heightOf(had: number, laid: number | null | undefined, known: number | undefined, estimate: number): number {
  if (had === 0 && typeof laid === 'number') return laid
  if (laid === null && known !== undefined) return known

  return Math.max(0, estimate)
}

/**
 * How many blank rows to draw under this row now: none unless it is the
 * newest row of the turn the person's last message started.
 */
function spaceUnder($: EngineInterface, e: Spaced, estimate: number): number {
  const key = `${e.component}:${e.requestId ?? ''}`
  if (space.anchor === undefined) {
    space.old.add(key)

    return 0
  }
  if (e.viewport?.isFullscreen !== true || e.requestId === undefined || space.old.has(key)) return 0
  if (!space.order.includes(key)) {
    // A row not seen before is the reply's next one only while the turn runs
    // (or just ended): at any other time it is an old row scrolled into view.
    const isLive = run.isTurnRunning || Date.now() - space.endedAt < 3000
    if (!isLive) {
      space.old.add(key)

      return 0
    }
    space.order.push(key)
    redrawSoon($)
  }
  const onScreen = e.props.onScreen
  space.heights.set(key, heightOf(space.filled.get(key) ?? 0, onScreen === null ? null : onScreen?.of, space.heights.get(key), estimate))
  // Out of view: the turn's rows no longer fit the window; latched for the turn, so the rows never come and go (no shaking).
  if (onScreen === null) space.isOverflowed = true
  if (space.order[space.order.length - 1] !== key) {
    space.filled.set(key, 0)

    return 0
  }
  if (space.isOverflowed) {
    space.filled.set(key, 0)

    return 0
  }
  let used = 0
  for (const rows of space.heights.values()) used += rows
  const fill = Math.max(0, e.viewport.rows - RESERVED_ROWS - used)
  space.filled.set(key, fill)
  if (e.component === 'UserMessage' || e.component === 'TurnDuration') {
    logTop($, `space under ${e.component}: window ${e.viewport.rows}, reply so far ${used}, blank ${fill}, rows ${space.order.length}`)
  }

  return fill
}

/** The message just typed becomes the one at the top. */
function anchorAt(key: string): void {
  for (const one of space.order) space.old.add(one)
  space.anchor = key
  space.order = [key]
  space.heights.clear()
  space.filled.clear()
  space.isOverflowed = false
}

/** About how many rows a text takes at a width. */
function rowsOf(text: string, width: number): number {
  let rows = 0
  for (const line of text.split(/\r?\n/)) rows += Math.max(1, Math.ceil(widthOf(line) / Math.max(10, width)))

  return rows
}

/** What a wait for the engine gives where it took longer than allowed. */
const LATE: unique symbol = Symbol('late')

/** The engine's answer, or LATE once `ms` have passed: a drawing never hangs on one call. */
async function within<T>($: EngineInterface, call: Promise<T>, ms: number): Promise<T | typeof LATE> {
  return Promise.race([call, $.clock.sleep(ms).then((): typeof LATE => LATE)])
}

/** The log's file: under the Windows profile where there is one, else under HOME. */
async function logPath($: EngineInterface): Promise<string | undefined> {
  const profile = await $.env.get('USERPROFILE')
  if (profile !== undefined) return `${profile}\\.claude\\app-look-log.txt`
  const home = await $.env.get('HOME')

  return home === undefined ? undefined : `${home}/.claude/app-look-log.txt`
}

function logTop($: EngineInterface, line: string): void {
  top.writes = top.writes
    .then(async () => {
      // One line's write may take 2 s at most: a write that hangs no longer holds every later line back.
      const done = await within(
        $,
        (async () => {
          const path = await logPath($)
          if (path === undefined) return
          const had = await $.fs.read(path).catch(() => '')
          const now = await $.clock.now()
          const late = top.lateWrites > 0 ? ` (${top.lateWrites} earlier log lines took too long and were dropped)` : ''
          top.lateWrites = 0
          await $.fs.write(path, `${had.slice(-12_000)}${new Date(now).toISOString().slice(11, 23)} ${line.slice(0, 240)}${late}\n`)
        })(),
        2000,
      )
      if (done === LATE) top.lateWrites += 1
    })
    .catch(() => undefined)
}

async function bringToTop($: EngineInterface, id: string, from: string, waits: readonly number[]): Promise<boolean> {
  for (const wait of waits) {
    if (wait > 0) await $.clock.sleep(wait)
    const moved = await $.ui
      .scroll({ to: { requestId: id }, block: 'start' })
      .catch((err: unknown) => ({ deny: `threw ${String(err).slice(0, 120)}` }))
    logTop($, `${from} +${wait}ms ${id.slice(0, 8)}: ${moved.deny ?? 'moved'}`)
    if (moved.deny === undefined) return true
  }

  return false
}

// A picture pasted into the prompt shows small above it, until it is sent or
// taken out again: the draft is read every moment for "[Image #N]", and the
// newest one named there is drawn from cells (scripts/thumb.ps1 makes them, on
// macOS scripts/thumb.js).
const thumb = {
  // The image on show, by its number; 0 for none.
  number: 0,
  // The number being made into cells, so it is made once.
  making: 0,
  // On macOS: the number no picture was found for, and how many times.
  missing: 0,
  misses: 0,
  columns: 0,
  rows: 0,
  cells: '',
  // Shown, or folded to its one-line label: a click on the label toggles.
  isOpen: true,
  // The row the picture is drawn from, by the id it was placed under, and
  // a count that makes each placing a new row.
  row: '',
  placings: 0,
  isWatching: false,
}

/**
 * Gives the picture a new row at the end of the conversation as it stands
 * now. A placed row stays where it was placed, so the one from before is
 * left behind (and draws nothing) as the conversation grows past it: the
 * picture would be drawn up there, out of sight.
 */
async function placeThumb($: EngineInterface): Promise<void> {
  thumb.placings += 1
  const id = `pasted-${thumb.number}-${thumb.placings}`
  thumb.row = id
  await $.ui.place({ id }).catch(() => undefined)
  $.ui.invalidate('ui.render')
}

/** A number no picture is found for is tried this often on macOS, then left until the prompt names another. */
const MAX_MISSES = 3

/** What makes the picture's cells: PowerShell, or on macOS its own osascript. */
async function thumbCommand($: EngineInterface, number: number, isMac: boolean): Promise<string[]> {
  if (isMac) {
    // The session's id: its pictures are kept in a folder of that name.
    const session = await $.session.id().catch(() => '')

    return ['/usr/bin/osascript', '-l', 'JavaScript', `${$.plugin.root}/scripts/thumb.js`, String(number), session]
  }

  return [
    'powershell.exe',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    `${$.plugin.root}/scripts/thumb.ps1`,
    '-Number',
    String(number),
  ]
}

async function watchDraft($: EngineInterface): Promise<void> {
  const box = await $.prompt.read().catch(() => undefined)
  if (box === undefined) return
  const named = [...box.text.matchAll(/\[Image #(\d+)\]/g)]
  const last = named[named.length - 1]
  const number = last === undefined ? 0 : Number(last[1])
  if (number === 0) {
    thumb.missing = 0
    if (thumb.number !== 0 || thumb.making !== 0) {
      thumb.number = 0
      thumb.making = 0
      thumb.cells = ''
      $.ui.invalidate('ui.render')
    }

    return
  }
  if (number === thumb.number || number === thumb.making) return
  if (number === thumb.missing && thumb.misses >= MAX_MISSES) return
  thumb.making = number
  const isMac = await $.session.info().then(info => info.platform === 'macos', () => false)
  const ran = await $.process.run(await thumbCommand($, number, isMac), { timeoutMs: 20_000 }).catch(() => undefined)
  // Taken out of the prompt, or another pasted, while this one was made.
  if (thumb.making !== number) return
  thumb.making = 0
  const found = /^(\d+) (\d+) (\S+)\s*$/.exec(ran?.stdout.trim() ?? '')
  if (found === null) {
    if (isMac) {
      thumb.misses = thumb.missing === number ? thumb.misses + 1 : 1
      thumb.missing = number
    }

    return
  }
  thumb.number = number
  thumb.columns = Number(found[1])
  thumb.rows = Number(found[2])
  thumb.cells = found[3] ?? ''
  // A picture just pasted shows; the person folds it away with a click.
  thumb.isOpen = true
  await placeThumb($)
}

const TABLE_ROW = /^\s*\|.*\|\s*$/m

/** A text cut into its tables and what lies between them. */
function chunksOf(text: string): { text: string; isTable: boolean }[] {
  const chunks: { text: string; isTable: boolean }[] = []
  let isFenced = false
  for (const line of text.split(/\r?\n/)) {
    if (FENCE.test(line)) isFenced = !isFenced
    const isTable = !isFenced && /^\s*\|.*\|\s*$/.test(line)
    const last = chunks[chunks.length - 1]
    // A blank line belongs to whatever it follows.
    if (last !== undefined && (last.isTable === isTable || (line.trim() === '' && !last.isTable))) last.text += `\n${line}`
    else chunks.push({ text: line, isTable })
  }

  return chunks
    .map(one => ({ ...one, text: one.text.replace(/^\s*\n/, '').replace(/\s+$/, '') }))
    .filter(one => one.text !== '')
}

// ---- task edges (only where the dispatch mod gives task marks) --------------
//
// In a dispatch manager session, dispatch keeps how each task is marked: a
// fixed edge colour and a status light. A row that belongs to a task gets a
// coloured edge on its left, the light on the edge's first row:
//   - the parts of a reply that start with a tag line "── [<id>] ──" (a part
//     with no tag line takes the colour of the part above it in the same
//     reply; text before any tag line, none);
//   - what the person typed when it starts with "[<id>]";
//   - an executor's report (by its agent id), or a message an agent named
//     like a task sent.
// A tag line may carry the exchange's number, "── [<id>] #41 ──"; a reply
// part about no task, "── #41 ──". With marks, such a tag line is a plain
// button, drawn exactly as written (no URL, so nothing for a terminal without
// hyperlinks to spell out): a click puts "[<id>][41] " ("[41] " without a
// task) in front of the prompt.
// No marks (dispatch not installed, any other session): drawn as before.

const MARKS = { plugin: 'dispatch', key: 'marks' } as const
/** A tag line's colour: the theme's blue for things to act on (no theme key is named for links), so it follows the person's theme. */
const REF_COLOR = 'suggestion'
const TAG_LINE = /^\s*[─━]{2,}\s*\[([^\]\s]+)\]/
const TAG_NUMBER = /^\s*[─━]{2,}\s*\[[^\]\s]+\]\s*#(\d+)\b/
const NUMBER_LINE = /^\s*[─━]{2,}\s*#(\d+)\s*[─━]*\s*$/
const LEADING_TAG = /^\s*\[([^\]\s]+)\]/
/** A reference already in front of the draft: "[<id>]", "[<id>][41]" or "[41]". */
const LEADING_REF = /^\[[^\]\s]+\](?:\[\d+\])?\s*/
const EDGE_ROWS_MAX = 400

/** The marks dispatch keeps, if it does; reading them while drawing redraws the row when they change. */
async function marksOf($: EngineInterface): Promise<TaskMarks | undefined> {
  try {
    return (await $.state.get(MARKS)).value
  } catch {
    return undefined
  }
}

/** A tag line's reference: the task as written (undefined: no task) and the exchange's number. */
export type Ref = { id: string | undefined; number: string }

/**
 * A reply block cut at its tag lines: each part with its task's key in lower
 * case (undefined: no task), and the reference its tag line carries, if any.
 */
export function taskPartsOf(text: string, inherited: string | undefined): { key: string | undefined; isTagged: boolean; ref?: Ref; text: string }[] {
  const parts: { key: string | undefined; isTagged: boolean; ref?: Ref; lines: string[] }[] = [{ key: inherited, isTagged: false, lines: [] }]
  let isFenced = false
  for (const line of text.split(/\r?\n/)) {
    if (FENCE.test(line)) isFenced = !isFenced
    const tag = isFenced ? null : TAG_LINE.exec(line)
    const bare = isFenced || tag !== null ? null : NUMBER_LINE.exec(line)
    if (tag !== null) {
      const number = TAG_NUMBER.exec(line)?.[1]
      parts.push({ key: (tag[1] ?? '').toLowerCase(), isTagged: true, ...(number === undefined ? {} : { ref: { id: tag[1], number } }), lines: [line] })
    } else if (bare !== null) parts.push({ key: undefined, isTagged: true, ref: { id: undefined, number: bare[1] ?? '' }, lines: [line] })
    else parts[parts.length - 1]?.lines.push(line)
  }

  return parts
    .map(one => ({ key: one.key, isTagged: one.isTagged, ...(one.ref === undefined ? {} : { ref: one.ref }), text: one.lines.join('\n').replace(/^\s*\n/, '').replace(/\s+$/, '') }))
    .filter(one => one.text !== '')
}

/** What a click on a tag line puts in front of the prompt: "[<id>][41] ", or "[41] " for no task. */
export function refText(ref: Ref): string {
  return ref.id === undefined ? `[${ref.number}] ` : `[${ref.id}][${ref.number}] `
}

/** Puts the reference in front of the draft (in place of one already there), the rest kept. */
async function fillRef($: EngineInterface, ref: Ref): Promise<void> {
  const box = await $.prompt.read().catch(() => undefined)
  const rest = (box?.text ?? '').replace(LEADING_REF, '')
  await $.prompt.fill({ text: `${refText(ref)}${rest}` })
}

// Which reply block came before which, as they were first drawn, and the task
// each one ended on: so a part with no tag line carries on the task above it
// across a tool call. Known only for what was drawn while this copy was loaded.
const edges = {
  last: undefined as string | undefined,
  seen: new Set<string>(),
  previous: new Map<string, string>(),
  tail: new Map<string, string | undefined>(),
}

/**
 * The task a user-role row belongs to: what the person typed starting with
 * "[<id>]", an executor's report (by its agent id), or a message an agent
 * named like a task sent; none without marks.
 */
export function userMarkOf(
  marks: TaskMarks | undefined,
  props: { text: string; origin: { kind: string }; isExpanded: boolean; task?: { id?: string }; from?: { name: string } },
): TaskMark | undefined {
  if (marks === undefined) return undefined
  if (props.origin.kind === 'composer') {
    const tag = props.isExpanded ? null : LEADING_TAG.exec(props.text)

    return tag === null ? undefined : marks.tasks[(tag[1] ?? '').toLowerCase()]
  }
  const byAgent = props.task?.id === undefined ? undefined : marks.agents[props.task.id]
  const key = byAgent ?? props.from?.name.toLowerCase()

  return key === undefined ? undefined : marks.tasks[key]
}

/**
 * `node` with a coloured edge on its left, as tall as `node` (the edge is laid
 * over the left column and clipped there): the status light on its first row.
 */
function edged($: EngineInterface, e: ResolveInput<RenderComponent, 'terminal'>, node: RenderElement, mark: TaskMark, hasLight: boolean, rows: number): RenderElement {
  const { Box, Text } = $.ui.resolve(e)
  const count = Math.min(EDGE_ROWS_MAX, Math.max(1, rows))
  const rest = Array.from({ length: count }, () => '┃').join('\n')

  return (
    <Box position="relative" paddingLeft={2} flexDirection="column">
      <Box position="absolute" top={0} left={0} bottom={0} width={1} overflow="hidden" flexDirection="column">
        {hasLight ? <Text color={mark.light}>●</Text> : <Text color={mark.colour}>┃</Text>}
        <Text color={mark.colour}>{rest}</Text>
      </Box>
      {node}
    </Box>
  )
}

/** A reply's text and lists, laid out as entries: the body of a reply. */
function drawnAt(
  $: EngineInterface,
  e: ResolveInput<RenderComponent, 'terminal'>,
  parts: Part[],
  width: number | undefined,
  wide: number | undefined,
  outer: number | undefined,
  marginTop: number,
): RenderElement {
  const { Box, Markdown, Text } = $.ui.resolve(e)

  return (
    <Box marginTop={marginTop} paddingLeft={1} flexDirection="column" width={outer}>
      {parts.map((part, at) =>
        part.kind === 'text' ? (
          <Box marginTop={at > 0 ? 1 : 0} flexDirection="column">
            {chunksOf(part.text).map((chunk, nth) => (
              // A table is laid out for the whole width of the pane: held
              // to the reading width, its rows break in two.
              <Box marginTop={nth > 0 ? 1 : 0} flexDirection="column" width={chunk.isTable ? wide : width}>
                <Markdown text={chunk.text} />
              </Box>
            ))}
          </Box>
        ) : (
          <Box marginTop={at > 0 ? 1 : 0} flexDirection="column">
            {part.items.map((item, nth) => {
              const indent = item.level * MARK_COLUMNS
              const room = width === undefined ? undefined : Math.max(12, width - 1 - indent - MARK_COLUMNS)
              const mark = item.mark !== '' ? item.mark : item.level === 0 ? '•' : '◦'

              return (
                <Box marginTop={nth > 0 && part.isRoomy && item.level === 0 ? 1 : 0} paddingLeft={indent}>
                  <Box width={MARK_COLUMNS} flexShrink={0}>
                    <Text>{mark}</Text>
                  </Box>
                  <Box flexDirection="column" flexGrow={1} flexShrink={1} width={room}>
                    <Markdown text={item.text} />
                  </Box>
                </Box>
              )
            })}
          </Box>
        ),
      )}
    </Box>
  )
}

/**
 * The bubble's top and bottom rows, `width` cells each. Undefined in Apple
 * Terminal: its fonts lack the Symbols for Legacy Computing (a "?" box for
 * each), and a half block does not meet the ground of the row beside it there
 * (a dark line between them), so the bubble is closed with whole rows of its
 * own ground instead.
 */
export function bubbleStrips(width: number, isAppleTerminal: boolean): { above: string; below: string } | undefined {
  if (isAppleTerminal) return undefined

  return {
    above: `\u{1FB48}${'\u{1FB2D}'.repeat(width - 2)}\u{1FB3D}`,
    below: `\u{1FB63}${'\u{1FB02}'.repeat(width - 2)}\u{1FB58}`,
  }
}

export const register: Register = on => {

  // /app-look rich on|off: rich replies (hooks/rich.tsx) or app-look's plain drawing; kept in the store.
  // /app-look font [menlo|restore]: the font of this Apple Terminal window (hooks/font.tsx).
  on('command.run', { command: 'app-look' }, async ($, e) => {
    const font = /^font(?:\s+(menlo|restore))?$/i.exec(String(e.args ?? '').trim())
    if (font !== null) return { text: await fontCommand($, (font[1] ?? '').toLowerCase()) }
    const word = /^rich\s+(on|off)$/i.exec(String(e.args ?? '').trim())?.[1]?.toLowerCase()
    if (word === undefined) return { text: `app-look: rich replies are ${(await isRichOn($)) ? 'on' : 'off'}. /app-look rich off draws them plain; /app-look rich on draws them rich. /app-look font shows the font of this Apple Terminal window (font menlo, font restore).` }
    rich.isOn = word === 'on'
    rich.isRead = true
    await $.store.set(RICH_STORE, rich.isOn).catch(() => undefined)
    $.ui.invalidate('ui.render')

    return { text: `app-look: rich replies ${word}.` }
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'app-look', description: 'app-look: /app-look rich off draws replies plain (Markdown at the reading width); /app-look rich on draws them rich again; /app-look font shows this Apple Terminal window\'s font, font menlo sets it, font restore puts it back' }).catch(() => undefined)
    await isRichOn($)
    if (e.isInteractive && e.surface === 'terminal' && !thumb.isWatching) {
      try {
        thumb.isWatching = true
        $.clock.every(700, () => void watchDraft($).catch(() => undefined))
      } catch {
        // no clock: no picture above the prompt
      }
    }
    // Apple Terminal only: a font that lacks the glyphs drawn here is told, once (hooks/font.tsx).
    if (e.isInteractive && e.surface === 'terminal') checkFontSoon($, line => logTop($, line))

    return next(e)
  })

  // The pasted picture, small: drawn from a row of its own at the end of the
  // conversation, over the rows above that row (covering what is there,
  // moving nothing). The band above the prompt clips what is drawn outside
  // it, so the picture cannot hang from the label there.
  on('ui.render', { component: 'Placed' }, ($, e, next) => {
    const isMine = e.props.plugin === 'app-look' && e.props.id === thumb.row
    if (e.surface !== 'terminal' || !isMine || !thumb.isOpen || thumb.cells === '') return next(e)
    const { Box, Raster } = $.ui.resolve(e)

    return (
      <Box height={1}>
        <Box position="absolute" top={1 - thumb.rows} left={1}>
          <Raster key="pasted" columns={thumb.columns} rows={thumb.rows} cells={thumb.cells} />
        </Box>
      </Box>
    )
  })

  // Its one-line label, in the band above the prompt: a click on it folds
  // the picture away or brings it back.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // What else draws in the band (another mod's rows) stays, under the label.
    const rest = await next(e)
    if (e.surface !== 'terminal' || e.props.hasSurvey || thumb.number === 0 || thumb.cells === '') return rest
    const { Box, Button, Text } = $.ui.resolve(e)
    const toggle = (): void => {
      thumb.isOpen = !thumb.isOpen
      // Shown again, it comes up at the end of the conversation as it is now.
      if (thumb.isOpen) void placeThumb($)
      else $.ui.invalidate('ui.render')
    }

    return (
      <Box flexDirection="column">
        <Button key="pasted-toggle" plain onPress={toggle}>
          {`[Image #${thumb.number}]`} <Text dimColor>{thumb.isOpen ? 'click to hide' : 'click to show'}</Text>
        </Button>
        {rest}
      </Box>
    )
  })

  on('prompt.submit', async ($, e, next) => {
    const isTyped = e.origin.kind === 'composer' && e.isMeta !== true && e.command === undefined
    if (!isTyped) return next(e)
    // The row is drawn after the prompt is taken; its drawing names it. The
    // move is asked for from inside this hook: it answers the person's input.
    const drawn = new Promise<string | undefined>(resolve => {
      top.waiter = resolve
    })
    const taken = await next(e)
    try {
      const id = await Promise.race([drawn, $.clock.sleep(1500).then(() => undefined)])
      top.waiter = undefined
      if (id === undefined) logTop($, 'submit: the new row was not drawn in 1.5 s')
      // In one move. A stop half-way up first (block 'center', then 'start')
      // was tried for a gentler motion: the second move was answered as made
      // and the row stayed in the middle.
      else {
        await bringToTop($, id, 'submit', [0, 120, 400])
        // Again once the blank rows under it are laid out: only then is
        // there room for it to reach the top.
        await $.clock.sleep(140)
        await bringToTop($, id, 'submit-again', [0])
      }
    } catch {
      // the prompt goes on whatever becomes of the view
    }

    return taken
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      run.isTurnRunning = true
      run.latest = undefined
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      run.isTurnRunning = false
      run.latest = undefined
      space.endedAt = Date.now()
      // The reply pushed the pasted picture's row up: it gets a new one.
      if (thumb.number !== 0 && thumb.isOpen && thumb.cells !== '') void placeThumb($)
    }

    return done
  })

  // A call after a text makes that text a working note: it is drawn again, dim.
  on('tool.call', ($, e, next) => {
    try {
      if (e.agentId === undefined && run.latest !== undefined && !run.notes.has(run.latest)) {
        run.notes.add(run.latest)
        run.latest = undefined
        $.ui.invalidate('ui.render')
      }
    } catch {
      // the call goes on whatever becomes of the drawing
    }

    return next(e)
  })

  // What the person typed: a bubble on the right.
  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    // The rows the bubble takes, once it is laid out below; else an estimate.
    let tall = 4 + rowsOf(e.props.text, (e.viewport?.columns ?? 80) * BUBBLE_SHARE)
    const node = await (async () => {
      if (e.surface !== 'terminal' || e.props.isExpanded || e.props.origin.kind !== 'composer') return next(e)
      const text = e.props.text.replace(/\s+$/, '')
      if (e.requestId !== undefined && !top.logged.has(e.requestId)) {
        top.logged.add(e.requestId)
        // A row just typed is drawn under a placeholder first, which nothing
        // can be scrolled to: the id it is drawn under next is the one.
        if (!e.requestId.startsWith('placeholder') && top.waiter !== undefined) {
          anchorAt(`${e.component}:${e.requestId}`)
          top.waiter(e.requestId)
        }
        logTop($, `drawn ${e.requestId.slice(0, 8)} fullscreen=${String(e.viewport?.isFullscreen)} rows=${String(e.viewport?.rows)}`)
      }
      if (text === '') return next(e)
      const { Box, Text } = $.ui.resolve(e)
      const all = text.split(/\r?\n/)
      const shown = all.slice(0, BUBBLE_MAX_LINES)
      const hidden = all.length - shown.length
      // The Markdown in it drawn as a reply's is, line by line (hooks/rich.tsx); /app-look rich off: as typed.
      const typed = (await isRichOn($)) ? typedRowsOf(all).slice(0, BUBBLE_MAX_LINES) : undefined
      const body = (width: number | undefined): RenderElement => (typed === undefined ? <Text color={RICH.INK}>{shown.join('\n')}</Text> : drawTyped($, e, typed, width))
      const columns = e.viewport?.columns
      if (columns === undefined) {
        return (
          <Box marginTop={1}>
            <Box backgroundColor={BUBBLE} paddingX={2} flexDirection="column">
              {body(undefined)}
              {hidden > 0 && <Text dimColor>{`... ${hidden} more lines (ctrl+o)`}</Text>}
            </Box>
          </Box>
        )
      }
      const room = Math.max(20, Math.floor((columns - 6) * BUBBLE_SHARE))
      const longest = Math.max(...(typed?.map(typedTextOf) ?? shown).map(widthOf), hidden > 0 ? 28 : 0)
      const rule = <Text dimColor>{'─'.repeat(Math.max(1, columns - 2))}</Text>

      // A filled, rounded rectangle with no outline, the text padded inside it.
      // A terminal fills whole cells, so the shape is drawn with part-filled
      // glyphs in the bubble's color: a half-height strip above and below the
      // text, a third of a row high (Symbols for Legacy Computing, which
      // Windows Terminal draws itself), ending at each corner in a wedge that
      // slopes from nothing to the strip's height over one cell: about 45
      // degrees. Quarter blocks at the corners, tried first, read as notches.
      // Apple Terminal cannot draw these glyphs: whole rows of the ground there.
      const inner = Math.min(longest, room)
      const width = inner + 6
      const terminal = await $.env.get('TERM_PROGRAM').catch(() => undefined)
      const strips = bubbleStrips(width, terminal === 'Apple_Terminal')
      // The blank row above, the rule, the rows that close the bubble, and its lines as they wrap.
      tall = 4 + (hidden > 0 ? 1 : 0)
      for (const row of typed ?? []) tall += typedHeightOf(row, inner)
      if (typed === undefined) for (const line of shown) tall += wrappedRows(line, inner)

      return (
        <Box marginTop={1} width={columns - 1} flexDirection="column">
          {rule}
          <Box justifyContent="flex-end">
            <Box flexDirection="column" width={width}>
              {strips !== undefined && <Text color={BUBBLE}>{strips.above}</Text>}
              <Box backgroundColor={BUBBLE} paddingX={3} paddingY={strips === undefined ? 1 : 0} flexDirection="column" width={width}>
                {body(inner)}
                {hidden > 0 && <Text dimColor>{`... ${hidden} more lines (ctrl+o)`}</Text>}
              </Box>
              {strips !== undefined && <Text color={BUBBLE}>{strips.below}</Text>}
            </Box>
          </Box>
        </Box>
      )
    })()
    const rows = e.surface === 'terminal' ? spaceUnder($, e, tall) : 0
    // A row that belongs to a task (dispatch's marks): its edge.
    const mark = e.surface === 'terminal' ? userMarkOf(await marksOf($), e.props) : undefined
    const shown = mark === undefined || e.surface !== 'terminal' ? node : edged($, e, node, mark, true, 6 + rowsOf(e.props.text, e.viewport?.columns ?? 80))
    if (rows === 0) return shown
    const { Box } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {shown}
        <Box height={rows} />
      </Box>
    )
  })

  // A reply: clean text at a reading width, no bullet.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    // The width the reply's rows are estimated at, and the rows its wrapped code and headers take beyond that.
    const counted = Math.min((e.viewport?.columns ?? 80) - 2, READING_COLUMNS)
    let extra = 0
    const node = await (async () => {
      if (e.surface !== 'terminal' || e.props.isSummary === true || e.props.text.trim() === '') return next(e)
      const { Box, Button, Markdown, Text } = $.ui.resolve(e)
      const id = e.requestId
      // Each reply told once in the log: drawn by this mod, so a missing look can be told from a mod that is not drawing.
      if (id !== undefined && !run.logged.has(id)) {
        run.logged.add(id)
        logTop($, `reply ${id.slice(0, 8)} drawn: turn ${run.isTurnRunning ? 'running' : 'idle'}, note ${run.notes.has(id) ? 'yes' : 'no'}, columns ${String(e.viewport?.columns)}`)
      }
      if (id !== undefined && !run.seen.has(id)) {
        run.seen.add(id)
        if (run.isTurnRunning) run.latest = id
      }
      // Rich replies (/app-look rich on|off): each part's text drawn block by block (hooks/rich.tsx); the marks read below.
      const isRich = await isRichOn($)
      let marksNow: TaskMarks | undefined
      // The reply's text drawn at the reading width, `less` columns narrower (an edge takes two).
      const body = (text: string, less: number, marginTop: number, press?: { key: string; label: string; onPress: () => void }): RenderElement => {
        const columns = e.viewport?.columns === undefined ? undefined : e.viewport.columns - less
        const width = columns === undefined ? undefined : Math.min(columns - 1, READING_COLUMNS)
        const parts = partsOf(text)
        // The room a table gets, and with one in it the whole reply's box.
        const wide = columns === undefined ? undefined : columns - 2
        const outer = TABLE_ROW.test(text) ? wide : width
        if (id !== undefined && run.notes.has(id)) {
          return (
            <Box marginTop={marginTop} paddingLeft={1} flexDirection="column" width={outer}>
              <Markdown text={text} dimColor />
            </Box>
          )
        }
        if (isRich) {
          const room = (e.viewport?.columns ?? 100) - less
          extra += extraRowsOf(text, room, counted)

          return drawRich($, e, text, marksNow, room, marginTop > 0 && e.props.isFirstOfReply, press)
        }

        return drawnAt($, e, parts, width, wide, outer, marginTop)
      }
      // A block that belongs to tasks (dispatch's marks): each part with its task's edge.
      const marks = await marksOf($)
      marksNow = marks
      if (marks === undefined) return body(e.props.text, 0, 1)
      if (id !== undefined && !edges.seen.has(id)) {
        edges.seen.add(id)
        if (!e.props.isFirstOfReply && edges.last !== undefined) edges.previous.set(id, edges.last)
        edges.last = id
      }
      const above = e.props.isFirstOfReply || id === undefined ? undefined : edges.tail.get(edges.previous.get(id) ?? '')
      const parts = taskPartsOf(e.props.text, above)
      if (id !== undefined) edges.tail.set(id, parts[parts.length - 1]?.key ?? above)
      if (parts.every(part => part.ref === undefined && (part.key === undefined || marks.tasks[part.key] === undefined))) return body(e.props.text, 0, 1)
      const columns = e.viewport?.columns ?? 80
      // A part whose tag line carries a number: that line a link (a click fills the prompt), the rest as before.
      const partBody = (part: (typeof parts)[number], at: number, less: number, marginTop: number): RenderElement => {
        if (part.ref === undefined) return body(part.text, less, marginTop)
        const ref = part.ref
        // Rich: the tag line is the chip, and the chip is the button.
        if (isRich && !(e.requestId !== undefined && run.notes.has(e.requestId))) {
          const tagLine = (part.text.split('\n')[0] ?? '').trim()

          return body(part.text, less, marginTop, { key: `ref-${at}-${ref.number}`, label: tagLine, onPress: () => void fillRef($, ref).catch(() => undefined) })
        }
        const [first = '', ...others] = part.text.split('\n')
        const rest = others.join('\n').replace(/^\s*\n/, '')

        return (
          <Box marginTop={marginTop} flexDirection="column">
            <Box paddingLeft={1}>
              <Button key={`ref-${at}-${ref.number}`} plain label={first.trim()} onPress={() => void fillRef($, ref).catch(() => undefined)}>
                <Text color={REF_COLOR}>{first.trim()}</Text>
              </Button>
            </Box>
            {rest.trim() === '' ? null : body(rest, less, 0)}
          </Box>
        )
      }

      return (
        <Box flexDirection="column">
          {parts.map((part, at) => {
            const mark = part.key === undefined ? undefined : marks.tasks[part.key]
            if (mark === undefined) return partBody(part, at, 0, 1)
            const inner = partBody(part, at, 2, 0)

            return (
              <Box marginTop={1} flexDirection="column">
                {edged($, e, inner, mark, part.isTagged, rowsOf(part.text, Math.min(columns - 4, READING_COLUMNS)) + 2)}
              </Box>
            )
          })}
        </Box>
      )
    })().catch(async (error: unknown) => {
      // A fault in the drawing: the engine's own row, and the fault in the log.
      logTop($, `reply ${(e.requestId ?? '').slice(0, 8)} failed: ${String(error)}`)

      return next(e)
    })
    const rows = e.surface === 'terminal' ? spaceUnder($, e, 1 + rowsOf(e.props.text, counted) + extra) : 0
    if (rows === 0) return node
    const { Box } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {node}
        <Box height={rows} />
      </Box>
    )
  })

  // A tool call: a mark, a verb, what it worked on.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const node = await (async () => {
      if (e.surface !== 'terminal' || e.props.isExpanded === true || !isQuiet(e.props.tool)) return next(e)
      const { Box, Text } = $.ui.resolve(e)
      const row = rowOf(e.props.tool, e.props.input)
      const isBad = e.props.isErrored || e.props.isInterrupted
      let mark = '✓'
      let color = 'success'
      if (e.props.isRunning) {
        mark = '●'
        color = 'warning'
      } else if (isBad) {
        mark = '✗'
        color = 'error'
      }
      const verb = e.props.isRunning ? row.doing : row.done
      const end = e.props.isInterrupted ? ' (stopped)' : e.props.isErrored ? ' (failed)' : ''

      return (
        <Box paddingLeft={1}>
          <Text wrap="truncate-end">
            <Text color={color}>{mark}</Text>
            <Text dimColor={!e.props.isRunning}>{` ${verb} `}</Text>
            <Text bold={e.props.isRunning}>{row.what}</Text>
            <Text color="error">{end}</Text>
          </Text>
        </Box>
      )
    })()
    const rows = e.surface === 'terminal' ? spaceUnder($, e, 1) : 0
    if (rows === 0) return node
    const { Box } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {node}
        <Box height={rows} />
      </Box>
    )
  })

  // Its result: folded away for a call that only looked something up, the
  // last lines for a shell command, the engine's own (a diff, an error) otherwise.
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const node = await (async () => {
      if (e.surface !== 'terminal' || e.props.isExpanded === true || e.props.isErrored) return next(e)
      const { Box, Text } = $.ui.resolve(e)
      if (FOLDED.has(e.props.tool) || e.props.tool.startsWith('mcp__')) return <Box display="none" />
      if (!SHELLS.has(e.props.tool)) return next(e)
      const { lines, hidden } = tailOf(e.props.output)
      if (lines.length === 0) return <Box display="none" />

      return (
        <Box paddingLeft={3} flexDirection="column">
          {hidden > 0 && <Text dimColor>{`... ${hidden} lines above (ctrl+o)`}</Text>}
          {lines.map(line => (
            <Text dimColor wrap="truncate-end">
              {line}
            </Text>
          ))}
        </Box>
      )
    })()
    const rows = e.surface === 'terminal' ? spaceUnder($, e, e.props.isErrored ? 3 : FOLDED.has(e.props.tool) || e.props.tool.startsWith('mcp__') ? 0 : SHELLS.has(e.props.tool) ? Math.min(OUTPUT_LINES + 1, tailOf(e.props.output).lines.length + 1) : 4) : 0
    if (rows === 0) return node
    const { Box } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {node}
        <Box height={rows} />
      </Box>
    )
  })

  // A run of calls folded into one count line: the engine's own drawing.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const node = await next(e)
    const rows = e.surface === 'terminal' ? spaceUnder($, e, 2) : 0
    if (rows === 0) return node
    const { Box } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {node}
        <Box height={rows} />
      </Box>
    )
  })

  // The line that closes a turn: "Worked for 3s".
  on('ui.render', { component: 'TurnDuration' }, async ($, e, next) => {
    const node = await (async () => {
      if (e.surface !== 'terminal') return next(e)

      return next({ ...e, props: { ...e.props, word: 'Worked' } })
    })()
    const rows = e.surface === 'terminal' ? spaceUnder($, e, 2) : 0
    if (rows === 0) return node
    const { Box } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {node}
        <Box height={rows} />
      </Box>
    )
  })
}
