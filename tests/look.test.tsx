import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

test('a tool call is one quiet line, and a lookup result is folded away', async ($, on) => {
  // Nothing sits beneath the mod: this hook stands for the engine's own row.
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })

  const row = await $.ui.mount({
    plugin: 'app-look',
    surface: 'terminal',
    component: 'ToolUse',
    requestId: 't1',
    props: {
      tool_use_id: 't1',
      tool: 'Read',
      input: { file_path: 'C:\\work\\src\\cart.ts' },
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
    },
  })
  expect((await row.find({ type: 'Text', text: /cart\.ts/ }))?.text).toContain('Read')
  expect(await row.find({ type: 'Text', text: /engine/ })).toBeUndefined()
  await row.unmount()

  // A tool this mod does not restyle keeps the engine's row.
  const other = await $.ui.mount({
    plugin: 'app-look',
    surface: 'terminal',
    component: 'ToolUse',
    requestId: 't2',
    props: { tool_use_id: 't2', tool: 'TodoWrite', input: {}, isRunning: false, isErrored: false, isInterrupted: false },
  })
  expect((await other.find({ type: 'Text' }))?.text).toBe('engine')
  await other.unmount()

  // An error is never folded away.
  const failed = await $.ui.mount({
    plugin: 'app-look',
    surface: 'terminal',
    component: 'ToolResult',
    requestId: 't1',
    props: { tool_use_id: 't1', tool: 'Read', output: 'no such file', isErrored: true },
  })
  expect((await failed.find({ type: 'Text' }))?.text).toBe('engine')
  await failed.unmount()
})

test('what the person typed is drawn by the mod, and in full under ctrl+o by the engine', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  const props = { text: 'make the button green', origin: { kind: 'composer' }, isExpanded: false } as const

  const bubble = await $.ui.mount({
    plugin: 'app-look',
    surface: 'terminal',
    component: 'UserMessage',
    requestId: 'm1',
    props,
  })
  expect(await bubble.find({ type: 'Text', text: /^make the button green$/ })).toBeDefined()
  await bubble.unmount()

  const full = await $.ui.mount({
    plugin: 'app-look',
    surface: 'terminal',
    component: 'UserMessage',
    requestId: 'm1',
    props: { ...props, isExpanded: true },
  })
  expect((await full.find({ type: 'Text' }))?.text).toBe('engine')
  await full.unmount()
})

test('a list in a reply is laid out as entries: a mark, then the text beside it', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  const text = [
    'Two words:',
    '',
    '- **elicit** (verb): to draw out',
    '- **elicitation techniques**: ways to',
    '  gather information',
    '',
    '```sh',
    '- not a list',
    '```',
  ].join('\n')

  const reply = await $.ui.mount({
    plugin: 'app-look',
    surface: 'terminal',
    component: 'AssistantMessage',
    requestId: 'a1',
    viewport: { columns: 80, rows: 30 },
    props: { text, isFirstOfReply: true },
  })
  const marks = await reply.findAll({ type: 'Text', text: /^\u2022$/ })
  expect(marks.length).toBe(2)
  const entries = await reply.findAll({ type: 'Markdown' })
  expect(entries.map(one => one.props.text)).toEqual([
    'Two words:',
    '**elicit** (verb): to draw out',
    '**elicitation techniques**: ways to\ngather information',
    '```sh\n- not a list\n```',
  ])
  await reply.unmount()
})

test('a table in a reply gets the whole width of the pane, the text around it the reading width', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  const text = ['Before the table.', '', '| Place | What |', '|---|---|', '| a | b |', '', 'After the table.'].join('\n')

  const reply = await $.ui.mount({
    plugin: 'app-look',
    surface: 'terminal',
    component: 'AssistantMessage',
    requestId: 'a2',
    viewport: { columns: 160, rows: 40 },
    props: { text, isFirstOfReply: true },
  })
  const parts = await reply.findAll({ type: 'Markdown' })
  expect(parts.map(one => one.props.text)).toEqual(['Before the table.', '| Place | What |\n|---|---|\n| a | b |', 'After the table.'])
  await reply.unmount()
})

