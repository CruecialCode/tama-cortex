#!/usr/bin/env node
// `cortex`: the same CLI as `board`, on your local Tama Cortex.
import { exit } from './exit.ts'
import { cortex } from './cortex.ts'
import { local } from './local.ts'
import { main } from './main.ts'

main(process.argv.slice(2), { name: 'cortex', commands: { ...cortex, ...local } }).then(exit, (error: unknown) => {
  process.stderr.write(`error: ${(error as Error).message}\n`)
  exit(1)
})
