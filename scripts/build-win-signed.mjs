import { spawnSync } from 'node:child_process'
import process from 'node:process'

if (!process.env.CSC_LINK) {
  console.error(
    'Windows signing is not configured. Set CSC_LINK to your trusted code-signing PFX path or secure certificate URL, then run this command again.'
  )
  process.exit(1)
}

const build = spawnSync('npm.cmd', ['run', 'build'], {
  stdio: 'inherit',
  shell: true,
  env: process.env
})

if (build.status !== 0) process.exit(build.status ?? 1)

const packageApp = spawnSync(process.execPath, ['node_modules/electron-builder/cli.js', '--win'], {
  stdio: 'inherit',
  env: process.env
})

process.exit(packageApp.status ?? 1)
