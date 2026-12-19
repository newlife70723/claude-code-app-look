// Rich replies (hooks/rich.tsx): the look of the look-probe, drawn inside app-look's own reply
// handling (task edges, tag-line references, blank rows). The reply below is the probe's own test reply.

import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import { extraRowsOf, parseBlocks, RICH, widthsOf, wrappedRows } from '../hooks/rich'

const REPLY = [
  '── [fe-keys] #1840 ──',
  '',
  '**成功了。dev 現在跑的是新版（`221721d`）。**',
  '',
  '**你要做的**',
  '',
  '| # | 動作 |',
  '|---|---|',
  '| 1 | 再登入一次 |',
  '| 2 | 看容器 log 的 18 + 5 行 |',
  '',
  'WARNING: 不要先部署',
  '',
  '- 第一點 `code`',
  '- 第二點',
].join('\n')

const MARKS = {
  tasks: { 'fe-keys': { id: 'fe-keys', colour: '#B49CF0', light: '#e0af4f', status: 'needs you' } },
  agents: {},
}

/** The engine around the mod: the native row ("engine"), dispatch's marks (or none), the store. */
function engine(on: Parameters<TestBody>[1], marks: unknown, store = new Map<string, unknown>()): Map<string, unknown> {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  on('state.get', () => ({ value: { value: marks as never, version: marks === undefined ? 0 : 1 } }))
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => {
    store.set(e.key, e.value)

    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'app-look' } }))

  return store
}

const site = (text: string, requestId = 'r1') =>
  ({
    plugin: 'app-look',
    surface: 'terminal' as const,
    component: 'AssistantMessage',
    requestId,
    viewport: { columns: 120, rows: 40 },
    props: { text, isFirstOfReply: true },
  }) as never

const textsOf = async (row: { findAll: (q: { type: string }) => Promise<readonly { text?: string; props: Record<string, unknown> }[]> }) =>
  (await row.findAll({ type: 'Text' })).map(one => ({ text: one.text ?? '', color: one.props.color, ground: one.props.backgroundColor, weight: one.props.weight }))

test('rich replies, on by default: the probe look (chip, action heading, framed table with a header ground, warning, list, code)', async ($, on) => {
  engine(on, undefined)
  const reply = await $.ui.mount(site(REPLY))
  // A cell's or a line's words sit in a wrapping Text without a colour of their own: the coloured one is looked for.
  const texts = (await textsOf(reply)).filter(one => one.color !== undefined)
  // No dispatch marks: the chip on the accent colour, dark bold ink; its number beside it, then a line.
  expect(texts.find(one => one.text === ' fe-keys ')).toMatchObject({ ground: RICH.ACCENT, color: RICH.CHIP_INK, weight: 'bold' })
  expect(texts.find(one => one.text === ' #1840 ')?.color).toBe(RICH.MUTED)
  // A bold short line is a heading: the action heading in the accent colour, with its bar.
  expect(texts.find(one => one.text === '你要做的')).toMatchObject({ color: RICH.ACCENT, weight: 'bold' })
  expect(texts.filter(one => one.text === '▍ ').map(one => one.color)).toEqual([RICH.ACCENT, RICH.ACCENT])
  // The table: framed, its header on the header ground in bold accent, the first column in the ink, the rest muted.
  const frames = await reply.findAll({ type: 'Box' })
  expect(frames.some(one => one.props.borderStyle === 'round' && one.props.borderColor === RICH.LINE)).toBe(true)
  expect(frames.some(one => one.props.backgroundColor === RICH.HEAD_GROUND)).toBe(true)
  expect(texts.find(one => one.text === '動作')).toMatchObject({ color: RICH.ACCENT, weight: 'bold' })
  expect(texts.find(one => one.text === '再登入一次')?.color).toBe(RICH.MUTED)
  expect(texts.find(one => one.text === '1')?.color).toBe(RICH.INK)
  // The warning in red with its bar; the list marks in the accent; inline code blue on the dark ground.
  expect(texts.find(one => one.text === '┃ ')?.color).toBe(RICH.WARN)
  expect(texts.find(one => one.text === 'WARNING: 不要先部署')?.color).toBe(RICH.WARN)
  expect(texts.filter(one => one.text === '• ').map(one => one.color)).toEqual([RICH.ACCENT, RICH.ACCENT])
  expect(texts.find(one => one.text === 'code')).toMatchObject({ color: RICH.CODE, ground: RICH.HEAD_GROUND })
  // Nothing left to the engine or to Markdown.
  expect((await textsOf(reply)).some(one => one.text === 'engine')).toBe(false)
  expect(await reply.findAll({ type: 'Markdown' })).toHaveLength(0)
  await reply.unmount()

  // A reply cut half-way through a table (as while streaming) is drawn as far as it goes.
  const half = await $.ui.mount(site(REPLY.slice(0, REPLY.indexOf('| 2 |')), 'r2'))
  expect((await textsOf(half)).some(one => one.text === '再登入一次')).toBe(true)
  await half.unmount()
})

