// Rich replies (hooks/rich.tsx): the look of Eric's look-probe, drawn inside app-look's own reply
// handling (task edges, tag-line references, blank rows). The reply below is the probe's own test reply.

import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import { parseBlocks, RICH, widthsOf } from '../hooks/rich'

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
