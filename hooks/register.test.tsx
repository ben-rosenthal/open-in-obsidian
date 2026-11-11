import { expect, test } from 'claude-code/testing'

const VAULT = '/Users/me/Vault'
const NOTE = `${VAULT}/Notes/Scratch note.md`

test('a Bash call that changed vault notes gets one button per note', async ($, on) => {
  // Nothing sits beneath the plugin: each hook here stands for the engine.
  let toolUseId = ''
  on('ui.log', () => ({ value: undefined }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine row</Text>
  })
  on('env.get', () => ({ value: '/Users/me' }))
  on('fs.read', () => ({ value: JSON.stringify({ vaults: { a: { path: VAULT } } }) }))
  on('fs.exists', () => ({ value: true }))
  on('process.run', (_, e) => {
    if (e.argv[0] !== 'find') return { value: { exitCode: 0, stdout: '', stderr: '' } }
    const later = (Date.now() + 5000) / 1000
    // The same note twice (as `find` never prints, but a scan of two vaults could) and a moved one.
    const stdout = [NOTE, NOTE, `${VAULT}/Notes/Moved.md`].map(f => `${later} ${later} ${f}`).join('\n')
    return { value: { exitCode: 0, stdout, stderr: '' } }
  })
  on('tool.call', (_, e) => {
    toolUseId = e.tool_use_id
    return { result: {} }
  })

  await $.tool.call({ tool: 'Bash', command: `sed -i '' 's/a/b/' '${NOTE}'` })

  const ui = await $.ui.mount({
    plugin: 'open-in-obsidian',
    component: 'ToolUse',
    requestId: toolUseId,
    surface: 'desktop',
    props: { tool_use_id: toolUseId, tool: 'Bash', input: {}, isRunning: false, isErrored: false, isInterrupted: false },
  })
  const buttons = await ui.findAll({ type: 'Button' })
  expect(buttons.map(b => b.props.label)).toEqual(['Open Scratch note in Obsidian', 'Open Moved in Obsidian'])
  await ui.unmount()
})

test('a read-only tool runs no scan', async ($, on) => {
  let scans = 0
  on('process.run', () => {
    scans += 1
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('tool.call', () => ({ result: {} }))

  await $.tool.call({ tool: 'Grep', pattern: 'x' })
  expect(scans).toBe(0)
})

// The engine beneath: Obsidian's registry names VAULT, and every scan reports `changed()`.
function engine(on: Parameters<Parameters<typeof test>[1]>[1], changed: () => string[]) {
  on('ui.log', () => ({ value: undefined }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine row</Text>
  })
  on('env.get', () => ({ value: '/Users/me' }))
  on('fs.read', () => ({ value: JSON.stringify({ vaults: { a: { path: VAULT } } }) }))
  on('fs.exists', () => ({ value: true }))
  on('process.run', () => {
    const later = (Date.now() + 5000) / 1000
    const stdout = changed().map(f => `${later} ${later} ${VAULT}/Notes/${f}.md`).join('\n')
    return { value: { exitCode: 0, stdout, stderr: '' } }
  })
}

async function labels($: Parameters<Parameters<typeof test>[1]>[0], id: string, tool = 'Bash') {
  const ui = await $.ui.mount({
    plugin: 'open-in-obsidian',
    component: 'ToolUse',
    requestId: id,
    surface: 'desktop',
    props: { tool_use_id: id, tool, input: {}, isRunning: false, isErrored: false, isInterrupted: false },
  })
  const found = (await ui.findAll({ type: 'Button' })).map(b => b.props.label)
  await ui.unmount()
  return found
}

test('two calls running at once each get the note they name', async ($, on) => {
  engine(on, () => ['Alpha', 'Beta'])
  const ids: Record<string, string> = {}
  on('tool.call', async (_, e) => {
    ids[String(e.command)] = e.tool_use_id
    await new Promise(r => setTimeout(r, 20))
    return { result: {} }
  })

  await Promise.all([
    $.tool.call({ tool: 'Bash', command: "sed -i '' s/a/b/ Notes/Alpha.md" }),
    $.tool.call({ tool: 'Bash', command: "sed -i '' s/a/b/ Notes/Beta.md" }),
  ])

  expect(await labels($, ids["sed -i '' s/a/b/ Notes/Alpha.md"]!)).toEqual(['Open in Obsidian'])
  expect(await labels($, ids["sed -i '' s/a/b/ Notes/Beta.md"]!)).toEqual(['Open in Obsidian'])
})

test('a background command gets its notes when its completion notice arrives', async ($, on) => {
  let changed: string[] = []
  engine(on, () => changed)
  let id = ''
  on('tool.call', (_, e) => {
    id = e.tool_use_id
    return { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg42' } }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))

  await $.tool.call({ tool: 'Bash', command: 'python3 build_notes.py', run_in_background: true })
  expect(await labels($, id)).toEqual([])

  changed = ['Built']
  await $.turn.start({ text: '<task-notification><task-id>bg42</task-id> completed</task-notification>', turnId: 't1' })
  expect(await labels($, id)).toEqual(['Open in Obsidian'])
})

test("a subagent's notes go under its Agent row, a Write's included", async ($, on) => {
  engine(on, () => ['From bash'])
  let agentRow = ''
  on('agent.spawn', (_, e) => {
    agentRow = e.tool_use_id
    return { model: 'test', agentId: 'agent-1' }
  })
  on('tool.call', () => ({ result: {} }))

  await $.agent.spawn({ prompt: 'tidy notes' })
  expect(agentRow).not.toBe('')
  await $.tool.call({ tool: 'Bash', command: 'python3 tidy.py', agentId: 'agent-1' })
  await $.tool.call({ tool: 'Write', file_path: `${VAULT}/Notes/Written.md`, content: 'x', agentId: 'agent-1' })

  expect(await labels($, agentRow, 'Agent')).toEqual(['Open From bash in Obsidian', 'Open Written in Obsidian'])
})

async function bandLabels($: Parameters<Parameters<typeof test>[1]>[0], isWorking = false) {
  const ui = await $.ui.mount({
    plugin: 'open-in-obsidian',
    component: 'AbovePrompt',
    surface: 'desktop',
    props: { hasSurvey: false, isCollapsed: false, isWorking, maxRows: 20 },
  })
  const found = (await ui.findAll({ type: 'Button' })).map(b => b.props.label)
  await ui.unmount()
  return found
}

test('the band above the prompt lists the notes changed since the last message', async ($, on) => {
  engine(on, () => ['From bash'])
  on('tool.call', () => ({ result: {} }))
  on('prompt.submit', (_, e) => ({ text: e.text }))

  await $.tool.call({ tool: 'Bash', command: 'python3 tidy.py' })
  await $.tool.call({ tool: 'Write', file_path: `${VAULT}/Notes/Written.md`, content: 'x' })

  expect(await bandLabels($, true)).toEqual([])
  expect(await bandLabels($)).toEqual(['Open From bash in Obsidian', 'Open Written in Obsidian', 'Dismiss'])

  await $.prompt.submit({ text: 'next question', origin: { kind: 'composer' } })
  expect(await bandLabels($)).toEqual([])
})
