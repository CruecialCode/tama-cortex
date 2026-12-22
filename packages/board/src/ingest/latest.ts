// The session logs on this machine: the newest one, which is usually the one the agent asking is in, and
// all of them. Sub-agents' own logs, which Claude Code keeps a folder deeper, are left.
import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const SOURCES = ['claude', 'codex'] as const
export type Source = (typeof SOURCES)[number]

const entries = (dir: string, recursive = false) =>
  readdir(dir, { withFileTypes: true, recursive }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EACCES') return []
    throw error
  })

/** The folder a harness's home keeps its logs in, and the variable that names the home it runs with. */
const KEPT = { claude: { folder: 'projects', home: 'CLAUDE_CONFIG_DIR' }, codex: { folder: 'sessions', home: 'CODEX_HOME' } } as const

/** The log folders of `source`: of the home this process was given, and of each `~/.claude*` or `~/.codex*`. With `own`, only the first, if there is one. */
async function folders(source: Source, own: boolean): Promise<string[]> {
  const { folder, home } = KEPT[source]
  const given = process.env[home]
  const homes = given && own ? [] : (await entries(homedir())).filter((entry) => entry.name.startsWith(`.${source}`)).map((entry) => join(homedir(), entry.name))
  // One home can be a link to another, and a log is listed once.
  const found = await Promise.all([...(given ? [given] : []), ...homes].map((root) => realpath(join(root, folder)).catch(() => null)))
  return [...new Set(found.filter((path) => path !== null))]
}

async function logsOf(source: Source, own: boolean): Promise<string[]> {
  const logs: string[] = []
  const take = async (folder: string, recursive: boolean) => {
    for (const file of await entries(folder, recursive)) if (file.isFile() && file.name.endsWith('.jsonl')) logs.push(join(file.parentPath, file.name))
  }
  for (const folder of await folders(source, own)) {
    if (source === 'codex') await take(folder, true)
    else for (const project of await entries(folder)) await take(join(folder, project.name), false)
  }
  return logs
}

/** Every session log on this machine, whichever home this process was given. */
export const allLogs = async (): Promise<string[]> => [...(await logsOf('claude', false)), ...(await logsOf('codex', false))]

/** The log written to last, of `source` or of either, or null when there is none. */
export async function latestLog(source?: Source): Promise<string | null> {
  let newest: { path: string; at: number } | null = null
  for (const one of source ? [source] : SOURCES)
    for (const path of await logsOf(one, true)) {
      const at = (await stat(path).catch(() => null))?.mtimeMs
      if (at !== undefined && (newest === null || at > newest.at)) newest = { path, at }
    }
  return newest?.path ?? null
}