test('rich replies inside app-look: the task edge stays, the chip takes the task colour and is the reference button', async ($, on) => {
  engine(on, MARKS)
  let draft = 'old words'
  const fills: string[] = []
  on('prompt.read', () => ({ value: { text: draft } }) as never)
  on('prompt.fill', (_, e) => {
    fills.push(e.text)
    draft = e.text

    return { isFilled: true }
  })
  const reply = await $.ui.mount(site(REPLY))
  const texts = await textsOf(reply)
  // app-look's edge in the task's colour, its light on the tag.
  expect(texts.filter(one => one.text === '●' || (one.text.startsWith('┃') && one.text !== '┃ ')).map(one => `${one.text.slice(0, 1)} ${String(one.color)}`)).toEqual(['● #e0af4f', '┃ #B49CF0'])
  // The chip in the task's colour (dispatch's marks).
  expect(texts.find(one => one.text === ' fe-keys ')?.ground).toBe('#B49CF0')
  // The chip is the reference: a click puts "[fe-keys][1840] " in front of the draft.
  expect(await reply.findAll({ type: 'Button' })).toHaveLength(1)
  await reply.press({ key: 'ref-0-1840' })
  for (let turn = 0; turn < 50; turn++) await Promise.resolve()
  expect(fills).toEqual(['[fe-keys][1840] old words'])
  await reply.unmount()
})

test('/app-look rich off gives app-look\'s plain drawing back (kept in the store); /app-look rich on draws rich again', async ($, on) => {
  const store = engine(on, undefined)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: 'C:\\x', surface: 'terminal', isInteractive: false })
  expect((await $.command.run({ command: 'app-look', args: '' } as never)).text).toContain('rich replies are on')
  expect((await $.command.run({ command: 'app-look', args: 'rich off' } as never)).text).toBe('app-look: rich replies off.')
  expect(store.get('rich-on')).toBe(false)
  const plain = await $.ui.mount(site(REPLY))
  expect((await textsOf(plain)).some(one => one.text === ' fe-keys ')).toBe(false)
  expect((await plain.findAll({ type: 'Markdown' })).length).toBeGreaterThan(0)
  await plain.unmount()
  await $.command.run({ command: 'app-look', args: 'rich on' } as never)
  expect(store.get('rich-on')).toBe(true)
  const again = await $.ui.mount(site(REPLY, 'r2'))
  expect((await textsOf(again)).some(one => one.text === ' fe-keys ')).toBe(true)
  await again.unmount()
})

test('the parser and the table widths, as in the probe', () => {
  expect(parseBlocks(REPLY).map(block => block.kind)).toEqual(['tag', 'heading', 'heading', 'table', 'quote', 'item', 'item'])
  expect(parseBlocks('── #12 ──')[0]).toEqual({ kind: 'tag', task: '', ref: '#12' })
  expect(parseBlocks('```ts\nconst a = 1')[0]).toEqual({ kind: 'code', lines: ['const a = 1'], lang: 'ts' })
  // Each column as wide as its widest cell (wide characters two), the widest shrunk until the table fits.
  expect(widthsOf(['a', '動作'], [['1', '再登入一次']], 80)).toEqual([3, 10])
  expect(widthsOf(['x', 'y'], [['1', 'a'.repeat(60)]], 30)).toEqual([3, 20])
})

