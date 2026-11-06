import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { TouchedNote, ToolChanges } from '../types'

const PANE = 'obsidian-notes'
const TITLE = 'Obsidian'

const notes = atom({ plugin: 'open-in-obsidian', key: 'notes' } as const, [], {
  shape: 'notes-2',
})

// Vault notes each other tool call (Bash, MCP tools, subagents) created or changed, by tool_use_id.
const changes = atom({ plugin: 'open-in-obsidian', key: 'changes' } as const, {}, {
  shape: 'changes-1',
})

// Tools that never write vault notes, or that the Write/Edit hooks already cover: no scan after them.
const SKIP = new Set([
  'Write', 'Edit', 'Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'ToolSearch',
  'AskUserQuestion', 'Skill', 'ReadNotifications', 'TodoWrite', 'EnterPlanMode', 'ExitPlanMode',
])
const SKIP_PREFIXES = ['mcp__ccd_', 'mcp__Claude_Browser__', 'mcp__visualize__']

// The folders a vault scan never enters.
const PRUNED = ['.obsidian', '.trash', '.git', 'node_modules']

// The vaults Obsidian knows about, from its own registry; read once per load.
let registered: Promise<string[]> | undefined
function registeredVaults($: EngineInterface): Promise<string[]> {
  registered ??= (async () => {
    const home = await $.env.get('HOME')
    if (home === undefined) return []
    const text = await $.fs.read(`${home}/Library/Application Support/obsidian/obsidian.json`)
    const { vaults } = JSON.parse(text) as { vaults?: Record<string, { path?: string }> }
    const paths = Object.values(vaults ?? {}).flatMap(v => (typeof v.path === 'string' ? [v.path] : []))
    const present = await Promise.all(paths.map(path => $.fs.exists(`${path}/.obsidian`)))
    return paths.filter((_, i) => present[i])
  })().catch(() => [])
  return registered
}

// The notes in a vault created, changed or moved since `since` (ms). `find` narrows to the last
// few seconds by mtime or ctime (a `mv` keeps the mtime but sets the ctime), and `stat` gives the
// sub-second times the cut is made on. All count as edited: `sed -i` writes a new file, so a
// birth time cannot tell a new note from a changed one.
async function changedSince($: EngineInterface, vaultRoot: string, since: number): Promise<TouchedNote[]> {
  const seconds = Math.ceil((Date.now() - since) / 1000) + 1
  const pruned = PRUNED.flatMap((name, i) => (i === 0 ? ['-name', name] : ['-o', '-name', name]))
  const { stdout } = await $.process.run([
    'find', vaultRoot, '(', ...pruned, ')', '-prune', '-o', '-type', 'f', '-name', '*.md',
    '(', '-mtime', `-${seconds}s`, '-o', '-ctime', `-${seconds}s`, ')',
    '-exec', 'stat', '-f', '%Fm %Fc %N', '{}', '+',
  ])
  const found: TouchedNote[] = []
  for (const line of stdout.split('\n')) {
    const match = /^(\S+) (\S+) (\/.+\.md)$/.exec(line)
    if (match === null) continue
    if (Math.max(Number(match[1]), Number(match[2])) * 1000 < since) continue
    found.push({ file: match[3], vaultRoot, action: 'edited', at: Date.now() })
  }
  return found
}

// The vault that holds a markdown file: the nearest folder above it with an .obsidian folder.
// Notes inside .obsidian itself, and files outside any vault, have none.
async function findVault($: EngineInterface, filePath: string): Promise<string | undefined> {
  if (!filePath.startsWith('/') || !filePath.endsWith('.md') || filePath.includes('/.obsidian/')) return undefined
  let dir = filePath.slice(0, filePath.lastIndexOf('/'))
  while (dir.length > 0) {
    if (await $.fs.exists(`${dir}/.obsidian`)) return dir
    dir = dir.slice(0, dir.lastIndexOf('/'))
  }
  return undefined
}

// Obsidian names a vault after its folder.
function obsidianUri(vaultRoot: string, filePath: string): string {
  const vault = vaultRoot.slice(vaultRoot.lastIndexOf('/') + 1)
  const file = filePath.slice(vaultRoot.length + 1).replace(/\.md$/, '')
  return `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file)}`
}

function noteName(filePath: string): string {
  return filePath.slice(filePath.lastIndexOf('/') + 1).replace(/\.md$/, '')
}

