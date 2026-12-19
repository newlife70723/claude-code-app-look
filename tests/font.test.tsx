// The font check of Apple Terminal (hooks/font.tsx). osascript is never run here: `terminal` stands in for it.

import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

type Profile = { profile: string; font: string; size: number; isSmooth: boolean }
type World = {
  profile: Profile
  argvs: string[][]
  questions: string[]
  options: string[][]
  log: string
  /** What the person does when asked: a label, or undefined to dismiss it. */
  answer: string | undefined
  /** Run while the question is open. */
  whileAsked?: () => void
  /** What osascript prints instead of the profile. */
  fails?: { on: 'read' | 'set'; stdout: string; stderr?: string }
  store: Map<string, unknown>
  isStoreFull?: boolean
}

const ANDALE: Profile = { profile: 'Homebrew', font: 'AndaleMono', size: 16, isSmooth: false }
const MENLO: Profile = { profile: 'Homebrew', font: 'Menlo-Regular', size: 16, isSmooth: true }
const HERE = { TERM_PROGRAM: 'Apple_Terminal', HOME: '/Users/someone' }

async function start($: Parameters<TestBody>[0], on: Parameters<TestBody>[1], given: Partial<World> & { env?: Record<string, string>; platform?: string; isInteractive?: boolean; isRemote?: boolean } = {}) {
  const world: World = { profile: { ...ANDALE }, argvs: [], questions: [], options: [], log: '', answer: 'Leave it', store: new Map(), ...given }
  const clock = mock.clock(on)
  mock.env(on, given.env ?? HERE)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: '', platform: given.platform ?? 'macos', isWorkspaceRemote: given.isRemote ?? false } }) as never)
  on('command.register', () => ({ value: { command: 'app-look' } }))
  on('prompt.read', () => ({ value: { text: '' } }) as never)
  on('store.get', (_, e) => ({ value: world.store.get(e.key) }))
  on('store.set', (_, e) => {
    if (world.isStoreFull === true) return { deny: 'full' } as never
    if (e.ifVersion === 0 && world.store.has(e.key)) return { value: { isSet: false, version: 1 } }
    world.store.set(e.key, JSON.parse(JSON.stringify(e.value)))

    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 1 } }
  })
  on('fs.read', () => ({ value: world.log }) as never)
  on('fs.write', (_, e) => {
    world.log = e.text

    return { value: undefined }
  })
  on('process.run', (_, e) => {
    world.argvs.push([...e.argv])
    const [what, profile, font, size, smooth] = e.argv.slice(4)
    if (world.fails?.on === what) return { value: { exitCode: 0, stdout: world.fails.stdout, stderr: world.fails.stderr ?? '' } } as never
    if (what === 'set') world.profile = { profile: profile ?? '', font: font ?? '', size: Number(size), isSmooth: smooth === 'on' }
    const missing = world.profile.font === 'AndaleMono' ? '╭╮╰╯┃' : ''

    return { value: { exitCode: 0, stdout: `${JSON.stringify({ ...world.profile, ...(what === 'read' ? { missing } : {}) })}\n`, stderr: '' } } as never
  })
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const { questions } = e as unknown as { questions: { question: string; options: { label: string }[] }[] }
    const asked = questions[0]
    world.questions.push(asked?.question ?? '')
    world.options.push((asked?.options ?? []).map(one => one.label))
    world.whileAsked?.()
    if (world.answer === undefined) return { deny: 'dismissed' } as never

    return { result: { questions, answers: { [asked?.question ?? '']: world.answer } } } as never
  })
  const begin = async (): Promise<void> => {
    await $.session.start({ cwd: '/work', isInteractive: given.isInteractive ?? true, surface: 'terminal' } as never)
  }
  const settle = async (): Promise<void> => {
    await clock.advance(1_600)
    for (let round = 0; round < 4; round++) {
      for (let turn = 0; turn < 200; turn++) await Promise.resolve()
      await clock.settle()
    }
  }
  const command = async (args: string): Promise<string> => String((await $.command.run({ command: 'app-look', args } as never)).text)
  const fontLines = (): string[] => world.log.split('\n').filter(line => line.includes('font: '))
  const sets = (): string[][] => world.argvs.map(one => one.slice(4)).filter(one => one[0] === 'set')

  return { world, begin, settle, command, fontLines, sets }
}

