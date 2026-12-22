// The newest session log on this machine, which is usually the one the agent asking is in.
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const SOURCES = ['claude', 'codex'] as const
export type Source = (typeof SOURCES)[number]

const entries = (dir: string, recursive = false) =>
  readdir(dir, { withFileTypes: true, recursive }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EACCES') return []
    throw error
  })

/** Claude Code's logs: `projects/<folder>/<session>.jsonl` of `CLAUDE_CONFIG_DIR`, or of each `~/.claude*`. Sub-agents' own logs lie deeper, and are left. */
async function claude(): Promise<string[]> {
  const home = homedir()
  const roots = process.env.CLAUDE_CONFIG_DIR ? [process.env.CLAUDE_CONFIG_DIR] : (await entries(home)).filter((entry) => entry.name.startsWith('.claude')).map((entry) => join(home, entry.name))
  const logs: string[] = []
  for (const root of roots)
    for (const project of await entries(join(root, 'projects'))) {
      const folder = join(root, 'projects', project.name)
      for (const file of await entries(folder)) if (file.isFile() && file.name.endsWith('.jsonl')) logs.push(join(folder, file.name))
    }
  return logs
}

async function codex(): Promise<string[]> {
  const root = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions')
  return (await entries(root, true)).filter((file) => file.isFile() && file.name.endsWith('.jsonl')).map((file) => join(file.parentPath, file.name))
}

/** The log written to last, of `source` or of either, or null when there is none. */
export async function latestLog(source?: Source): Promise<string | null> {
  const logs = [...(source === 'codex' ? [] : await claude()), ...(source === 'claude' ? [] : await codex())]
  let newest: { path: string; at: number } | null = null
  for (const path of logs) {
    const at = (await stat(path).catch(() => null))?.mtimeMs
    if (at !== undefined && (newest === null || at > newest.at)) newest = { path, at }
  }
  return newest?.path ?? null
}
