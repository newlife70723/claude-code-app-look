// Rich replies: a reply's Markdown drawn again block by block, as the look-probe drew it: the tag
// line as a chip in the task's colour, headings with a colour bar, tables framed with a header ground,
// warning quotes, lists with an amber mark, code between two lines. Colours, widths and the parser
// are the probe's; app-look draws the rest around it (task edge, reading width, blank rows).
// /app-look rich off gives app-look's plain drawing back; /app-look rich on again.

import type { EngineInterface, RenderComponent, RenderElement, ResolveInput } from 'claude-code'
import type { TaskMarks } from '../types'

// The palette (raw colours, so it does not depend on the theme), as in the probe.
export const RICH = {
  INK: '#E6E1D6',
  MUTED: '#8C8778',
  LINE: '#4A4840',
  HEAD_GROUND: '#2A2924',
  ACCENT: '#E0A458',
  GOOD: '#8FBF7F',
  WARN: '#E5534B',
  CODE: '#7FB7D9',
  CHIP_INK: '#1B1A17',
} as const

/** Where the switch is kept (app-look's store), and whether rich replies are drawn: on until switched off. */
export const RICH_STORE = 'rich-on'
export const rich = { isOn: true, isRead: false }

export type Block =
  | { kind: 'tag'; task: string; ref: string }
  | { kind: 'heading'; text: string; rest: string; level: number }
  | { kind: 'para'; text: string }
  | { kind: 'quote'; text: string; isWarning: boolean }
  | { kind: 'item'; text: string; mark: string; depth: number }
  | { kind: 'code'; lines: string[]; lang: string }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'rule' }

/** Cells a text takes in a terminal: wide characters (CJK, full-width, most emoji) take two. */
function cells(text: string): number {
  let n = 0
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    if (c === 0x200d || (c >= 0xfe00 && c <= 0xfe0f)) continue
    const isWide =
      (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) ||
      (c >= 0x20000 && c <= 0x3fffd)
    n += isWide ? 2 : 1
  }

  return n
}

