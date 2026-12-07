import { expect, test } from 'claude-code/testing'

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
