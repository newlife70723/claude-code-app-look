// The font of the Apple Terminal window a session runs in: read, or set on a
// profile. hooks/font.tsx runs it; nothing here decides anything.
//
//   osascript -l JavaScript font.js read <glyphs>
//   osascript -l JavaScript font.js set <profile> <font> <size> <on|off>
//
// read: the window is the one whose tty is this process's own (or its nearest
// parent's that has one), never just the front window. Prints one line of JSON:
//   {"profile","font","size","isSmooth","missing"}  missing: those of <glyphs>
//     the font does not have; null where the font is not known here
//   {"error","number"}                              what went wrong
// set: prints the profile as it is afterwards (no "missing"), or an error, with
// what it had already changed put back.
//
// Terminal is asked through Apple events, for which macOS may want the person's
// permission (System Settings, Privacy & Security, Automation). It is never
// started by this: not running is an error.
ObjC.import('AppKit')

/** The tty this session runs on ("/dev/ttys003"), undefined where there is none. */
function ttyOf() {
  const shell = Application.currentApplication()
  shell.includeStandardAdditions = true
  const rows = new Map()
  for (const line of shell.doShellScript('/bin/ps -axo pid=,ppid=,tty=').split(/[\r\n]+/)) {
    const [pid, parent, tty] = line.trim().split(/\s+/)
    rows.set(pid, { parent, tty })
  }
  let row = rows.get(String($.NSProcessInfo.processInfo.processIdentifier))
  for (let steps = 0; row !== undefined && steps < 40; steps++) {
    if (/^tty/.test(row.tty)) return `/dev/${row.tty}`
    row = rows.get(row.parent)
  }

  return undefined
}

/** The glyphs a font lacks; null for a font this process cannot find. */
function missingOf(name, glyphs) {
  // Terminal's own SF Mono is inside the app, not among the system's fonts.
  ObjC.import('CoreText')
  const own = '/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SFMono-Terminal.ttf'
  $.CTFontManagerRegisterFontsForURL($.NSURL.fileURLWithPath(own), 1, null)
  const font = $.NSFont.fontWithNameSize(name, 12)
  if (font.isNil()) return null

  return [...glyphs].filter(glyph => !font.coveredCharacterSet.longCharacterIsMember(glyph.codePointAt(0))).join('')
}

const stateOf = settings => ({ profile: settings.name(), font: settings.fontName(), size: settings.fontSize(), isSmooth: settings.fontAntialiasing() })

function terminalOf() {
  const terminal = Application('Terminal')
  if (!terminal.running()) throw new Error('Terminal is not running')

  return terminal
}

function read(glyphs) {
  const tty = ttyOf()
  if (tty === undefined) throw new Error('this session has no tty')
  for (const window of terminalOf().windows()) {
    let tabs = []
    try {
      tabs = window.tabs()
    } catch {
      // a window with no tabs (the settings window)
    }
    for (const tab of tabs) {
      if (tab.tty() !== tty) continue
      const state = stateOf(tab.currentSettings())

      return { ...state, missing: missingOf(state.font, glyphs) }
    }
  }
  throw new Error(`no Terminal window has ${tty}`)
}

function set(profile, font, size, smooth) {
  const sets = terminalOf().settingsSets
  const settings = sets.byName(profile)
  if (!settings.exists()) throw new Error(`no Terminal profile "${profile}"`)
  const before = stateOf(settings)
  const put = state => {
    settings.fontName = state.font
    settings.fontSize = state.size
    settings.fontAntialiasing = state.isSmooth
  }
  const wanted = { font, size: Number(size), isSmooth: smooth === 'on' }
  try {
    put(wanted)
    const now = stateOf(settings)
    if (now.font !== wanted.font || now.size !== wanted.size || now.isSmooth !== wanted.isSmooth) throw new Error(`Terminal kept ${now.font} ${now.size}`)

    return now
  } catch (error) {
    put(before)
    throw error
  }
}

function run(argv) {
  try {
    const [what, ...rest] = argv
    if (what === 'read') return JSON.stringify(read(rest[0] ?? ''))
    if (what === 'set' && rest.length === 4) return JSON.stringify(set(...rest))
    throw new Error('read <glyphs>, or set <profile> <font> <size> <on|off>')
  } catch (error) {
    return JSON.stringify({ error: String(error.message ?? error), number: error.errorNumber ?? 0 })
  }
}
