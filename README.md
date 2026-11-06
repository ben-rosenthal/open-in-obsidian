# Open in Obsidian

A Claude Code mod that puts an **Open in Obsidian** button under every edit Claude makes to a note in an Obsidian vault. Click it and the note opens in Obsidian.

It exists because the Claude desktop app doesn't open `obsidian://` links when you click them in chat. Claude can write the link, but nothing happens on click.

## What it does

- **Inline button:** when Claude creates or edits a markdown file inside an Obsidian vault, an **Open in Obsidian** button appears right under that step in the conversation. This works for its Write and Edit tools and for everything else that can change a file: shell commands (`sed -i`, scripts, `>` redirects, `mv`, `cp`, the Obsidian CLI), MCP tools, and subagents. A step that changed several notes gets one button per note.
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

Known gaps:

- A background shell command or background subagent returns before it finishes writing, so its changes get no button.
- If Obsidian Sync, or you in Obsidian, change a note while a tool is running, that note gets a button too.
- Two tools running at the same moment may each show the other's notes.

## Changelog

- **0.3.0:** buttons for notes changed by any tool, not just Write and Edit (shell commands, the Obsidian CLI, MCP tools, subagents), and the `/obsidian` panel lists them too.

## License

MIT