test('blank rows under a short reply keep the message at the top; once a row of the turn is out of view (the reply reaches past the window) there are none until the next message, and they do not come back when it scrolls in again (no shaking)', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('ui.scroll', () => ({}) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  const viewport = { columns: 100, rows: 40, isFullscreen: true }
  const blankOf = async (row: { drawn: () => Promise<unknown> }): Promise<number | undefined> => {
    const heights: number[] = []
    const walk = (node: unknown): void => {
      if (typeof node !== 'object' || node === null) return
      const one = node as { type?: string; props?: { height?: unknown }; children?: unknown }
      if (one.type === 'Box' && typeof one.props?.height === 'number') heights.push(one.props.height)
      for (const child of Array.isArray(one.children) ? one.children : [one.children]) walk(child)
    }
    walk(await row.drawn())

    return heights.at(-1)
  }

  // The person types; the turn runs; the bubble is drawn and becomes the top.
  await $.turn.start({ text: 'go', turnId: 't1' })
  const submitting = $.prompt.submit({ text: 'go', origin: { kind: 'composer' }, wait: false } as never)
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
  const bubble = await $.ui.mount({ plugin: 'app-look', surface: 'terminal', component: 'UserMessage', requestId: 'u1', viewport, props: { text: 'go', origin: { kind: 'composer' }, isExpanded: false } as never })
  await submitting
  await bubble.unmount()

  // A tool row laid out 3 rows tall (its estimate is 1), then the newest row of the reply.
  const tool = { tool_use_id: 'k1', tool: 'Read', input: { file_path: 'C:\\work\\a.ts' }, isRunning: false, isErrored: false, isInterrupted: false }
  const drawTool = async (onScreen: unknown) => {
    const row = await $.ui.mount({ plugin: 'app-look', surface: 'terminal', component: 'ToolUse', requestId: 'k1', viewport, props: { ...tool, onScreen } as never })
    await row.unmount()
  }
  const drawReply = async (): Promise<number | undefined> => {
    const row = await $.ui.mount({ plugin: 'app-look', surface: 'terminal', component: 'AssistantMessage', requestId: 'a1', viewport, props: { text: 'Done.', isFirstOfReply: true } })
    const blank = await blankOf(row)
    await row.unmount()

    return blank
  }
  await drawTool({ first: 0, last: 2, of: 3 })
  await drawReply()
  // Drawn again (now with its blank rows): the number it settles on.
  const settledBlank = await drawReply()
  expect(typeof settledBlank).toBe('number')
  // A short reply: blank rows under it, so the message stays at the top.
  expect(settledBlank).toBeGreaterThan(0)
  // A row of the turn goes out of view (onScreen null): the reply reaches past the window, no blank rows.
  await drawTool(null)
  expect((await drawReply()) ?? 0).toBe(0)
  // Back in view: still none for this turn (latched: the view never shakes).
  await drawTool({ first: 2, last: 2, of: 3 })
  expect((await drawReply()) ?? 0).toBe(0)
  // The next message: blank rows again under its short reply.
  await $.turn.start({ text: 'again', turnId: 't2' })
  const again = $.prompt.submit({ text: 'again', origin: { kind: 'composer' }, wait: false } as never)
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
  const bubble2 = await $.ui.mount({ plugin: 'app-look', surface: 'terminal', component: 'UserMessage', requestId: 'u2', viewport, props: { text: 'again', origin: { kind: 'composer' }, isExpanded: false } as never })
  await again
  await bubble2.unmount()
  const reply2 = async (): Promise<number | undefined> => {
    const row = await $.ui.mount({ plugin: 'app-look', surface: 'terminal', component: 'AssistantMessage', requestId: 'a2', viewport, props: { text: 'Done again.', isFirstOfReply: true } })
    const blank = await blankOf(row)
    await row.unmount()

    return blank
  }
  await reply2()
  expect(await reply2()).toBeGreaterThan(0)
})

