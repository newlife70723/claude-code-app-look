// Rich replies: a reply's Markdown drawn again block by block, as Eric's look-probe drew it
// (C:\Users\Eric\claude-probes\look-probe, kept there unchanged as the reference): the tag line as
// a chip in the task's colour, headings with a colour bar, tables framed with a header ground,
// warning quotes, lists with an amber mark, code in a round frame. Colours, widths and the parser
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
      (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff)
    n += isWide ? 2 : 1
  }

  return n
}

/** A text without its Markdown marks, for measuring. */
const plain = (text: string): string => text.replace(/\*\*/g, '').replace(/`/g, '')

/** A text cut to `room` cells (… at the end), counting wide characters as two. */
function cutTo(text: string, room: number): string {
  if (cells(text) <= room) return text
  let out = ''
  for (const ch of text) {
    if (cells(out + ch) > room - 1) break
    out += ch
  }

  return `${out}…`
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

/** A task's colour in dispatch's marks, by its key or its id (any case). */
export function markColourOf(marks: TaskMarks | undefined, task: string): string | undefined {
  const tasks = marks?.tasks ?? {}

  return tasks[task.toLowerCase()]?.colour ?? Object.values(tasks).find(one => one.id.toLowerCase() === task.toLowerCase())?.colour
}

/**
 * A reply's text drawn as rich blocks, `columns` wide. `press`: what a click on
 * the tag chip does (app-look's tag-line reference), if anything. `isFirst`: the
 * first block of the reply (a blank row above it, as in the probe).
 */
export function drawRich(
  $: EngineInterface,
  e: ResolveInput<RenderComponent, 'terminal'>,
  text: string,
  marks: TaskMarks | undefined,
  columns: number,
  isFirst: boolean,
  press?: { key: string; label: string; onPress: () => void },
): RenderElement {
  const { Box, Button, Text } = $.ui.resolve(e)
  const room = Math.min(Math.max(40, columns) - 4, 120)
  let task = ''

  const body = parseBlocks(text).map((block, at) => {
    const key = `b${at}`
    if (block.kind === 'tag') {
      task = block.task
      const color = markColourOf(marks, block.task) ?? (block.task === '' ? RICH.MUTED : RICH.ACCENT)
      const label = block.task === '' ? 'manager' : block.task
      const used = cells(label) + cells(block.ref) + 5
      const chip = (
        <Box key={key} flexDirection="row" marginTop={at === 0 ? 0 : 1}>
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
        <Box key={key} flexDirection="row" marginTop={1}>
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
        <Box key={key} flexDirection="row" marginTop={1} width={room}>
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
      return (
        <Box key={key} flexDirection="column" marginTop={1} paddingX={1} borderStyle="round" borderColor={RICH.LINE} alignSelf="flex-start">
          {block.lang !== '' && <Text color={RICH.MUTED}>{block.lang}</Text>}
          {block.lines.map((one, n) => (
            <Text key={`${key}-${n}`} color={RICH.CODE}>
              {cutTo(one, room - 4)}
            </Text>
          ))}
        </Box>
      )
    }
    if (block.kind === 'para') {
      const isResult = /^\*\*(Result|結果)/.test(block.text)

      return (
        <Box key={key} marginTop={1} width={room}>
          <Text wrap="wrap">{inline(Text, block.text, isResult ? RICH.GOOD : RICH.INK, key)}</Text>
        </Box>
      )
    }
    const widths = widthsOf(block.head, block.rows, room)
    const hasHead = block.head.some(cell => cell !== '')

    return (
      <Box key={key} flexDirection="column" borderStyle="round" borderColor={RICH.LINE} alignSelf="flex-start" marginTop={1}>
        {hasHead && (
          <Box flexDirection="row" backgroundColor={RICH.HEAD_GROUND}>
            {widths.map((width, c) => (
              <Box key={`${key}-h${c}`} width={width + 3} paddingX={1}>
                <Text weight="bold" color={RICH.ACCENT}>
                  {cutTo(plain(block.head[c] ?? ''), width)}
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
    <Box flexDirection="column" paddingLeft={1} marginTop={isFirst ? 1 : 0}>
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
