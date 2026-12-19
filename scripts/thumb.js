// A small picture of a pasted image on macOS, as cells for the mod's Raster
// element: what thumb.ps1 does on Windows, with what macOS ships (osascript
// and AppKit), nothing to install.
//
//   osascript -l JavaScript thumb.js <number> <session id> [<pasteboard>]
//
// <number> is the image's number in the prompt ("[Image #19]" is 19). The
// picture is taken from the file Claude Code kept for it in this session
// (images/<number>.* under <temp>/claude-<uid>/<project>/<session id>), or,
// where there is none yet, from the clipboard, which still holds an image just
// pasted. Another session's picture of the same number is never taken.
// <pasteboard> is for trying the script without touching the clipboard: the
// name of another pasteboard, or "none".
//
// Prints one line: "<columns> <rows> <cells>", the cells as the Raster wants
// them (base64 of little-endian u32 triplets: glyph, foreground, background).
// Prints "none" where there is no picture.
//
// How a cell is drawn is told at the top of thumb.ps1; the two draw alike.
// Only the shape of a cell differs: in Apple Terminal it is about twice as
// tall as it is wide.
ObjC.import('AppKit')
ObjC.bindFunction('getuid', ['unsigned int', []])

const MAX_COLUMNS = 44
const MAX_ROWS = 9
const CELL_WIDE = 10
const CELL_HIGH = 20
const KEPT_MS = 12 * 3600 * 1000

/** Each glyph with the pixels it covers, of a cell 4 wide and 8 tall. */
function shapesOf() {
  const shapes = []
  const add = (glyph, covers) => {
    let mask = 0
    for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) if (covers(x, y)) mask |= 1 << (y * 4 + x)
    shapes.push({ glyph, mask: mask >>> 0 })
  }
  // Quarter blocks: upper left 1, upper right 2, lower left 4, lower right 8.
  const quarters = [0x20, 0x2598, 0x259d, 0x2580, 0x2596, 0x258c, 0x259e, 0x259b, 0x2597, 0x259a, 0x2590, 0x259c, 0x2584, 0x2599, 0x259f, 0x2588]
  quarters.forEach((glyph, set) => add(glyph, (x, y) => (set & (1 << ((y < 4 ? 0 : 2) + (x < 2 ? 0 : 1)))) !== 0))
  // Bars from the bottom, one to seven eighths high.
  for (let high = 1; high <= 7; high++) add(0x2580 + high, (x, y) => y >= 8 - high)
  // Bars from the left, a quarter and three quarters wide.
  add(0x258e, x => x < 1)
  add(0x258a, x => x < 3)
  // The top eighth, and a heavy line across and down the middle.
  add(0x2594, (x, y) => y < 1)
  add(0x2501, (x, y) => y === 3 || y === 4)
  add(0x2503, x => x === 1 || x === 2)

  return shapes
}

function bitsOf(value) {
  let count = 0
  for (let left = value >>> 0; left !== 0; left = (left & (left - 1)) >>> 0) count++

  return count
}

/** The bytes of the cells for `pixels` (r, g, b of each, row by row). */
function cellsOf(pixels, columns, rows) {
  const shapes = shapesOf()
  const wide = columns * 4
  let darkest = 255
  let brightest = 0
  for (const value of pixels) {
    if (value < darkest) darkest = value
    if (value > brightest) brightest = value
  }
  // Made small, a picture goes flat: its tones are spread out again, from its
  // darkest to its brightest, up to three times as far apart.
  const gain = brightest - darkest > 8 ? Math.min(3, 255 / (brightest - darkest)) : 1
  const toned = gain > 1.05 ? pixels.map(value => Math.max(0, Math.min(255, Math.trunc((value - darkest) * gain)))) : pixels
  const bytes = []
  const put = value => bytes.push(value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255)
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < columns; cx++) {
      const cell = []
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 4; x++) {
          const at = ((cy * 8 + y) * wide + cx * 4 + x) * 3
          cell.push([toned[at], toned[at + 1], toned[at + 2]])
        }
      }
      const light = cell.map(([r, g, b]) => r * 3 + g * 6 + b)
      const low = Math.min(...light)
      const high = Math.max(...light)
      // Pixels much alike are one color: no glyph, the background alone.
      let best = shapes[0]
      if (high - low > 200) {
        const mid = Math.floor((low + high) / 2)
        let bright = 0
        light.forEach((value, at) => {
          if (value > mid) bright |= 1 << at
        })
        let nearest = 99
        for (const shape of shapes) {
          const off = bitsOf(bright ^ shape.mask)
          // As near with its shape over the dark pixels: 32 - off.
          const miss = Math.min(off, 32 - off)
          if (miss < nearest) {
            nearest = miss
            best = shape
          }
        }
      }
      const colorOf = isCovered => {
        const part = cell.filter((_, at) => ((best.mask >>> at) & 1) === (isCovered ? 1 : 0))
        if (part.length === 0) return undefined
        const mean = nth => Math.floor(part.reduce((sum, one) => sum + one[nth], 0) / part.length)

        return (mean(0) << 16) | (mean(1) << 8) | mean(2)
      }
      const fore = colorOf(true)
      const back = colorOf(false)
      put(best.glyph)
      put(fore ?? back)
      put(back ?? fore)
    }
  }

  return bytes
}