/** A text without its Markdown marks, for measuring. */
const plain = (text: string): string => text.replace(/\*\*/g, '').replace(/`/g, '')

/** The cells a reply's blocks may take, `columns` being what the reply has (a window narrower than 20 is taken as 20). */
const roomOf = (columns: number): number => Math.min(Math.max(20, columns) - 4, 120)

/** The fewest cells the lines above and below a code block take. */
const CODE_RULE_MIN = 12

/**
 * How many rows a line takes when the terminal wraps it at `width` cells: at
 * spaces, every space kept, a word longer than a row broken inside.
 */
export function wrappedRows(line: string, width: number): number {
  let rows = 1
  let used = 0
  for (const piece of line.match(/\s|\S+/g) ?? []) {
    const size = cells(piece)
    if (used + size <= width) {
      used += size
      continue
    }
    if (size <= width) {
      rows += 1
      used = size
      continue
    }
    for (const ch of piece) {
      const one = cells(ch)
      if (used + one > width) {
        rows += 1
        used = 0
      }
      used += one
    }
  }

  return rows
}

/**
 * The rows a rich reply takes beyond an estimate that counts each source line
 * wrapped at `counted` cells: a code line or a table's header may be wrapped
 * in less room than that.
 */
export function extraRowsOf(text: string, columns: number, counted: number): number {
  const room = roomOf(columns)
  const known = (line: string): number => Math.max(1, Math.ceil(cells(line) / Math.max(10, counted)))
  let extra = 0
  for (const block of parseBlocks(text)) {
    if (block.kind === 'code') {
      for (const line of block.lines) extra += Math.max(0, wrappedRows(line, room) - known(line))
    } else if (block.kind === 'table' && block.head.length > 0) {
      const widths = widthsOf(block.head, block.rows, room)
      const tall = Math.max(...widths.map((width, c) => wrappedRows(plain(block.head[c] ?? ''), width + 1)))
      extra += Math.max(0, tall - known(block.head.join(' | ')))
    }
  }

  return extra
}

const rowOf = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())

const isSeparator = (line: string): boolean => /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line.trim())

/** The Markdown the manager writes, as blocks. Tolerant of a reply still streaming: a half table or an open code fence is drawn as far as it goes. */
export function parseBlocks(source: string): Block[] {
  const blocks: Block[] = []
  const lines = source.replace(/\r/g, '').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ''
    const line = raw.trim()
    if (line === '') continue
    const fence = /^```\s*(\S*)/.exec(line)
    if (fence !== null) {
      const code: string[] = []
      i++
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) code.push(lines[i++] ?? '')
      blocks.push({ kind: 'code', lines: code, lang: fence[1] ?? '' })
      continue
    }
    const tag = /^──\s*(?:\[([^\]]+)\])?\s*(#\d+)?\s*──+$/.exec(line)
    if (tag !== null) {
      blocks.push({ kind: 'tag', task: tag[1] ?? '', ref: tag[2] ?? '' })
      continue
    }
    if (line.startsWith('|')) {
      const table: string[] = []
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('|')) table.push((lines[i++] ?? '').trim())
      i--
      const hasHead = table.length > 1 && isSeparator(table[1] ?? '')
      const rows = table.filter(one => !isSeparator(one)).map(rowOf)
      blocks.push(hasHead ? { kind: 'table', head: rows[0] ?? [], rows: rows.slice(1) } : { kind: 'table', head: [], rows })
      continue
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      blocks.push({ kind: 'rule' })
      continue
    }
    if (line.startsWith('>') || /^WARNING:/.test(line)) {
      const text = line.replace(/^>\s?/, '')
      blocks.push({ kind: 'quote', text, isWarning: /^(\*\*)?(WARNING|警告|注意)/i.test(text) })
      continue
    }
    const atx = /^(#{1,4})\s+(.*)$/.exec(line)
    if (atx !== null) {
      blocks.push({ kind: 'heading', text: atx[2] ?? '', rest: '', level: (atx[1] ?? '#').length })
      continue
    }
    const item = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/.exec(raw)
    if (item !== null) {
      blocks.push({ kind: 'item', text: item[3] ?? '', mark: /\d/.test(item[2] ?? '') ? (item[2] ?? '') : '•', depth: Math.floor((item[1] ?? '').length / 2) })
      continue
    }
    const bold = /^\*\*([^*]+)\*\*(.*)$/.exec(line)
    if (bold !== null && cells(plain(line)) <= 40) {
      blocks.push({ kind: 'heading', text: bold[1] ?? '', rest: bold[2] ?? '', level: 3 })
      continue
    }
    blocks.push({ kind: 'para', text: line })
  }

  return blocks
}

/** Column widths: each as wide as its widest cell (wide characters two cells), the widest shrunk until the table fits. */
export function widthsOf(head: string[], rows: string[][], room: number): number[] {
  const count = Math.max(head.length, ...rows.map(row => row.length))
  const widths = Array.from({ length: count }, (_, c) => Math.max(3, cells(plain(head[c] ?? '')), ...rows.map(row => cells(plain(row[c] ?? '')))))
  const frame = count * 3 + 1
  while (widths.reduce((a, b) => a + b, 0) + frame > room) {
    const widest = widths.indexOf(Math.max(...widths))
    const now = widths[widest] ?? 0
    if (now <= 6) break
    widths[widest] = now - 1
  }

  return widths
}

type Resolved = ReturnType<EngineInterface['ui']['resolve']>

