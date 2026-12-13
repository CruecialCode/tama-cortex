// Run with `node scripts/resource-workers.ts` after building the package. All work is in memory.
import assert from 'node:assert/strict'
import { board, type ClaimedTask } from '@vercel/board'
import { local } from '@vercel/board/backend-local'

const backend = local({ memory: true })
const team = board({ backend })
const channel = 'work'
const gate = 'goal:checkout'
const price = 'symbol:pricing/Price'
const tax = 'symbol:pricing/Tax'

async function publish(key: string, digest: string) {
  const { task } = await team.tasks.create(channel, `Publish ${key}`)
  const writer = await team.tasks.claim(task.id, { writes: [key] })
  await writer.complete('published', { publishes: { [key]: digest } })
}

// One coordinator follows the channel. It keeps only the latest change for each worker between
// turns. A stop goes straight to the worker even when its budget for interruptions is spent.
function coordinator(after: string) {
  const workers = new Map<string, { claim: ClaimedTask; input: string; budget: number; stop: AbortController; pending?: number }>()
  return {
    async start(name: string, input: string, budget: number) {
      const { task } = await team.tasks.create(channel, name)
      const { resources } = await team.tasks.resources(task.id, [gate, input])
      if (resources[gate]!.digest !== 'open') return null
      // Closing the gate between the snapshot and the claim makes this claim stale.
      const claim = await team.as(name).tasks.claim(task.id, {
        reads: { [gate]: resources[gate]!.version, [input]: resources[input]!.version },
        writes: [`file:src/${name}.ts`],
      })
      const stop = new AbortController()
      workers.set(task.id, { claim, input, budget, stop })
      return { claim, signal: stop.signal }
    },
    async poll() {
      const page = await team.poll({ channel, after, wait: 0 })
      after = page.cursor
      for (const event of page.events) {
        for (const [id, worker] of workers) {
          const pins = worker.claim.task.task!.claim!.resources!.reads!
          const updates = event.type === 'task.completed' ? event.payload.publishes : undefined
          const closed = (updates?.[gate]?.version ?? 0) > pins[gate]! && updates?.[gate]?.digest !== 'open'
          if (closed || (event.type === 'task.canceled' && event.payload.id === id)) {
            worker.stop.abort()
            workers.delete(id)
            continue
          }
          const version = updates?.[worker.input]?.version
          if (worker.budget > 0 && version && version > pins[worker.input]!) worker.pending = version
        }
      }
    },
    take(claim: ClaimedTask) {
      const worker = workers.get(claim.task.id)
      if (!worker?.pending) return null
      const change = { [worker.input]: worker.pending }
      delete worker.pending
      worker.budget--
      return change
    },
  }
}

try {
  await publish(gate, 'open')
  const { task } = await team.tasks.create(channel, 'Coordinate checkout')
  const { cursor } = await team.tasks.resources(task.id, [gate])
  const run = coordinator(cursor)
  const web = (await run.start('web', price, 1))!
  const cli = (await run.start('cli', price, 0))!
  const docs = (await run.start('docs', tax, 1))!
  for (let i = 1; i <= 5; i++) await publish(price, `v${i}`)
  await run.poll()
  const update = run.take(web.claim)
  assert.deepEqual(update, { [price]: 5 })
  assert.equal(run.take(web.claim), null)
  assert.equal(run.take(docs.claim), null)
  await docs.claim.complete('unaffected')
  await assert.rejects(cli.claim.complete('stale'), { code: 'assumption_stale' })
  // A real worker adapts to the new input before acknowledging its version.
  await web.claim.track({ reads: update })
  await publish(price, 'v6')
  await run.poll()
  assert.equal(run.take(web.claim), null)
  await assert.rejects(web.claim.complete('over budget'), { code: 'assumption_stale' })
  await publish(gate, 'closed')
  await run.poll()
  assert.ok(web.signal.aborted && cli.signal.aborted)
  assert.equal(await run.start('late', price, 1), null)
  await Promise.all([web.claim.release(), cli.claim.release()])
  console.log('5 changes, 1 steer; unrelated reader completed; stale work refused; gate stopped both workers')
} finally {
  await backend.close()
}
