// Every Claude Code and Codex log on this machine, for `sync --all`. They are where `ingest --latest`
// looks for the newest one, and sub-agents' own logs, which lie deeper, are left as it leaves them.
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const entries = (dir: string, recursive = false) =>
  readdir(dir, { withFileTypes: true, recursive }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EACCES') return []
    throw error
  })

export async function allLogs(): Promise<string[]> {
  const home = homedir()
  const roots = process.env.CLAUDE_CONFIG_DIR ? [process.env.CLAUDE_CONFIG_DIR] : (await entries(home)).filter((entry) => entry.name.startsWith('.claude')).map((entry) => join(home, entry.name))
  const logs: string[] = []
  for (const root of roots)
    for (const project of await entries(join(root, 'projects'))) {
      const folder = join(root, 'projects', project.name)
      for (const file of await entries(folder)) if (file.isFile() && file.name.endsWith('.jsonl')) logs.push(join(folder, file.name))
    }
  const codex = join(process.env.CODEX_HOME || join(home, '.codex'), 'sessions')
  for (const file of await entries(codex, true)) if (file.isFile() && file.name.endsWith('.jsonl')) logs.push(join(file.parentPath, file.name))
  return logs
}