// At 80 columns a code line has 76 cells: 80, less 4 around the reply.
const narrow = (text: string, requestId: string) => ({ ...(site(text, requestId) as object), viewport: { columns: 80, rows: 40 } }) as never

const CODE_LINES = {
  ascii: `curl --header "a:  b" https://example.com/${'0123456789'.repeat(12)} --end`,
  cjk: `    ${'這是一行很長的中文'.repeat(8)}尾`,
  exact: 'x'.repeat(76),
  over: 'y'.repeat(77),
}

/** The lines drawn above and below code. */
const rulesOf = async (row: { findAll: (q: { type: string }) => Promise<readonly { text?: string; props: Record<string, unknown> }[]> }) =>
  (await row.findAll({ type: 'Text' })).filter(one => one.props.color === RICH.LINE && /^─+$/.test(one.text ?? '')).map(one => one.text)

test('a code block has a line above and below, nothing at its sides: no border and no padding before the code', async ($, on) => {
  engine(on, undefined)
  const reply = await $.ui.mount(narrow(['```sh', 'git status --short', '```'].join('\n'), 'c0'))
  expect(await rulesOf(reply)).toEqual(['─'.repeat(18), '─'.repeat(18)])
  const boxes = await reply.findAll({ type: 'Box' })
  expect(boxes.some(one => one.props.borderStyle !== undefined)).toBe(false)
  // The reply's own left margin, one cell, is the only one.
  expect(boxes.flatMap(one => [one.props.paddingX, one.props.paddingLeft, one.props.padding]).filter(one => one !== undefined)).toEqual([1])
  expect((await reply.findAll({ type: 'Text' })).map(one => one.text)).toEqual(['─'.repeat(18), 'sh', 'git status --short', '─'.repeat(18)])
  await reply.unmount()
})

test('a long code line is wrapped by the terminal, whole: ASCII and wide characters, its indentation and spaces kept, no "…"', async ($, on) => {
  engine(on, undefined)
  const lines = ['short', '', CODE_LINES.ascii, CODE_LINES.cjk, CODE_LINES.exact, CODE_LINES.over]
  const reply = await $.ui.mount(narrow(['```', ...lines, '```'].join('\n'), 'c1'))
  const code = (await reply.findAll({ type: 'Text' })).filter(one => one.props.color === RICH.CODE)
  // One Text a line, exactly the line; the terminal wraps it (never a cut).
  expect(code.map(one => one.text)).toEqual(lines.filter(line => line !== ''))
  expect(code.every(one => one.props.wrap === 'wrap')).toBe(true)
  // The block takes the room, no more; the empty line is a row of its own.
  const boxes = await reply.findAll({ type: 'Box' })
  expect(boxes.filter(one => one.props.width === 76)).toHaveLength(1)
  expect(await rulesOf(reply)).toEqual(['─'.repeat(76), '─'.repeat(76)])
  expect(boxes.filter(one => one.props.height === 1)).toHaveLength(1)
  await reply.unmount()
})

test('a code line exactly at the width stays on one row, between lines as wide as it', async ($, on) => {
  engine(on, undefined)
  const reply = await $.ui.mount(narrow(['```', CODE_LINES.exact, '```'].join('\n'), 'c2'))
  expect((await reply.find({ type: 'Text', text: CODE_LINES.exact }))?.props.color).toBe(RICH.CODE)
  expect(await rulesOf(reply)).toEqual(['─'.repeat(76), '─'.repeat(76)])
  expect((await reply.findAll({ type: 'Box' })).some(one => one.props.width !== undefined)).toBe(false)
  await reply.unmount()
})

test('in a window narrower than 40 columns the code stays inside it, so no character is clipped', async ($, on) => {
  engine(on, undefined)
  const reply = await $.ui.mount({ ...(site(['```', CODE_LINES.ascii, '```'].join('\n'), 'c3') as object), viewport: { columns: 34, rows: 40 } } as never)
  expect((await reply.findAll({ type: 'Box' })).filter(one => one.props.width === 30)).toHaveLength(1)
  expect(await rulesOf(reply)).toEqual(['─'.repeat(30), '─'.repeat(30)])
  await reply.unmount()
})

