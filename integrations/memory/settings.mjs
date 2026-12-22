// Where the memory is kept, and every setting that differs from Hindsight's own defaults, with why.
// The installer and the supervisor both read this, so what is installed is what runs.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const VERSION = '1.4.0'
export const LABEL = 'com.tama-cortex.memory'
export const PORT = 8888
/** The one bank a cortex keeps, as `BANK` in the board's `src/memory/types.ts`. */
export const BANK = 'tama-cortex'
export const DATABASE = { user: 'tama', name: 'hindsight' }

/** Who an LLM setting would send to. `url` marks a server on this Mac; the models are Hindsight's own defaults. */
export const PROVIDERS = {
  openai: { host: 'api.openai.com', model: 'gpt-6-luna' },
  anthropic: { host: 'api.anthropic.com', model: 'claude-haiku-5-5' },
  gemini: { host: 'generativelanguage.googleapis.com', model: 'gemini-3.8-flash' },
  groq: { host: 'api.groq.com', model: 'openai/gpt-oss-120b' },
  ollama: { url: 'http://127.0.0.1:11434/v1', model: 'gemma3:12b' },
  lmstudio: { url: 'http://127.0.0.1:1234/v1', model: 'local-model' },
}

/** Everything the memory keeps, under one directory readable by you alone. */
export function layout(root) {
  const at = (name) => join(root, name)
  return {
    root,
    key: at('key'),
    pgpass: at('pgpass'),
    llmKey: at('llm-key'),
    config: at('config.json'),
    log: at('memory.log'),
    data: at('data'),
    venv: at('venv'),
    python: at('python'),
    postgres: at('postgres'),
    model: at('model'),
    app: at('app'),
    run: at('run'),
    home: at('home'),
  }
}

/** The directory of the Postgres binaries, named for the version pg0 unpacked. */
export const pgBin = (at) => join(at.postgres, readdirSync(at.postgres).sort().at(-1), 'bin')

/** The password, from the line libpq and asyncpg read it from. */
export const password = (at) => readFileSync(at.pgpass, 'utf8').trim().split(':').at(-1)
export const apiKey = (at) => readFileSync(at.key, 'utf8').trim()

/**
 * The environment every process of the memory starts with, made from nothing: a variable set in a shell
 * or with `launchctl setenv` changes nothing here. `HOME` is the memory's own, so that what a library
 * writes to a home directory lands under it.
 */
export function baseEnv(at) {
  return {
    HOME: at.home,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    // Without a locale, Postgres on macOS refuses to start.
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
  }
}

/** What reaches the database: the password is read from a file, never given in an argument or a variable. */
export const databaseEnv = (at) => ({ ...baseEnv(at), PGPASSFILE: at.pgpass })

export function postgresArgs(at, config) {
  const settings = {
    // Loopback only, and no socket file.
    listen_addresses: '127.0.0.1',
    unix_socket_directories: '',
    // Hindsight's embedded Postgres runs with fsync off, so a power cut can lose or damage what was said.
    fsync: 'on',
    full_page_writes: 'on',
    // On a Mac, fsync alone leaves what was written in the drive's own cache. This flushes that too.
    ...(process.platform === 'darwin' ? { wal_sync_method: 'fsync_writethrough' } : {}),
    // A statement that failed would otherwise be written to the log, with what it held.
    log_min_error_statement: 'panic',
    shared_buffers: '256MB',
    maintenance_work_mem: '256MB',
  }
  return ['-D', at.data, '-p', String(config.dbPort), ...Object.entries(settings).flatMap(([name, value]) => ['-c', `${name}=${value}`])]
}

