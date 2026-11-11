import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { TouchedNote, ToolChanges } from '../types'

const PANE = 'obsidian-notes'
const TITLE = 'Obsidian'

const notes = atom({ plugin: 'open-in-obsidian', key: 'notes' } as const, [], {
  shape: 'notes-2',
})

// Vault notes each tool call other than Write/Edit (Bash, MCP tools, Agent) created or changed, by tool_use_id.
const changes = atom({ plugin: 'open-in-obsidian', key: 'changes' } as const, {}, {
  shape: 'changes-1',
})

// The notes changed since the person's last message: the band above the prompt draws a button for each.
const latest = atom({ plugin: 'open-in-obsidian', key: 'latest' } as const, [], {
  shape: 'latest-1',
})

// Tools that never write vault notes: no scan after them. A subagent's notes are its own calls'.
const SKIP = new Set([
  'Write', 'Edit', 'Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'ToolSearch',
  'AskUserQuestion', 'Skill', 'ReadNotifications', 'TodoWrite', 'EnterPlanMode', 'ExitPlanMode',
  'Agent', 'Task',
])
const SKIP_PREFIXES = ['mcp__ccd_', 'mcp__Claude_Browser__', 'mcp__visualize__']

// A call that can write notes: when it ran (no `until` while it runs, or runs in the background),
// what it was asked, the rows its notes go under, and the notes credited to it.
type Call = { since: number; until?: number; input: string; rows: string[]; claimed: Set<string> }

// The calls of the last ten minutes, by tool_use_id: what tells parallel calls' notes apart.
const calls = new Map<string, Call>()
// Background commands by task id, until their completion notice.
const background = new Map<string, Call>()
// Each subagent's rows: its own Agent call's and those of the agents above it, by agentId.
const agentRows = new Map<string, string[]>()

function rowsOf(agentId: string | undefined): string[] {
  return agentId === undefined ? [] : (agentRows.get(agentId) ?? [])
}

function startCall(id: string, input: unknown, rows: string[]): Call {
  const now = Date.now()
  for (const [old, c] of calls) if (c.until !== undefined && c.until < now - 600_000) calls.delete(old)
  const call: Call = { since: now, input: JSON.stringify(input), rows, claimed: new Set() }
  calls.set(id, call)
  return call
}

function names(call: Call, file: string): boolean {
  return call.input.includes(noteName(file))
}

// The notes a call made, of those changed while it ran. A note a call running at the same time
// names, or was already credited with, is that call's, unless this call names it too.
function ownedBy(call: Call, found: TouchedNote[]): TouchedNote[] {
  const end = call.until ?? Date.now()
  const others = [...calls.values()].filter(
    c => c !== call && c.since <= end && (c.until ?? Infinity) >= call.since,
  )
  return found.filter(n => names(call, n.file) || !others.some(c => names(c, n.file) || c.claimed.has(n.file)))
}

// Credits notes to a call: a button under each of its rows, and a line in the /obsidian list.
async function credit($: EngineInterface, call: Call, touched: TouchedNote[]): Promise<void> {
  if (touched.length === 0) return
  for (const n of touched) call.claimed.add(n.file)
  if (call.rows.length > 0) {
    await update($, changes, all => {
      const next = { ...all }
      for (const row of call.rows) {
        const merged = [...(next[row] ?? []), ...touched.map(({ file, vaultRoot }) => ({ file, vaultRoot }))]
        delete next[row]
        next[row] = [...new Map(merged.map(n => [n.file, n])).values()]
      }
      return Object.fromEntries(Object.entries(next).slice(-200))
    })
  }
  await update($, notes, list => touched.reduce(remember, list))
  await update($, latest, list => {
    const merged = [...list, ...touched.map(({ file, vaultRoot }) => ({ file, vaultRoot }))]
    return [...new Map(merged.map(n => [n.file, n])).values()]
  })
  $.ui.log(`credited ${touched.map(n => n.file).join(', ')} to ${call.rows.join(', ')}`, { to: 'debug' })
}

