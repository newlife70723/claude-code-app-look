# A small picture of a pasted image, as cells for the mod's Raster element.
#
# -Number is the image's number in the prompt ("[Image #19]" is 19). The
# picture is taken from the file Claude Code kept for it (the newest
# images\<number>.png under %TEMP%\claude, written in the last twelve hours),
# or, where there is none yet, from the clipboard, which still holds an image
# just pasted.
#
# Prints one line: "<columns> <rows> <cells>", the cells as the Raster wants
# them (base64 of little-endian u32 triplets: glyph, foreground, background).
# Prints "none" where there is no picture.
#
# How a cell is drawn. The picture is made 4 pixels wide and 8 tall for every
# cell. A cell has one glyph and two colors, so its 32 pixels are split in
# two by brightness, and the block glyph whose shape lies nearest that split
# is taken (quarter blocks, the eighth-high and quarter-wide bars, a heavy
# line across or down), matched against the bright pixels or against the dark
# ones, whichever is nearer. The foreground is the average of the pixels the
# glyph covers, the background the average of the rest. So an edge inside a
# cell lands within an eighth of a row or a quarter of a column of where it
# is, and a thin line of text stays a thin line.
#
# ASCII only on purpose: Windows PowerShell 5.1 reads a script without a BOM
# in the ANSI code page.
param([int]$Number = 0, [int]$MaxColumns = 44, [int]$MaxRows = 9, [string]$From = 'auto')

$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Drawing
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;

public static class PastedThumb {
    static readonly List<int> Glyphs = new List<int>();
    static readonly List<uint> Masks = new List<uint>();

    static void Add(int glyph, Func<int, int, bool> covers) {
        uint mask = 0;
        for (int y = 0; y < 8; y++) for (int x = 0; x < 4; x++) if (covers(x, y)) mask |= 1u << (y * 4 + x);
        Glyphs.Add(glyph);
        Masks.Add(mask);
    }

    static PastedThumb() {
        // Quarter blocks: upper left 1, upper right 2, lower left 4, lower right 8.
        int[] quarters = { 0x20, 0x2598, 0x259D, 0x2580, 0x2596, 0x258C, 0x259E, 0x259B, 0x2597, 0x259A, 0x2590, 0x259C, 0x2584, 0x2599, 0x259F, 0x2588 };
        for (int q = 0; q < 16; q++) {
            int set = q;
            Add(quarters[q], (x, y) => (set & (1 << ((y < 4 ? 0 : 2) + (x < 2 ? 0 : 1)))) != 0);
        }
        // Bars from the bottom, one to seven eighths high.
        for (int n = 1; n <= 7; n++) { int high = n; Add(0x2580 + n, (x, y) => y >= 8 - high); }
        // Bars from the left, a quarter and three quarters wide.
        Add(0x258E, (x, y) => x < 1);
        Add(0x258A, (x, y) => x < 3);
        // The top eighth, and a heavy line across and down the middle.
        Add(0x2594, (x, y) => y < 1);
        Add(0x2501, (x, y) => y == 3 || y == 4);
        Add(0x2503, (x, y) => x == 1 || x == 2);
    }

    static int Bits(uint v) { int n = 0; while (v != 0) { v &= v - 1; n++; } return n; }