export function hindsightEnv(at, config) {
  const llm = config.llm
  return {
    ...databaseEnv(at),

    // As shipped it listens on 0.0.0.0, where anything on your network reaches it.
    HINDSIGHT_API_HOST: '127.0.0.1',
    HINDSIGHT_API_PORT: String(config.port),
    // As shipped it asks no one for a key. The class is in launch.py, and reads the key from this file.
    HINDSIGHT_API_TENANT_EXTENSION: '__main__:KeyFileTenant',
    HINDSIGHT_API_TENANT_KEY_FILE: at.key,
    // Our own Postgres, not the embedded one: that takes the password `hindsight` from any local
    // process, which goes around the key, and it writes its password to the log and the process list.
    HINDSIGHT_API_DATABASE_URL: `postgresql://${DATABASE.user}@127.0.0.1:${config.dbPort}/${DATABASE.name}`,

    // As shipped a session's turns are deleted after 7 days. 0 keeps them until you delete them. The
    // sweep that deletes is off too: in 1.4.0 it stops with an error on this setting, every hour.
    HINDSIGHT_API_SESSION_RETENTION_DAYS: '0',
    HINDSIGHT_API_RETENTION_SWEEP_INTERVAL_SECONDS: '0',
    // Hindsight following a session and sending thoughts into it is not something a cortex asks for.
    HINDSIGHT_API_SESSION_THOUGHTS: 'false',
    // What is held true is the board's. With an LLM, Hindsight would draw its own conclusions from stored
    // facts and keep them as observations, sending the facts to the provider again to do it.
    HINDSIGHT_API_ENABLE_OBSERVATIONS: 'false',
    // Tool output is not sent to the memory. Were some sent, it would not be searchable.
    HINDSIGHT_API_SESSION_INDEX_TOOL_OUTPUT: 'false',

    // No LLM: nothing that was said leaves this Mac. `--llm` is the one way to change it.
    HINDSIGHT_API_LLM_PROVIDER: llm?.provider ?? 'none',
    ...(llm
      ? {
          HINDSIGHT_API_LLM_MODEL: llm.model,
          ...(llm.url ? { HINDSIGHT_API_LLM_BASE_URL: llm.url } : {}),
          // A provider that is down should not stop the memory from storing and searching.
          HINDSIGHT_API_SKIP_LLM_VERIFICATION: 'true',
          ...(llm.keyed ? { TAMA_CORTEX_LLM_KEY_FILE: at.llmKey } : {}),
        }
      : {}),

    // Embeddings and ranking run here, from the model the installer checked, and nothing is fetched.
    HINDSIGHT_API_EMBEDDINGS_PROVIDER: 'onnx',
    HINDSIGHT_API_EMBEDDINGS_ONNX_MODEL_PATH: join(at.model, 'onnx/model.onnx'),
    HINDSIGHT_API_EMBEDDINGS_ONNX_TOKENIZER_NAME_OR_PATH: at.model,
    HINDSIGHT_API_RERANKER_PROVIDER: 'rrf',
    HINDSIGHT_API_KB_EMBEDDINGS_PROVIDER: 'text',
    HF_HUB_OFFLINE: '1',

    // No telemetry, tracing, or update check, in Hindsight or what it is built on.
    ORT_DISABLE_TELEMETRY: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    DO_NOT_TRACK: '1',
    FASTMCP_CHECK_FOR_UPDATES: 'off',
    LITELLM_LOCAL_MODEL_COST_MAP: 'True',
    // Otherwise it loads a `.env` of its own.
    LITELLM_MODE: 'PRODUCTION',
    HINDSIGHT_API_OTEL_TRACES_ENABLED: 'false',
    HINDSIGHT_API_LLM_TRACE_ENABLED: 'false',
    HINDSIGHT_API_AUDIT_LOG_ENABLED: 'false',

    // Doors a cortex does not use.
    HINDSIGHT_API_MCP_ENABLED: 'false',
    HINDSIGHT_API_ENABLE_FILE_UPLOAD_API: 'false',

    HINDSIGHT_API_WORKER_ID: 'tama-cortex',
    // At its default it writes worker statistics every 30 seconds, into a log that is only cut at a restart.
    HINDSIGHT_API_LOG_LEVEL: 'warning',
  }
}
