export type TouchedNote = {
  /** Absolute path of the note. */
  file: string
  /** Absolute path of the vault folder that holds it. */
  vaultRoot: string
  action: 'created' | 'edited'
  at: number
}

/** The vault notes one tool call created or changed. */
export type ToolChanges = Pick<TouchedNote, 'file' | 'vaultRoot'>[]

declare module 'claude-code' {
  interface PluginState {
    'open-in-obsidian': {
      notes: Shaped<TouchedNote[]>
      /** By tool_use_id, for the calls other than Write/Edit. */
      changes: Shaped<Record<string, ToolChanges>>
      /** The notes changed since the person's last message, for the band above the prompt. */
      latest: Shaped<ToolChanges>
    }
  }
}