// Newest first, one row per note; a note created earlier this session stays 'created'.
function remember(list: TouchedNote[], note: TouchedNote): TouchedNote[] {
  const prior = list.find(n => n.file === note.file)
  const row = prior?.action === 'created' ? { ...note, action: 'created' as const } : note
  return [row, ...list.filter(n => n.file !== note.file)].slice(0, 50)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'obsidian',
      description: 'List the Obsidian notes Claude touched this session',
    })
    return next(e)
  })

  on('command.run', { command: 'obsidian' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'Obsidian panel opened.' }
  })

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError === true) return ran
    try {
      const vaultRoot = await findVault($, e.file_path)
      if (vaultRoot !== undefined) {
        const note: TouchedNote = { file: e.file_path, vaultRoot, action: 'created', at: Date.now() }
        await update($, notes, list => remember(list, note))
      }
    } catch {
      // The list is a convenience; never let it fail the write itself.
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError === true) return ran
    try {
      const vaultRoot = await findVault($, e.file_path)
      if (vaultRoot !== undefined) {
        const note: TouchedNote = { file: e.file_path, vaultRoot, action: 'edited', at: Date.now() }
        await update($, notes, list => remember(list, note))
      }
    } catch {
      // The list is a convenience; never let it fail the edit itself.
    }
    return ran
  }).catch(($, e, next) => next(e))

  // Any other tool that can write files: scan the vaults for notes changed while it ran.
  on('tool.call', async ($, e, next) => {
    if (SKIP.has(e.tool) || SKIP_PREFIXES.some(prefix => e.tool.startsWith(prefix))) return next(e)
    const since = Date.now()
    const ran = await next(e)
    if (ran.deny !== undefined) return ran
    try {
      const known = (await read($, notes)).map(n => n.vaultRoot)
      const vaults = [...new Set([...(await registeredVaults($)), ...known])]
      const found = (await Promise.all(vaults.map(v => changedSince($, v, since)))).flat()
      // One button per note, however many times the call touched it.
      const touched = [...new Map(found.map(n => [n.file, n])).values()]
      if (touched.length > 0) {
        await update($, changes, all => {
          const kept = Object.entries(all).slice(-199)
          return { ...Object.fromEntries(kept), [e.tool_use_id]: touched }
        })
        await update($, notes, list => touched.reduce(remember, list))
        $.ui.log(`${e.tool} changed ${touched.map(n => n.file).join(', ')}`, { to: 'debug' })
      }
    } catch (error) {
      // The buttons are a convenience; never let a scan fail the call itself.
      $.ui.log(`vault scan after ${e.tool} failed: ${String(error)}`, { to: 'debug' })
    }
    return ran
  }).catch(($, e, next) => next(e))

  // Inline: an "Open in Obsidian" button under each finished row that created or changed a vault note.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const own = await next(e)
    const { tool, tool_use_id, input, isRunning, isErrored } = e.props
    if (isRunning) return own

    let touched: ToolChanges = []
    if (tool === 'Write' || tool === 'Edit') {
      const filePath = (input as { file_path?: unknown } | null)?.file_path
      if (isErrored || typeof filePath !== 'string') return own
      const vaultRoot = await findVault($, filePath)
      if (vaultRoot !== undefined) touched = [{ file: filePath, vaultRoot }]
    } else {
      touched = (await read($, changes))[tool_use_id] ?? []
    }
    if (touched.length === 0) return own

    const { Box, Button } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {own}
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          {touched.map(({ file, vaultRoot }) => (
            <Button
              key={`open-${e.requestId}-${file}`}
              label={touched.length === 1 ? 'Open in Obsidian' : `Open ${noteName(file)} in Obsidian`}
              variant="secondary"
              onPress={() => {
                void $.process.run(['open', obsidianUri(vaultRoot, file)])
              }}
            />
          ))}
        </Box>
      </Box>
    )
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, notes)

    return (
      <Box flexDirection="column" gap={1}>
        {list.length === 0 && <Text dimColor>No vault notes touched yet.</Text>}
        {list.map(note => (
          <Box flexDirection="column">
            <Button
              key={note.file}
              label={noteName(note.file)}
              onPress={() => {
                void $.process.run(['open', obsidianUri(note.vaultRoot, note.file)])
              }}
            />
            <Text dimColor>
              {note.action} · {note.file.slice(note.vaultRoot.length + 1)}
            </Text>
          </Box>
        ))}
      </Box>
    )
  })
}