    public static string Cells(Bitmap small, int columns, int rows) {
        int w = columns * 4, h = rows * 8;
        int[] r = new int[w * h], g = new int[w * h], b = new int[w * h];
        int darkest = 255, brightest = 0;
        for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
            Color p = small.GetPixel(x, y);
            int i = y * w + x;
            r[i] = p.R; g[i] = p.G; b[i] = p.B;
            brightest = Math.Max(brightest, Math.Max(p.R, Math.Max(p.G, p.B)));
            darkest = Math.Min(darkest, Math.Min(p.R, Math.Min(p.G, p.B)));
        }
        // Made small, a picture goes flat: its tones are spread out again,
        // from its darkest to its brightest, up to three times as far apart.
        if (brightest - darkest > 8) {
            double gain = Math.Min(3.0, 255.0 / (brightest - darkest));
            if (gain > 1.05) for (int i = 0; i < r.Length; i++) {
                r[i] = Math.Max(0, Math.Min(255, (int)((r[i] - darkest) * gain)));
                g[i] = Math.Max(0, Math.Min(255, (int)((g[i] - darkest) * gain)));
                b[i] = Math.Max(0, Math.Min(255, (int)((b[i] - darkest) * gain)));
            }
        }
        byte[] cells = new byte[columns * rows * 12];
        int at = 0;
        int[] light = new int[32];
        for (int cy = 0; cy < rows; cy++) for (int cx = 0; cx < columns; cx++) {
            int low = int.MaxValue, high = int.MinValue;
            for (int y = 0; y < 8; y++) for (int x = 0; x < 4; x++) {
                int i = (cy * 8 + y) * w + cx * 4 + x;
                int l = r[i] * 3 + g[i] * 6 + b[i];
                light[y * 4 + x] = l;
                if (l < low) low = l;
                if (l > high) high = l;
            }
            // Pixels much alike are one color: no glyph, the background alone.
            int best = 0;
            if (high - low > 200) {
                int mid = (low + high) / 2;
                uint bright = 0;
                for (int k = 0; k < 32; k++) if (light[k] > mid) bright |= 1u << k;
                int nearest = 99;
                for (int k = 0; k < Masks.Count; k++) {
                    int off = Bits(bright ^ Masks[k]);
                    // As near with its shape over the dark pixels: 32 - off.
                    int miss = Math.Min(off, 32 - off);
                    if (miss < nearest) { nearest = miss; best = k; }
                }
            }
            uint shape = Masks[best];
            long fr = 0, fg = 0, fb = 0, fn = 0, br = 0, bg = 0, bb = 0, bn = 0;
            for (int y = 0; y < 8; y++) for (int x = 0; x < 4; x++) {
                int i = (cy * 8 + y) * w + cx * 4 + x;
                if ((shape & (1u << (y * 4 + x))) != 0) { fr += r[i]; fg += g[i]; fb += b[i]; fn++; }
                else { br += r[i]; bg += g[i]; bb += b[i]; bn++; }
            }
            uint fore = fn > 0 ? (uint)(((fr / fn) << 16) | ((fg / fn) << 8) | (fb / fn)) : 0;
            uint back = bn > 0 ? (uint)(((br / bn) << 16) | ((bg / bn) << 8) | (bb / bn)) : fore;
            if (fn == 0) fore = back;
            uint[] cell = { (uint)Glyphs[best], fore, back };
            foreach (uint value in cell) { BitConverter.GetBytes(value).CopyTo(cells, at); at += 4; }
        }
        return Convert.ToBase64String(cells);
    }
}
'@
  $image = $null
  if ($From -ne 'clipboard' -and $Number -gt 0) {
    $root = Join-Path $env:TEMP 'claude'
    $newest = Get-ChildItem -Path (Join-Path $root "*\*\images\$Number.*") -File -ErrorAction SilentlyContinue |
      Where-Object { $_.LastWriteTimeUtc -gt [datetime]::UtcNow.AddHours(-12) } |
      Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    if ($newest) {
      # Read through memory: the file stays free for Claude Code.
      $bytes = [System.IO.File]::ReadAllBytes($newest.FullName)
      $image = [System.Drawing.Image]::FromStream((New-Object System.IO.MemoryStream (, $bytes)))
    }
  }
  if ($null -eq $image -and $From -ne 'file') {
    # The clipboard needs a single-threaded apartment, which powershell.exe has.
    if ([System.Windows.Forms.Clipboard]::ContainsImage()) { $image = [System.Windows.Forms.Clipboard]::GetImage() }
  }
  if ($null -eq $image) { 'none'; exit 0 }

  # A cell is about 10 x 26 pixels on the screen: the picture keeps its shape.
  $scale = [Math]::Min($MaxColumns * 10 / $image.Width, $MaxRows * 26 / $image.Height)
  $columns = [Math]::Max(2, [Math]::Min($MaxColumns, [int][Math]::Round($image.Width * $scale / 10)))
  $rows = [Math]::Max(1, [Math]::Min($MaxRows, [int][Math]::Round($image.Height * $scale / 26)))
  $small = New-Object System.Drawing.Bitmap ($columns * 4), ($rows * 8), ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($small)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Black)
  $g.DrawImage($image, 0, 0, ($columns * 4), ($rows * 8))
  $g.Dispose()
  $image.Dispose()
  $cells = [PastedThumb]::Cells($small, $columns, $rows)
  $small.Dispose()
  "$columns $rows $cells"
} catch {
  'none'
}