/** One line's text with **bold** and `code` drawn. */
function inline(Text: Resolved['Text'], text: string, color: string, key: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).filter(part => part !== '')

  return parts.map((part, at) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <Text key={`${key}-${at}`} weight="bold" color={RICH.INK}>
          {part.slice(2, -2).replace(/`/g, '')}
        </Text>
      )
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      // Code: blue on a dark ground, exactly its own text (no padding, so it is measured as drawn and never wraps alone); an empty one is not drawn.
      const code = part.slice(1, -1)
      if (code.trim() === '') return null

      return (
        <Text key={`${key}-${at}`} color={RICH.CODE} backgroundColor={RICH.HEAD_GROUND}>
          {code}
        </Text>
      )
    }

    return (
      <Text key={`${key}-${at}`} color={color}>
        {part}
      </Text>
    )
  })
}

// ---- what the person typed ---------------------------------------------------
//
// The bubble draws the Markdown in it as a reply's, but line by line: one typed line is one row
// (or more, wrapped), in its order, empty lines and spaces kept. Only what is surely Markdown is
// drawn as such; all else (a path, a glob, a lone * or #, a tag, an unclosed fence) is as typed.

export type TypedRow =
  | { kind: 'text'; text: string }
  | { kind: 'item'; mark: string; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'fence'; lang: string }

const TYPED_FENCE = /^\s*```\s*([^\s`]*)\s*$/
const TYPED_ITEM = /^(\s*)([-*]|\d{1,3}[.)])(\s+)(\S.*)$/

/** The typed lines as rows, one each. A fence is one only where it is closed; a list, from two entries on. */
export function typedRowsOf(lines: readonly string[]): TypedRow[] {
  const rows: TypedRow[] = []
  // The entry nearest to line `at` in a direction, over empty and indented lines: whether there is one of the same sort.
  const hasNext = (at: number, step: 1 | -1, isNumber: boolean): boolean => {
    for (let one = at + step; one >= 0 && one < lines.length; one += step) {
      const line = lines[one] ?? ''
      const item = TYPED_ITEM.exec(line)
      if (item !== null && /\d/.test(item[2] ?? '') === isNumber) return true
      if (line.trim() !== '' && !/^\s{2,}/.test(line)) return false
    }

    return false
  }
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? ''
    const fence = TYPED_FENCE.exec(line)
    const end = fence === null ? -1 : lines.findIndex((one, n) => n > at && /^\s*```\s*$/.test(one))
    if (fence !== null && end > at) {
      rows.push({ kind: 'fence', lang: fence[1] ?? '' })
      for (const one of lines.slice(at + 1, end)) rows.push({ kind: 'code', text: one })
      rows.push({ kind: 'fence', lang: '' })
      at = end
      continue
    }
    const item = TYPED_ITEM.exec(line)
    const isNumber = /\d/.test(item?.[2] ?? '')
    if (item !== null && (hasNext(at, 1, isNumber) || hasNext(at, -1, isNumber))) {
      rows.push({ kind: 'item', mark: `${item[1] ?? ''}${isNumber ? (item[2] ?? '') : '•'}${item[3] ?? ''}`, text: item[4] ?? '' })
      continue
    }
    rows.push({ kind: 'text', text: line })
  }

  return rows
}

export type TypedPart = { text: string; style?: 'bold' | 'code' }

// `code`, or **bold** that stands as a word of its own: no space or slash at its inner ends, no letter, digit, slash or
// star against its outer ones (2**3**4, src/**/lib/** and the like stay as typed).
const TYPED_INLINE = /(?<!`)`(?![\s`])([^`]*[^\s`])`(?!`)|(?<![*\w/\\])\*\*(?![\s/*])([^*]*[^\s/*])\*\*(?![*\w/\\])/g

/** A typed line cut into plain, bold and code parts. */
export function typedPartsOf(line: string): TypedPart[] {
  const parts: TypedPart[] = []
  let from = 0
  for (const found of line.matchAll(TYPED_INLINE)) {
    if (found.index > from) parts.push({ text: line.slice(from, found.index) })
    parts.push(found[1] !== undefined ? { text: found[1], style: 'code' } : { text: found[2] ?? '', style: 'bold' })
    from = found.index + found[0].length
  }
  if (from < line.length) parts.push({ text: line.slice(from) })

  return parts
}

/** A row's text as it is drawn, for measuring. */
export function typedTextOf(row: TypedRow): string {
  if (row.kind === 'fence') return '─'.repeat(Math.max(CODE_RULE_MIN, cells(row.lang) + 6))
  if (row.kind === 'code') return row.text
  const text = typedPartsOf(row.text).map(part => part.text).join('')

  return row.kind === 'item' ? `${row.mark}${text}` : text
}

/** The rows a typed row takes at `width` cells (an entry's text is wrapped beside its mark). */
export function typedHeightOf(row: TypedRow, width: number): number {
  if (row.kind === 'fence') return 1
  if (row.kind !== 'item') return wrappedRows(typedTextOf(row), width)

  return wrappedRows(typedPartsOf(row.text).map(part => part.text).join(''), Math.max(1, width - cells(row.mark)))
}

/** A tag the message starts with ("[<id>]"), and a picture's label in it. */
const TYPED_TAG = /^\[([^\]\s]+)\]/
const TYPED_IMAGE = /(\[Image #\d+\])/

/**
 * The typed rows drawn, in a bubble with `width` cells for them (undefined: as wide as they are). `colours.link`: a
 * picture's label. `colours.tag`: the task's colour, where the message starts with the task's tag: a chip in the tag's own
 * cells, its brackets the chip's sides (no-break spaces, so it is never cut), as a reply's tag line is.
 */
export function drawTyped($: EngineInterface, e: ResolveInput<RenderComponent, 'terminal'>, rows: readonly TypedRow[], width: number | undefined, colours: { link?: string; tag?: string } = {}): RenderElement {
  const { Box, Text } = $.ui.resolve(e)
  const inlineOf = (text: string, key: string): RenderElement[] => {
    const tag = key === 't0' && colours.tag !== undefined ? TYPED_TAG.exec(text) : null
    if (tag !== null) {
      return [
        <Text key={`${key}-tag`} backgroundColor={colours.tag} color={RICH.CHIP_INK} weight="bold">
          {`\u00a0${tag[1] ?? ''}\u00a0`}
        </Text>,
        ...plainOf(text.slice(tag[0].length), key),
      ]
    }

    return plainOf(text, key)
  }
  const plainOf = (text: string, key: string): RenderElement[] =>
    typedPartsOf(text).flatMap((part): { text: string; style?: TypedPart['style']; isLink?: boolean }[] => (part.style !== undefined || colours.link === undefined ? [part] : part.text.split(TYPED_IMAGE).filter(one => one !== '').map(one => ({ text: one, isLink: TYPED_IMAGE.test(one) })))).map((part, at) =>
      part.style === 'code' ? (
        <Text key={`${key}-${at}`} color={RICH.CODE}>
          {part.text}
        </Text>
      ) : part.style === 'bold' ? (
        <Text key={`${key}-${at}`} color={RICH.INK} weight="bold">
          {part.text}
        </Text>
      ) : (
        <Text key={`${key}-${at}`} color={part.isLink === true ? colours.link : RICH.INK}>
          {part.text}
        </Text>
      ),
    )

  return (
    <Box flexDirection="column">
      {rows.map((row, at) => {
        const key = `t${at}`
        if (row.kind === 'fence') {
          const wide = width ?? CODE_RULE_MIN
          const rule = row.lang === '' ? '─'.repeat(wide) : `── ${row.lang} ${'─'.repeat(Math.max(2, wide - cells(row.lang) - 4))}`

          return (
            <Text key={key} color={RICH.MUTED} wrap="truncate-end">
              {rule}
            </Text>
          )
        }
        // An empty Text takes no row: an empty line is a Box one row high.
        if (row.text.trim() === '') return <Box key={key} height={1} />
        if (row.kind === 'code') {
          return (
            <Text key={key} color={RICH.CODE} wrap="wrap">
              {row.text}
            </Text>
          )
        }
        if (row.kind === 'item') {
          return (
            <Box key={key} flexDirection="row">
              <Box flexShrink={0}>
                <Text color={RICH.ACCENT}>{row.mark}</Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Text wrap="wrap">{inlineOf(row.text, key)}</Text>
              </Box>
            </Box>
          )
        }

        return (
          <Text key={key} wrap="wrap">
            {inlineOf(row.text, key)}
          </Text>
        )
      })}
    </Box>
  )
}

/** A task's colour in dispatch's marks, by its key or its id (any case). */
export function markColourOf(marks: TaskMarks | undefined, task: string): string | undefined {
  const tasks = marks?.tasks ?? {}

  return tasks[task.toLowerCase()]?.colour ?? Object.values(tasks).find(one => one.id.toLowerCase() === task.toLowerCase())?.colour
}

/**
 * A reply's text drawn as rich blocks, `columns` wide. `press`: what a click on
 * the tag chip does (app-look's tag-line reference), if anything.
 * `hasSpaceAbove`: an empty row above it (not for a part whose edge has one).
 */
export function drawRich(
  $: EngineInterface,
  e: ResolveInput<RenderComponent, 'terminal'>,
  text: string,
  marks: TaskMarks | undefined,
  columns: number,
  hasSpaceAbove: boolean,
  press?: { key: string; label: string; onPress: () => void },
): RenderElement {
  const { Box, Button, Text } = $.ui.resolve(e)
  const room = roomOf(columns)
  let task = ''

  const body = parseBlocks(text).map((block, at) => {
    const key = `b${at}`
    // The row above the first block is the whole text's own (below), whatever the block: never two.
    const above = at === 0 ? 0 : 1
    if (block.kind === 'tag') {
      task = block.task
      const color = markColourOf(marks, block.task) ?? (block.task === '' ? RICH.MUTED : RICH.ACCENT)
      const label = block.task === '' ? 'manager' : block.task
      const used = cells(label) + cells(block.ref) + 5
      const chip = (
        <Box key={key} flexDirection="row" marginTop={above}>
          <Text backgroundColor={color} color={RICH.CHIP_INK} weight="bold">{` ${label} `}</Text>
          <Text color={RICH.MUTED}>{block.ref === '' ? ' ' : ` ${block.ref} `}</Text>
          <Text color={RICH.LINE}>{'─'.repeat(Math.max(2, room - used))}</Text>
        </Box>
      )

      // A tag line that carries a number stays a plain button: a click fills the prompt (app-look's reference).
      return press === undefined || block.ref === '' ? (
        chip
      ) : (
        <Button key={press.key} plain label={press.label} onPress={press.onPress}>
          {chip}
        </Button>
      )
    }
    if (block.kind === 'heading') {
      const isAction = /你要做的|你要決定|要你|Do:|NEXT/.test(block.text)
      const bar = isAction ? RICH.ACCENT : (markColourOf(marks, task) ?? RICH.ACCENT)

      return (
        <Box key={key} flexDirection="row" marginTop={above}>
          <Text color={bar}>{block.level <= 2 ? '█ ' : '▍ '}</Text>
          <Text weight="bold" color={isAction ? RICH.ACCENT : RICH.INK}>
            {plain(block.text)}
          </Text>
          <Text color={RICH.MUTED}>{plain(block.rest)}</Text>
        </Box>
      )
    }
    if (block.kind === 'quote') {
      return (
        <Box key={key} flexDirection="row" marginTop={above} width={room}>
          <Text color={block.isWarning ? RICH.WARN : RICH.LINE}>{'┃ '}</Text>
          <Text wrap="wrap">{inline(Text, block.text, block.isWarning ? RICH.WARN : RICH.MUTED, key)}</Text>
        </Box>
      )
    }
    if (block.kind === 'item') {
      return (
        <Box key={key} flexDirection="row" width={room} paddingLeft={block.depth * 2}>
          <Text color={RICH.ACCENT}>{`${block.mark} `}</Text>
          <Text wrap="wrap">{inline(Text, block.text, RICH.INK, key)}</Text>
        </Box>
      )
    }
    if (block.kind === 'rule') {
      return (
        <Text key={key} color={RICH.LINE}>
          {'─'.repeat(Math.min(room, 40))}
        </Text>
      )
    }
    if (block.kind === 'code') {
      // A line above and one below, nothing at the sides and no padding: a selection over several rows holds
      // the code alone. A code line longer than the room is wrapped, never cut. The terminal does it, each line
      // one Text: it counts wide characters as two, keeps every space, and joins the rows again in a copy it makes.
      const widest = Math.max(CODE_RULE_MIN, cells(block.lang), ...block.lines.map(one => cells(one.replace(/\t/g, ' '.repeat(8)))))
      const rule = <Text color={RICH.LINE}>{'─'.repeat(Math.min(room, widest))}</Text>

      return (
        <Box key={key} flexDirection="column" marginTop={above} alignSelf="flex-start" {...(widest > room ? { width: room } : {})}>
          {rule}
          {block.lang !== '' && <Text color={RICH.MUTED}>{block.lang}</Text>}
          {block.lines.map((one, n) =>
            // An empty Text takes no row: a blank line is a Box one row high.
            one === '' ? (
              <Box key={`${key}-${n}`} height={1} />
            ) : (
              <Text key={`${key}-${n}`} color={RICH.CODE} wrap="wrap">
                {one}
              </Text>
            ),
          )}
          {rule}
        </Box>
      )
    }
    if (block.kind === 'para') {
      const isResult = /^\*\*(Result|結果)/.test(block.text)

      return (
        <Box key={key} marginTop={above} width={room}>
          <Text wrap="wrap">{inline(Text, block.text, isResult ? RICH.GOOD : RICH.INK, key)}</Text>
        </Box>
      )
    }
    const widths = widthsOf(block.head, block.rows, room)
    const hasHead = block.head.some(cell => cell !== '')

    return (
      <Box key={key} flexDirection="column" borderStyle="round" borderColor={RICH.LINE} alignSelf="flex-start" marginTop={above}>
        {hasHead && (
          <Box flexDirection="row" backgroundColor={RICH.HEAD_GROUND}>
            {widths.map((width, c) => (
              <Box key={`${key}-h${c}`} width={width + 3} paddingX={1}>
                <Text weight="bold" color={RICH.ACCENT} wrap="wrap">
                  {plain(block.head[c] ?? '')}
                </Text>
              </Box>
            ))}
          </Box>
        )}
        {block.rows.map((row, r) => (
          <Box key={`${key}-r${r}`} flexDirection="row">
            {widths.map((width, c) => (
              <Box key={`${key}-r${r}-${c}`} width={width + 3} paddingX={1}>
                <Text wrap="wrap">{inline(Text, row[c] ?? '', c === 0 ? RICH.INK : RICH.MUTED, `${key}-r${r}-${c}`)}</Text>
              </Box>
            ))}
          </Box>
        ))}
      </Box>
    )
  })

  return (
    <Box flexDirection="column" paddingLeft={1} marginTop={hasSpaceAbove ? 1 : 0}>
      {body}
    </Box>
  )
}

/** Whether rich replies are drawn: the stored switch, read once a session. */
export async function isRichOn($: EngineInterface): Promise<boolean> {
  if (!rich.isRead) {
    rich.isRead = true
    const kept = await $.store.get(RICH_STORE).catch(() => undefined)
    if (typeof kept === 'boolean') rich.isOn = kept
  }

  return rich.isOn
}
