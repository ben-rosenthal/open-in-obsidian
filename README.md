# Open in Obsidian

A Claude Code mod that puts an **Open in Obsidian** button under every edit Claude makes to a note in an Obsidian vault. Click it and the note opens in Obsidian.

It exists because the Claude desktop app doesn't open `obsidian://` links when you click them in chat. Claude can write the link, but nothing happens on click.

## What it does

- **Inline button:** when Claude creates or edits a markdown file inside an Obsidian vault, an **Open in Obsidian** button appears right under that step in the conversation. This works for its Write and Edit tools and for everything else that can change a file: shell commands (`sed -i`, scripts, `>` redirects, `mv`, `cp`, the Obsidian CLI), MCP tools, and subagents. A step that changed several notes gets one button per note.
- **End-of-turn band:** when Claude finishes a turn, the band just above the prompt shows an **Open … in Obsidian** button for every note changed since your last message, so you don't have to scroll back up to find them. It clears when you send your next message, or press **Dismiss**.
- **`/obsidian`:** opens a side panel listing every vault note Claude touched this session, newest first, each one a button.
- **No setup:** it finds the vault on its own by looking for the `.obsidian` folder above the edited file, so it works with any vault, or several.

Files outside a vault, non-markdown files, and anything in `.obsidian/`, `.trash/`, `.git/` or `node_modules/` are ignored.

## Requirements

- macOS (it opens notes with the macOS `open` command).
- Claude Code with mod (function hooks) support, in the Claude desktop app or a terminal.
- Obsidian installed, with the vault opened in it at least once.

## Install

In the Claude desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace**, enter `ben-rosenthal/open-in-obsidian`, then **Add plugin**.

At the prompt of a terminal Claude Code session:

```
/plugin install open-in-obsidian --marketplace ben-rosenthal/open-in-obsidian
```

Or from a shell:

```bash
claude plugin install open-in-obsidian --marketplace ben-rosenthal/open-in-obsidian
```

## How it works

When Claude edits a note, the mod finds the vault that holds it and builds Obsidian's own link, `obsidian://open?vault=<vault>&file=<path>`. Pressing the button runs `open` with that link, which hands it to Obsidian.

For tools other than Write and Edit, the mod can't tell from the command which files it touched, so it looks instead. It notes the time before the tool runs; afterwards it runs one `find` over each vault Obsidian knows about (from Obsidian's own vault list) for markdown files whose modified or changed time falls after that moment. Checking the changed time too catches `mv`, which keeps a file's modified time. On a vault of about 2,300 notes this takes under a tenth of a second. Read-only tools (Read, Grep, Glob, web search and the like) skip the check.

A few cases need more than that one check:

- **Background commands:** a command Claude runs in the background (or that you send there with Ctrl+B) keeps writing after its row finishes. The mod waits for its completion notice and then credits it with the notes changed since it started.
- **Subagents:** every note a subagent changes, by any tool, also gets a button under the Agent row that started it, including background subagents and subagents started by other subagents.
- **Tools running at the same moment:** each note goes to the call whose input names it (the note's file name). A note no call names goes to every call that could have made it.

What it still can't tell apart: a note that Obsidian Sync, or you in Obsidian, change while a tool is running gets a button too, unless another call names it. Nothing on the Mac records which program wrote a file without admin-level auditing, so the mod has no way to know.

## Changelog

- **0.4.0:** a band above the prompt with a button for each note changed since your last message.
- **0.3.0:** buttons for notes changed by any tool, not just Write and Edit (shell commands, the Obsidian CLI, MCP tools, subagents, background commands), each credited to the call that made it when several run at once, and the `/obsidian` panel lists them too.

## License

MIT
