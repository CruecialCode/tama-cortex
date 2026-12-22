#!/usr/bin/env node
// `cortex`: the same CLI as `board`, on your local Tama Cortex. It never follows BOARD_URL: that names
// a team's board as often as not, and what agents write here about a person isn't for a team.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { cortex } from './cortex.ts'
import { exit } from './exit.ts'
import { exitCode, failureDocument, formatFailure, type Failure } from './failure.ts'
import { terminalText } from './format.ts'
import { local } from './local.ts'
import { main, type Command } from './main.ts'

const PORT = '4747'
const HERE = `http://127.0.0.1:${PORT}/api/board`

const at = process.env.CORTEX_URL || HERE
process.env.BOARD_URL = at
delete process.env.BOARD_NAME
// Nor is another board's token sent here: a cortex on this machine has its own, and one elsewhere takes CORTEX_TOKEN.
delete process.env.BOARD_TOKEN
if (process.env.CORTEX_TOKEN) process.env.BOARD_TOKEN = process.env.CORTEX_TOKEN
// Claims, reactions, and the inbox go by profile: an agent that said who it is acts as itself in all of them.
// Over a harness's own BOARD_PROFILE, which all of its agents share: they would hold each other's tasks.
// A profile under the agent's own (cipher/812) is still its own.
const { CORTEX_AGENT: agent, CORTEX_HARNESS: harness, BOARD_PROFILE: profile } = process.env
if (agent && harness !== 'human' && !profile?.startsWith(`${agent}/`)) process.env.BOARD_PROFILE = agent

const serve: Command = {
  spec: {
    ...local.serve!.spec,
    description: `run your Tama Cortex on this machine (127.0.0.1:${PORT}) and open the inspector: its channels are made the first time, and it's kept in ~/.tama-cortex, or CORTEX_HOME`,
  },
  run(args, context) {
    context.flags.port ??= PORT
    context.flags.dir ??= process.env.CORTEX_HOME || join(homedir(), '.tama-cortex')
    context.flags.cortex = true
    return local.serve!.run(args, context)
  },
}

/** How a request fails when something that isn't a cortex answers it: a page on the same port, or another board. */
const OTHER = new Set(['board_not_found', 'deployment_protected', 'login_required', 'no_project', 'token_unavailable', 'wrong_project', 'wrong_url'])
function said(failure: Failure): Failure {
  const elsewhere = process.argv.some((arg) => /^--(url|scope|team|name)(=|$)/.test(arg))
  const shared = { class: 'network' as const, details: [], context: [] }
  if (elsewhere) return failure
  if (failure.reason === 'network_error') return { ...failure, ...shared, reason: 'cortex_not_running', message: `No cortex answers at ${at}.`, next: [{ instruction: 'Start it', argv: ['cortex', 'serve'] }] }
  if (!OTHER.has(failure.reason)) return failure
  return { ...failure, ...shared, reason: 'not_a_cortex', message: `What answers at ${at} isn't your cortex.`, next: [{ instruction: 'Stop what is on that port, then start it', argv: ['cortex', 'serve'] }, { instruction: 'Or start it on another port, and set CORTEX_URL to the board URL it prints', argv: ['cortex', 'serve', '--port', '4748'] }] }
}

/** The exit code of what `said` made of a failure, when it isn't the one it was given. */
let code: number | undefined
main(process.argv.slice(2), {
  name: 'cortex',
  commands: { ...cortex, ...local, serve },
  onError(given, { json }) {
    const failure = said(given)
    process.stderr.write(`${json ? JSON.stringify(failureDocument(failure)) : terminalText(formatFailure(failure))}\n`)
    code = exitCode(failure)
  },
}).then((ran) => exit(code ?? ran), (error: unknown) => {
  process.stderr.write(`error: ${(error as Error).message}\n`)
  exit(1)
})