// Every vault note changed since `since`, once each.
async function scan($: EngineInterface, since: number): Promise<TouchedNote[]> {
  const known = (await read($, notes)).map(n => n.vaultRoot)
  const vaults = [...new Set([...(await registeredVaults($)), ...known])]
  const found = (await Promise.all(vaults.map(v => changedSince($, v, since)))).flat()
  return [...new Map(found.map(n => [n.file, n])).values()]
}

// A background command's completion notice names its task id: credit what it changed meanwhile.
async function settleBackground($: EngineInterface, text: string): Promise<void> {
  for (const [taskId, call] of background) {
    if (!text.includes(taskId)) continue
    background.delete(taskId)
    call.until = Date.now()
    await credit($, call, ownedBy(call, await scan($, call.since)))
  }
}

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

  // Write and Edit name their note: its row draws the button from the input. A subagent's call
  // also credits the note to the Agent rows above it.
  for (const tool of ['Write', 'Edit'] as const) {
    on('tool.call', { tool }, async ($, e, next) => {
      const call = startCall(e.tool_use_id, e, rowsOf(e.agentId))
      const ran = await next(e)
      call.until = Date.now()
      if (ran.deny !== undefined || ran.isError === true) return ran
      try {
        const vaultRoot = await findVault($, e.file_path)
        if (vaultRoot !== undefined) {
          const action = tool === 'Write' ? 'created' : 'edited'
          await credit($, call, [{ file: e.file_path, vaultRoot, action, at: Date.now() }])
        }
      } catch {
        // The list is a convenience; never let it fail the write itself.
      }
      return ran
    }).catch(($, e, next) => next(e))
  }

  // Any other tool that can write files: scan the vaults for notes changed while it ran.
  on('tool.call', async ($, e, next) => {
    if (SKIP.has(e.tool) || SKIP_PREFIXES.some(prefix => e.tool.startsWith(prefix))) return next(e)
    const call = startCall(e.tool_use_id, e, [e.tool_use_id, ...rowsOf(e.agentId)])
    const ran = await next(e)
    if (ran.deny !== undefined) {
      call.until = Date.now()
      return ran
    }
    try {
      // A background command (run that way, or sent there with Ctrl+B) keeps running: it stays
      // open, and its completion notice credits the rest.
      const taskId = (ran.result as { backgroundTaskId?: unknown } | undefined)?.backgroundTaskId
      if (typeof taskId === 'string') background.set(taskId, call)
      else call.until = Date.now()
      await credit($, call, ownedBy(call, await scan($, call.since)))
    } catch (error) {
      // The buttons are a convenience; never let a scan fail the call itself.
      $.ui.log(`vault scan after ${e.tool} failed: ${String(error)}`, { to: 'debug' })
    }
    return ran
  }).catch(($, e, next) => next(e))

  // A subagent's notes go under the Agent call that started it, background or not.
  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    if ('agentId' in spawned && typeof spawned.agentId === 'string' && e.tool_use_id !== '') {
      agentRows.set(spawned.agentId, [e.tool_use_id, ...rowsOf(e.parentAgentId)])
    }
    return spawned
  }).catch(($, e, next) => next(e))

  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'task-notification') {
      if (background.size > 0) await settleBackground($, e.text).catch(() => undefined)
    } else {
      // A new message from the person: the band starts over for the turn it begins.
      await update($, latest, () => [])
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    if (background.size > 0) await settleBackground($, e.text).catch(() => undefined)
    return next(e)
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

  // At the bottom of the conversation: once the turn ends, a button for each note it changed.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || e.props.isWorking) return next(e)
    const list = await read($, latest)
    if (list.length === 0) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="row" flexWrap="wrap" gap={1} alignItems="center">
        <Text dimColor>{list.length === 1 ? 'Note changed:' : 'Notes changed:'}</Text>
        {list.map(({ file, vaultRoot }) => (
          <Button
            key={`latest-${file}`}
            label={`Open ${noteName(file)} in Obsidian`}
            variant="secondary"
            onPress={() => {
              void $.process.run(['open', obsidianUri(vaultRoot, file)])
            }}
          />
        ))}
        <Button key="latest-dismiss" label="Dismiss" variant="secondary" onPress={() => update($, latest, () => [])} />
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