test('a font with every glyph, smoothing on: read once, nothing asked, nothing logged', async ($, on) => {
  const { world, begin, settle, fontLines } = await start($, on, { profile: { ...MENLO } })
  await begin()
  // The start has ended before anything was run.
  expect(world.argvs).toEqual([])
  await settle()
  expect(world.argvs).toHaveLength(1)
  expect(world.argvs[0]?.slice(0, 3)).toEqual(['/usr/bin/osascript', '-l', 'JavaScript'])
  expect(world.argvs[0]?.[3]).toMatch(/\/scripts\/font\.js$/)
  expect(world.argvs[0]?.slice(4)).toEqual(['read', '█▄▀▌│─╭╮╰╯┃▍●'])
  expect(world.questions).toEqual([])
  expect(fontLines()).toEqual([])
  expect(world.store.size).toBe(0)
})

test('glyphs missing: asked once with all that would change, "no" changes nothing and is kept', async ($, on) => {
  const { world, begin, settle, fontLines, sets } = await start($, on)
  await begin()
  await settle()
  expect(world.questions).toHaveLength(1)
  for (const said of ['"Homebrew"', 'AndaleMono 16 to Menlo-Regular 16', 'smoothing off to on', '╭ ╮ ╰ ╯ ┃', 'every Terminal window that uses this profile']) expect(world.questions[0]).toContain(said)
  // Enter takes the first choice: it is the one that changes nothing.
  expect(world.options[0]?.[0]).toBe('Leave it')
  expect(sets()).toEqual([])
  expect(world.store.get('font-asked')).toBe('no')
  expect(fontLines()).toHaveLength(1)
  // The next session: not asked, and osascript not even run.
  const ran = world.argvs.length
  await begin()
  await settle()
  expect(world.questions).toHaveLength(1)
  expect(world.argvs).toHaveLength(ran)
})

test('"yes" changes it, each value an argument of its own; what it was is kept; not asked again', async ($, on) => {
  const odd = 'My "Pro" $(x); quit'
  const { world, begin, settle, sets } = await start($, on, { profile: { ...ANDALE, profile: odd }, answer: 'Change it' })
  await begin()
  await settle()
  expect(sets()).toEqual([['set', odd, 'Menlo-Regular', '16', 'on']])
  expect(world.store.get('font-asked')).toBe('yes')
  expect(world.store.get('font-before')).toEqual([{ ...ANDALE, profile: odd }])
  await begin()
  await settle()
  expect(world.questions).toHaveLength(1)
})

test('only smoothing off: the font is kept, and the question says so', async ($, on) => {
  const { world, begin, settle, sets } = await start($, on, { profile: { ...MENLO, font: 'SFMono-Regular', isSmooth: false }, answer: 'Change it' })
  await begin()
  await settle()
  expect(world.questions[0]).toContain('SFMono-Regular 16 (kept)')
  expect(sets()).toEqual([['set', 'Homebrew', 'SFMono-Regular', '16', 'on']])
})

test('the question dismissed: nothing changed, one line in the log, not asked again', async ($, on) => {
  const { world, begin, settle, fontLines, sets } = await start($, on, { answer: undefined })
  await begin()
  await settle()
  expect(sets()).toEqual([])
  expect(fontLines()).toHaveLength(1)
  expect(fontLines()[0]).toContain('no answer')
  await begin()
  await settle()
  expect(world.questions).toHaveLength(1)
})