test('a long table header is wrapped in its column, whole', async ($, on) => {
  engine(on, undefined)
  const heads = ['一個非常長的表格標題需要換行才能顯示完整內容不可以被截斷', 'A long header that says many things and then some more END']
  const reply = await $.ui.mount(narrow([`| ${heads.join(' | ')} |`, '|---|---|', '| 1 | 2 |'].join('\n'), 'h1'))
  const drawn = (await reply.findAll({ type: 'Text' })).filter(one => one.props.color === RICH.ACCENT && one.props.weight === 'bold')
  expect(drawn.map(one => one.text)).toEqual(heads)
  expect(drawn.every(one => one.props.wrap === 'wrap')).toBe(true)
  await reply.unmount()
})

test('the rows a wrapped line takes: words at spaces, a long word inside, wide characters two cells', () => {
  expect(wrappedRows('', 72)).toBe(1)
  expect(wrappedRows(CODE_LINES.exact, 76)).toBe(1)
  expect(wrappedRows(CODE_LINES.over, 76)).toBe(2)
  expect(wrappedRows('字'.repeat(36), 72)).toBe(1)
  expect(wrappedRows('字'.repeat(37), 72)).toBe(2)
  // A wide character does not fit the last cell of a row: it goes to the next.
  expect(wrappedRows('字'.repeat(4), 5)).toBe(2)
  expect(wrappedRows('aaaa bbbb cccc', 9)).toBe(2)
  // Counted at 78 cells a 77-cell line is one row; in its 76 cells it is two. One that fits adds nothing.
  expect(extraRowsOf(['```', 'z'.repeat(77), 'short', '```'].join('\n'), 80, 78)).toBe(1)
  expect(extraRowsOf('z'.repeat(77), 80, 78)).toBe(0)
  expect(extraRowsOf(['| a | b |', '|---|---|', '| 1 | 2 |'].join('\n'), 80, 78)).toBe(0)
  // A short header over a wide table: its column is narrow, so it takes more rows than its line.
  const wide = `| x | ${'some long words '.repeat(3)}| y |`
  expect(extraRowsOf([wide, '|---|---|---|', `| ${'a'.repeat(60)} | ${'b'.repeat(60)} | c |`].join('\n'), 80, 78)).toBe(1)
})

test('the blank rows under a reply are fewer by the rows its wrapped code takes', async ($, on) => {
  engine(on, undefined)
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('ui.scroll', () => ({}) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  const viewport = { columns: 80, rows: 40, isFullscreen: true }
  let turn = 0
  const blankUnder = async (line: string): Promise<number> => {
    turn += 1
    await $.turn.start({ text: 'go', turnId: `t${turn}` })
    const submitting = $.prompt.submit({ text: 'go', origin: { kind: 'composer' }, wait: false } as never)
    for (let one = 0; one < 20; one++) await Promise.resolve()
    const bubble = await $.ui.mount({ plugin: 'app-look', surface: 'terminal', component: 'UserMessage', requestId: `u${turn}`, viewport, props: { text: 'go', origin: { kind: 'composer' }, isExpanded: false } as never })
    await submitting
    await bubble.unmount()
    const reply = await $.ui.mount({ ...(site(['```', line, '```'].join('\n'), `a${turn}`) as object), viewport } as never)
    const heights = (await reply.findAll({ type: 'Box' })).map(one => one.props.height).filter((one): one is number => typeof one === 'number')
    await reply.unmount()

    return heights.at(-1) ?? 0
  }
  const fits = await blankUnder('z'.repeat(76))
  expect(fits).toBeGreaterThan(0)
  expect(await blankUnder('z'.repeat(77))).toBe(fits - 1)
  // Four rows drawn, where its line counted at 78 cells is three (230 / 78).
  expect(await blankUnder('z'.repeat(230))).toBe(fits - 3)
})
