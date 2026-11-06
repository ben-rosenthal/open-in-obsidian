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
