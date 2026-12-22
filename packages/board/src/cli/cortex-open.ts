// `cortex open`: only the `cortex` command has it, since the key is the one of the cortex on this machine.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { tilde } from './hooks.ts'
import type { Command } from './main.ts'
import { readKey, withKey } from './page-key.ts'

/** Where the cortex on this machine is kept. */
export const home = () => process.env.CORTEX_HOME || join(homedir(), '.tama-cortex')

export const open: Command = {
  spec: {
    name: 'open',
    description: 'open the inspector of the cortex on this machine in your browser, with the key it asks for',
    arguments: [],
    options: [],
    examples: [{ name: 'look at the cortex', value: 'open' }],
  },
  async run(args, { usage, out, client, openBrowser }) {
    if (args.length > 0) throw usage('open takes no arguments.')
    // Asked first, so that one that isn't running says so here and not in the browser.
    await client().me()
    const key = await readKey(home())
    if (key === null) throw usage(`There's no key in ${tilde(home())}: it's made where the cortex runs, the first time it serves its inspector.`)
    const { origin } = new URL(process.env.BOARD_URL!)
    openBrowser(withKey(origin, key))
    out(`opened ${origin}`)
    return 0
  },
}