test('another session asked a moment before: this one does not', async ($, on) => {
  const { world, begin, settle } = await start($, on)
  // The other session's mark comes between this one's look at the store and its own.
  const first = world.store
  let looks = 0
  world.store = new Proxy(first, {
    get: (target, name) => {
      if (name === 'get') return (key: string) => (key === 'font-asked' && looks++ === 0 ? undefined : target.get(key))
      const value: unknown = Reflect.get(target, name)

      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  first.set('font-asked', 'asked')
  await begin()
  await settle()
  expect(looks).toBe(1)
  expect(world.questions).toEqual([])
})

test('the profile changed while the question was open: the "yes" was for something else, nothing is changed', async ($, on) => {
  const { world, begin, settle, sets } = await start($, on, { answer: 'Change it' })
  world.whileAsked = () => {
    world.profile = { ...ANDALE, size: 12 }
  }
  await begin()
  await settle()
  expect(sets()).toEqual([])
  expect(world.profile.size).toBe(12)
})

test('macOS refuses (Automation), or osascript fails: nothing asked or changed, one line in the log', async ($, on) => {
  const { world, begin, settle, fontLines } = await start($, on, { fails: { on: 'read', stdout: '{"error":"Not authorized","number":-1743}' } })
  await begin()
  await settle()
  expect(world.questions).toEqual([])
  expect(fontLines()).toHaveLength(1)
  expect(fontLines()[0]).toContain('Automation')
  world.fails = { on: 'read', stdout: '', stderr: 'osascript: broken' }
  await begin()
  await settle()
  expect(world.questions).toEqual([])
  expect(fontLines()).toHaveLength(2)
  expect(fontLines()[1]).toContain('osascript: broken')
})

for (const [name, given] of [
  ['another terminal', { env: { ...HERE, TERM_PROGRAM: 'iTerm.app' } }],
  ['no TERM_PROGRAM (Windows Terminal)', { env: { USERPROFILE: 'C:\\Users\\someone' }, platform: 'windows' }],
  ['Linux', { platform: 'linux' }],
  ['a background session', { env: { ...HERE, CLAUDE_CODE_SESSION_KIND: 'bg' } }],
  ['a non-interactive session', { isInteractive: false }],
  ['a session on another machine', { isRemote: true }],
] as const) {
  test(`${name}: nothing is run, asked or logged`, async ($, on) => {
    const { world, begin, settle, command, fontLines } = await start($, on, { ...given, answer: 'Change it' })
    await begin()
    await settle()
    expect(world.argvs).toEqual([])
    expect(world.questions).toEqual([])
    expect(fontLines()).toEqual([])
    // The command says so too, and runs nothing (a non-interactive one is told by its start alone).
    if (name !== 'a non-interactive session') {
      for (const args of ['font', 'font menlo', 'font restore']) expect(await command(args)).toContain('nothing to do here')
      expect(world.argvs).toEqual([])
    }
  })
}

test('/app-look font shows; font menlo sets it, the size kept; font restore puts back what was there first', async ($, on) => {
  const { world, command, sets } = await start($, on, { profile: { ...ANDALE, size: 13 } })
  const shown = await command('font')
  for (const said of ['"Homebrew"', 'AndaleMono 13, smoothing off', 'lacks ╭ ╮ ╰ ╯ ┃']) expect(shown).toContain(said)
  expect(sets()).toEqual([])
  expect(await command('font restore')).toContain('nothing to put back')

  expect(await command('font menlo')).toContain('now has Menlo-Regular 13, smoothing on')
  expect(sets()).toEqual([['set', 'Homebrew', 'Menlo-Regular', '13', 'on']])
  expect(await command('font menlo')).toContain('already has')
  // The person changes it by hand, and takes Menlo again: what was there first stays the one kept.
  world.profile = { profile: 'Homebrew', font: 'Monaco', size: 20, isSmooth: true }
  await command('font menlo')
  expect(world.store.get('font-before')).toEqual([{ ...ANDALE, size: 13 }])
  expect(await command('font')).toContain('font restore puts profile "Homebrew" back to AndaleMono 13, smoothing off')

  expect(await command('font restore')).toContain('is back to AndaleMono 13, smoothing off')
  expect(world.profile).toEqual({ ...ANDALE, size: 13 })
  expect(world.store.get('font-before')).toEqual([])
  expect(await command('font restore')).toContain('nothing to put back')
  expect(world.questions).toEqual([])
})

test('a change that fails leaves nothing kept; a restore that fails keeps what it would put back', async ($, on) => {
  const { world, command } = await start($, on, { fails: { on: 'set', stdout: '{"error":"boom","number":-10000}' } })
  expect(await command('font menlo')).toContain('not changed: boom')
  expect(world.store.get('font-before')).toEqual([])
  world.fails = undefined
  await command('font menlo')
  world.fails = { on: 'set', stdout: '{"error":"boom","number":-10000}' }
  expect(await command('font restore')).toContain('not put back: boom')
  expect(world.store.get('font-before')).toEqual([ANDALE])
})

test('where the store takes nothing, nothing is changed and nothing asked', async ($, on) => {
  const { world, begin, settle, command, sets } = await start($, on, { isStoreFull: true, answer: 'Change it' })
  expect(await command('font menlo')).toContain('could not be kept')
  await begin()
  await settle()
  expect(world.questions).toEqual([])
  expect(sets()).toEqual([])
})