/** The newest file Claude Code kept for this image in this session. */
function keptFile(number, session) {
  if (!/^[\w-]+$/.test(session)) return undefined
  const files = $.NSFileManager.defaultManager
  const named = path => ObjC.deepUnwrap(files.contentsOfDirectoryAtPathError(path, null)) ?? []
  const temp = ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey('CLAUDE_CODE_TMPDIR')) || '/tmp'
  const root = `${temp}/claude-${$.getuid()}`
  let newest
  for (const project of named(root)) {
    const folder = `${root}/${project}/${session}/images`
    for (const name of named(folder)) {
      if (name.replace(/\.[^.]*$/, '') !== String(number)) continue
      const path = `${folder}/${name}`
      const facts = files.attributesOfItemAtPathError(path, null)
      if (facts.isNil()) continue
      const at = ObjC.unwrap(facts.objectForKey('NSFileModificationDate')).getTime()
      if (Date.now() - at < KEPT_MS && (newest === undefined || at > newest.at)) newest = { path, at }
    }
  }

  return newest?.path
}

function pictureOf(data) {
  if (data.isNil()) return undefined
  const picture = $.NSBitmapImageRep.imageRepWithData(data)

  return picture.isNil() || picture.pixelsWide < 1 || picture.pixelsHigh < 1 ? undefined : picture
}

function pastedPicture(name) {
  if (name === 'none') return undefined
  const board = name === undefined ? $.NSPasteboard.generalPasteboard : $.NSPasteboard.pasteboardWithName(name)

  return pictureOf(board.dataForType('public.png')) ?? pictureOf(board.dataForType('public.tiff'))
}

/** The picture drawn `wide` x `high` over black: r, g, b of each pixel. */
function pixelsOf(picture, wide, high) {
  const small = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, wide, high, 8, 4, true, false, $.NSDeviceRGBColorSpace, wide * 4, 32,
  )
  const context = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(small)
  $.NSGraphicsContext.saveGraphicsState
  $.NSGraphicsContext.setCurrentContext(context)
  context.imageInterpolation = $.NSImageInterpolationHigh
  const all = $.NSMakeRect(0, 0, wide, high)
  $.NSColor.blackColor.set
  $.NSRectFill(all)
  picture.drawInRect(all)
  context.flushGraphics
  $.NSGraphicsContext.restoreGraphicsState
  // Read back as a bitmap file kept in memory: the pixels' own address is not
  // readable from here (osascript crashes on it).
  const file = bytesOf(ObjC.unwrap(small.representationUsingTypeProperties($.NSBitmapImageFileTypeBMP, $.NSDictionary.dictionary).base64EncodedStringWithOptions(0)))
  const number = at => file[at] | (file[at + 1] << 8) | (file[at + 2] << 16) | (file[at + 3] << 24)
  const start = number(10)
  // A height below zero: the rows run from the top down.
  const isTopDown = number(22) < 0
  const step = (number(28) & 0xffff) / 8
  const stride = Math.ceil((wide * step) / 4) * 4
  const pixels = []
  for (let y = 0; y < high; y++) {
    const row = start + (isTopDown ? y : high - 1 - y) * stride
    for (let x = 0; x < wide; x++) pixels.push(file[row + x * step + 2], file[row + x * step + 1], file[row + x * step])
  }

  return pixels
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function bytesOf(base64) {
  const bytes = []
  let held = 0
  let bits = 0
  for (const letter of base64) {
    const value = LETTERS.indexOf(letter)
    if (value < 0) break
    held = ((held << 6) | value) & 0xffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes.push((held >> bits) & 255)
    }
  }

  return bytes
}

function base64Of(bytes) {
  let text = ''
  // Whole triplets always: a cell is 12 bytes.
  for (let at = 0; at < bytes.length; at += 3) {
    const three = (bytes[at] << 16) | (bytes[at + 1] << 8) | bytes[at + 2]
    text += LETTERS[three >> 18] + LETTERS[(three >> 12) & 63] + LETTERS[(three >> 6) & 63] + LETTERS[three & 63]
  }

  return text
}

function run(argv) {
  try {
    const path = keptFile(Number(argv[0]), argv[1] ?? '')
    const picture = (path === undefined ? undefined : pictureOf($.NSData.dataWithContentsOfFile(path))) ?? pastedPicture(argv[2])
    if (picture === undefined) return 'none'
    // The picture keeps its shape.
    const scale = Math.min((MAX_COLUMNS * CELL_WIDE) / picture.pixelsWide, (MAX_ROWS * CELL_HIGH) / picture.pixelsHigh)
    const columns = Math.max(2, Math.min(MAX_COLUMNS, Math.round((picture.pixelsWide * scale) / CELL_WIDE)))
    const rows = Math.max(1, Math.min(MAX_ROWS, Math.round((picture.pixelsHigh * scale) / CELL_HIGH)))

    return `${columns} ${rows} ${base64Of(cellsOf(pixelsOf(picture, columns * 4, rows * 8), columns, rows))}`
  } catch {
    return 'none'
  }
}
