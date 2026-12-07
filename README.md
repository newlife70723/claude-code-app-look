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

- **Bubbles on the right:** what you typed is a bubble on the right side, up to 14 lines of it.
- **Clean replies:** a reply is plain text at a reading width, with no bullet in front. A list is laid out as entries (a mark in its own column, the text beside it), and a table gets the whole width. Text the model wrote before going on to call a tool is drawn dim, as a working note.
- **Quiet tool rows:** a tool call is one line: a mark, a verb, and what it worked on (`Read cart.ts`, `Ran the tests`). The output of calls that only look things up (Read, Grep, Glob, WebFetch, WebSearch, Skill, ToolSearch, MCP tools) is folded away; a shell command keeps its last three lines; an error is never folded.
- **A new message rises to the top:** when you send a message, it moves to the top of the window and the reply grows under it, as in the app. Fullscreen terminal only.
- **Picture thumbnails:** a picture pasted into the prompt shows small above it until it is sent or taken out; a click on its `[Image #N]` label hides it or shows it again. `scripts/thumb.ps1` turns the picture into terminal cells. Windows only.

`ctrl+o` still shows everything in full: every row drawn expanded is the engine's own.

This is an unofficial mod, not made or supported by Anthropic.

## Install

The repository is not on GitHub yet, so install it from a local copy: put this folder at `~/.claude/skills/app-look` (the files `.claude-plugin/plugin.json`, `hooks/`, `scripts/`, `tests/`), then start Claude Code again. Mods there load only when Claude starts.

Once it is published:

```
claude plugin install app-look --marketplace newlife70723/claude-code-app-look
```

## Test

From the folder above this one:

```
claude plugin test claude-code-app-look
claude plugin validate claude-code-app-look
```

To type-check, load the plugin-authoring skill once (it writes this build's `claude-code.d.ts`), then run `tsc --noEmit` with a tsconfig that includes that file, `hooks/` and `tests/`. The `tsconfig.json` here expects the generated types in `.claude-plugin/types/`, which git ignores.

## What it needs

- Claude Code with mods (function-hooks plugins), in a terminal.
- For the thumbnails: Windows (PowerShell with System.Drawing). The prompt's draft is looked at every 0.7 seconds for a pasted picture; PowerShell runs only when one is found.
- For the rise to the top: the fullscreen terminal view. What came of each try is written to `~/.claude/app-look-log.txt` (the last 12,000 characters are kept).

It calls no model and adds nothing to the conversation, so it uses no tokens.
