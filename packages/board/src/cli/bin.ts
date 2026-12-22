#!/usr/bin/env node
// The standalone `board` (and `vb`): board's CLI with the commands that run something on this machine.
import { cortex } from './cortex.ts'
import { exit } from './exit.ts'
import { local } from './local.ts'
import { main } from './main.ts'

main(process.argv.slice(2), { name: 'board', commands: { ...local, ...cortex } }).then(exit, (error: unknown) => {
  process.stderr.write(`error: ${(error as Error).message}\n`)
  exit(1)
})
