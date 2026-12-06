import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electronViteCli = path.join(
  projectRoot,
  'node_modules',
  'electron-vite',
  'bin',
  'electron-vite.js'
)
const localApiUrl = process.env.HRX_API_URL || 'http://127.0.0.1:3000'
const childEnv = { ...process.env, HRX_API_URL: localApiUrl }
const children = []
let shuttingDown = false

function stopChildren(exitCode = 0) {
  if (shuttingDown) return
  shuttingDown = true
  for (const child of children) {
    if (child.exitCode === null && !child.killed) child.kill()
  }
  process.exitCode = exitCode
}

function start(label, args, cwd = projectRoot) {
  const child = spawn(process.execPath, args, {
    cwd,
    env: childEnv,
    stdio: 'inherit',
    windowsHide: true
  })
  children.push(child)

  child.on('error', (error) => {
    console.error(`[${label}] Could not start: ${error.message}`)
    stopChildren(1)
  })
  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      console.log(`[${label}] stopped${signal ? ` (${signal})` : ` (exit ${code ?? 0})`}`)
      stopChildren(code || 0)
    }
  })

  return child
}

console.log(`[Hrishikesh] Starting local API at ${localApiUrl}`)
start('API', [path.join(projectRoot, 'backend', 'server.js')])
console.log('[Hrishikesh] Starting Electron desktop app')
start('Electron', [electronViteCli, 'dev', '--config', 'electron.vite.config.cjs'])

process.on('SIGINT', () => stopChildren(0))
process.on('SIGTERM', () => stopChildren(0))
