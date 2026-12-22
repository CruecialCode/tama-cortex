/** How a memory command fails: `reason` to branch on, and one line that says what to do. */
export class MemoryError extends Error {
  readonly reason: string
  constructor(reason: string, message: string) {
    super(message)
    this.reason = reason
  }
}