// What the dispatch mod gives in a manager session: two made-up tasks.
const MARKS = {
  tasks: {
    'task-a': { id: 'TASK-A', colour: '#7aa2f7', light: '#e0af4f', status: 'needs you' },
    'task-b': { id: 'TASK-B', colour: '#f7768e', light: '#4ec98a', status: 'running' },
  },
  agents: { agent1: 'task-b' },
}

/** Stands in for the engine's state: dispatch's marks, or none. */
function marks(on: Parameters<TestBody>[1], value: unknown): void {
  on('state.get', () => ({ value: { value: value as never, version: value === undefined ? 0 : 1 } }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
}

const edgeTexts = async (row: { findAll: (q: { type: string }) => Promise<readonly { text?: string; props: Record<string, unknown> }[]> }) =>
  (await row.findAll({ type: 'Text' }))
    .filter(one => one.text === '●' || (one.text ?? '').startsWith('┃'))
    .map(one => `${(one.text ?? '').slice(0, 1)} ${String(one.props.color)}`)

test('with task marks, a reply is cut at its tag lines: each part gets its task edge, the light on the tag', async ($, on) => {
  marks(on, MARKS)
  const text = ['Before any tag.', '', '── [TASK-A] ──', 'About A.', '', 'Still A.', '', '── [task-b] ──', 'About B.'].join('\n')
  const reply = await $.ui.mount({
    plugin: 'app-look',
    surface: 'terminal',
    component: 'AssistantMessage',
    requestId: 'e1',
    viewport: { columns: 100, rows: 40 },
    props: { text, isFirstOfReply: true },
  })
  // Two edges: A (amber light, blue edge), then B (green light, pink edge); the text before any tag has none.
  expect(await edgeTexts(reply)).toEqual(['● #e0af4f', '┃ #7aa2f7', '● #4ec98a', '┃ #f7768e'])
  const texts = (await reply.findAll({ type: 'Markdown' })).map(one => one.props.text)
  expect(texts).toEqual(['Before any tag.', '── [TASK-A] ──\nAbout A.\n\nStill A.', '── [task-b] ──\nAbout B.'])
  await reply.unmount()

  // The next block of the same reply (after a tool call) starts untagged: it carries on B's edge, without a light.
  const more = await $.ui.mount({
    plugin: 'app-look',
    surface: 'terminal',
    component: 'AssistantMessage',
    requestId: 'e2',
    viewport: { columns: 100, rows: 40 },
    props: { text: 'More about B.', isFirstOfReply: false },
  })
  expect(await edgeTexts(more)).toEqual(['┃ #f7768e', '┃ #f7768e'])
  await more.unmount()

  // A new reply that starts untagged: no edge.
  const fresh = await $.ui.mount({
    plugin: 'app-look',
    surface: 'terminal',
    component: 'AssistantMessage',
    requestId: 'e3',
    viewport: { columns: 100, rows: 40 },
    props: { text: 'Nothing about a task.', isFirstOfReply: true },
  })
  expect(await edgeTexts(fresh)).toEqual([])
  await fresh.unmount()
})

test('with task marks, a "[<id>]" message and an executor report get the task edge; other rows do not', async ($, on) => {
  marks(on, MARKS)
  const mount = (requestId: string, props: Record<string, unknown>) =>
    $.ui.mount({ plugin: 'app-look', surface: 'terminal', component: 'UserMessage', requestId, viewport: { columns: 100, rows: 40 }, props: { isExpanded: false, ...props } as never })

  const typed = await mount('u1', { text: '[TASK-A] is it done?', origin: { kind: 'composer' } })
  expect(await edgeTexts(typed)).toEqual(['● #e0af4f', '┃ #7aa2f7'])
  await typed.unmount()

  const report = await mount('u2', { text: 'Agent finished', origin: { kind: 'task-notification' }, task: { id: 'agent1', status: 'completed' } })
  expect(await edgeTexts(report)).toEqual(['● #4ec98a', '┃ #f7768e'])
  expect(await report.find({ type: 'Text', text: /engine/ })).toBeDefined()
  await report.unmount()

  const plain = await mount('u3', { text: 'no tag here', origin: { kind: 'composer' } })
  expect(await edgeTexts(plain)).toEqual([])
  await plain.unmount()

  const unknown = await mount('u4', { text: '[OTHER] hello', origin: { kind: 'composer' } })
  expect(await edgeTexts(unknown)).toEqual([])
  await unknown.unmount()
})

test('without task marks (no dispatch, or not its manager session) a tagged reply is drawn as before', async ($, on) => {
  marks(on, undefined)
  const reply = await $.ui.mount({
    plugin: 'app-look',
    surface: 'terminal',
    component: 'AssistantMessage',
    requestId: 'n1',
    viewport: { columns: 100, rows: 40 },
    props: { text: '── [TASK-A] #41 ──\nAbout A.', isFirstOfReply: true },
  })
  expect(await edgeTexts(reply)).toEqual([])
  expect((await reply.findAll({ type: 'Markdown' })).map(one => one.props.text)).toEqual(['── [TASK-A] #41 ──\nAbout A.'])
  await reply.unmount()
})

test('with task marks, a numbered tag line is a plain button drawn as written, no URL: a click puts "[<id>][n] " in front of the draft', async ($, on) => {
  marks(on, MARKS)
  let draft = '[TASK-B] old words'
  const fills: string[] = []
  on('prompt.read', () => ({ value: { text: draft } }) as never)
  on('prompt.fill', (_, e) => {
    fills.push(e.text)
    draft = e.text

    return { isFilled: true }
  })
  const text = ['── #40 ──', 'Nothing about a task.', '', '── [TASK-A] #41 ──', 'About A.', '', '── [task-b] ──', 'About B.'].join('\n')
  const reply = await $.ui.mount({
    plugin: 'app-look',
    surface: 'terminal',
    component: 'AssistantMessage',
    requestId: 'r1',
    viewport: { columns: 100, rows: 40 },
    props: { text, isFirstOfReply: true },
  })
  // The edges are as before: A, then B; the "#40" part has none.
  expect(await edgeTexts(reply)).toEqual(['● #e0af4f', '┃ #7aa2f7', '● #4ec98a', '┃ #f7768e'])
  const texts = (await reply.findAll({ type: 'Markdown' })).map(one => one.props.text)
  expect(texts).toEqual(['Nothing about a task.', 'About A.', '── [task-b] ──\nAbout B.'])
  // The numbered tag lines: buttons, their text as written, no URL anywhere.
  expect(await reply.find({ type: 'Button', key: 'ref-0-40' })).toBeDefined()
  expect(await reply.find({ type: 'Button', key: 'ref-1-41' })).toBeDefined()
  expect(await reply.findAll({ type: 'Button' })).toHaveLength(2)
  // Drawn as written, in the theme's blue (suggestion), as the link was.
  expect((await reply.find({ type: 'Text', text: '── #40 ──' }))?.props.color).toBe('suggestion')
  expect((await reply.find({ type: 'Text', text: '── [TASK-A] #41 ──' }))?.props.color).toBe('suggestion')
  expect(await reply.findAll({ text: /ref\.invalid|https?:/ })).toHaveLength(0)
  // A click on A's line: the old reference is replaced, the words kept.
  await reply.press({ key: 'ref-1-41' })
  for (let turn = 0; turn < 50; turn++) await Promise.resolve()
  expect(fills).toEqual(['[TASK-A][41] old words'])
  // The no-task line: "[40] ".
  await reply.press({ key: 'ref-0-40' })
  for (let turn = 0; turn < 50; turn++) await Promise.resolve()
  expect(fills).toEqual(['[TASK-A][41] old words', '[40] old words'])
  await reply.unmount()
})
