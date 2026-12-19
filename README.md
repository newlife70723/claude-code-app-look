# Claude Code app look

Lays the Claude Code terminal conversation out the way the Claude Code app lays it.

```
                                        ╭───────────────────────────╮
                                        │ make the button green     │
                                        ╰───────────────────────────╯
  ● Read cart.ts
  ● Edited button.tsx

  The button is green now: the color comes from the theme's
  `success` key, so it follows dark mode too.

  Worked for 12s
```

(The drawing is a sketch, not a screenshot.)

- **Bubbles on the right:** what you typed is a bubble on the right side, up to 14 lines of it. It is a block of quiet ground with a row of it above and below the text, closed at the right by a bar of dispatch's blue as tall as the block; it ends where the rule above it ends, with an empty row between the two; the same in every terminal. A task's tag in front (`[<id>]`, with dispatch) is a chip in the task's colour, as in a reply, and `[Image #N]` is in the blue. The Markdown in it is drawn as in a rich reply, on the bubble's ground and line by line: `**bold**`, `` `code` ``, lists (from two entries on) and closed code blocks. Line breaks, spaces and empty lines stay, and what only looks like Markdown (a path with underscores, a glob, a lone `*` or `#`) is shown as typed. `/app-look rich off` shows all of it as typed.
- **Clean replies:** a reply is plain text at a reading width, with no bullet in front. A list is laid out as entries (a mark in its own column, the text beside it), and a table gets the whole width. Text the model wrote before going on to call a tool is drawn dim, as a working note.
- **Rich replies** (on by default; `/app-look rich off` draws replies plain as above, `/app-look rich on` again, kept in the store): a reply's Markdown drawn again block by block, as the look-probe drew it (`hooks/rich.tsx`): the tag line as a chip in the task's colour (a numbered one is still the reference button), headings with a colour bar (an action heading such as 你要做的 / Do: / NEXT in amber), tables framed with the header on a dark ground, `WARNING:` and `>` quotes with a bar (red for a warning), list marks in amber, inline code blue on the dark ground, code blocks between a line above and a line below, with nothing at the sides, so a selection over several rows holds the code alone (a long line is wrapped, never cut; so is a long table header). The task edge, the blank rows under the reply and the dim working notes stay app-look's. Load the probe no more (`--plugin-dir …look-probe`): with both, the probe draws over app-look.
- **Quiet tool rows:** a tool call is one line: a mark, a verb, and what it worked on (`Read cart.ts`, `Ran the tests`). The output of calls that only look things up (Read, Grep, Glob, WebFetch, WebSearch, Skill, ToolSearch, MCP tools) is folded away; a shell command keeps its last three lines; an error is never folded.
- **A new message rises to the top:** when you send a message, it moves to the top of the window and the reply grows under it, as in the app. Fullscreen terminal only. For this the mod keeps blank rows under the newest row, as many as the window has left below the message and the reply so far. Once any row of the turn is drawn out of view, the reply already reaches past the window: no blank rows until your next message (they do not come back when the row scrolls in again, so the view never shakes). Before, a row out of view kept a low early guess of its height, which left a block of blank rows under a long reply.
- **Task edges (with the dispatch mod):** in a [dispatch](https://github.com/newlife70723/claude-code-dispatch) manager session, the rows that belong to a task get a coloured edge on their left, one fixed colour per task, with the task's status light (amber needs you, green running, grey-blue blocked: waits for someone else, red failed or a stale running row, grey done) on the edge's first row. A reply is cut at its tag lines (`── [<id>] ──`); a part with no tag line carries on the task above it in the same reply, and text before any tag line has no edge. A message you start with `[<id>]` and an executor's report get the edge too. The light follows the task's status live; the edge colour never changes. A tag line that carries a reference number (`── [<id>] #41 ──`, or `── #41 ──` for text about no task; the numbers come from dispatch) is drawn exactly as written, in the theme's blue (`suggestion`), as a plain button (no URL, so it reads the same in any terminal): a click puts `[<id>][41] ` (or `[41] `) in front of your prompt, in place of a reference already there, keeping what you typed. dispatch decides which task, which colours and which numbers; app-look only draws them. Without dispatch, or in any other session, nothing changes.
- **Font check (Apple Terminal only):** some fonts (Andale Mono, Monaco, Courier) lack the glyphs app-look and dispatch draw their frames and blocks with; macOS takes them from another font, and the lines show seams. At the start of an interactive session app-look reads the font of this session's own window (found by its tty). Where glyphs are missing or smoothing is off it asks once, saying exactly what would change: the profile, the font, smoothing. It changes nothing without your yes, and never asks again. The change affects every Terminal window that uses the profile. `/app-look font` shows the state, `/app-look font menlo` sets Menlo-Regular (the size kept, smoothing on), `/app-look font restore` puts back what was there before app-look's first change. macOS may ask once whether the app may control Terminal (System Settings, Privacy & Security, Automation); a no there leaves everything as it was. Nothing is run in other terminals, on Windows or Linux, or in background and non-interactive sessions.
- **Picture thumbnails:** a picture pasted into the prompt shows small above it until it is sent or taken out; a click on its `[Image #N]` label hides it or shows it again. `scripts/thumb.ps1` (Windows) or `scripts/thumb.js` (macOS) turns the picture into terminal cells.

`ctrl+o` still shows everything in full: every row drawn expanded is the engine's own.

This is an unofficial mod, not made or supported by Anthropic.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install app-look --marketplace newlife70723/claude-code-app-look
```

Answer `y` to add the marketplace, then choose a scope (the user scope makes it load in every session).

From a shell:

```
claude plugin install app-look --marketplace newlife70723/claude-code-app-look
```

## Test

From the folder above this one:

```
claude plugin test claude-code-app-look
claude plugin validate claude-code-app-look
```

To type-check, load the plugin-authoring skill once (it writes this build's `claude-code.d.ts`), then run `tsc --noEmit` with a tsconfig that includes that file, `hooks/`, `types/` and `tests/`. `types/index.d.ts` declares the one value app-look reads from the dispatch mod (`dispatch.marks`); app-look itself keeps none. The `tsconfig.json` here expects the generated types in `.claude-plugin/types/`, which git ignores.

## What it needs

- Claude Code with mods (function-hooks plugins), in a terminal.
- For the thumbnails: Windows (PowerShell with System.Drawing) or macOS (its own `osascript`; nothing to install). The prompt's draft is looked at every 0.7 seconds for a pasted picture; the script runs only when one is named there. It reads the file Claude Code kept for the picture or, where there is none yet, the clipboard. On macOS it takes only this session's file, and stops after three tries that find no picture.
- For the rise to the top: the fullscreen terminal view. What came of each try is written to `~/.claude/app-look-log.txt` (the last 12,000 characters are kept).

On macOS everything above works, and looks the same as on Windows.

It calls no model and adds nothing to the conversation, so it uses no tokens.
