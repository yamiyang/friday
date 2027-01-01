import { execFileSync } from 'node:child_process'
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = join(root, '.release')
const executable = 'dist/desktop.mjs'
const web = 'apps/pwa/dist'
const manifest = {
  name: 'fridai-chat',
  version: '0.6.0',
  description: 'Friday Chat personal client with a local relay and Friday Being',
  private: true,
  type: 'module',
  engines: { node: '>=22.18.0' },
  bin: { 'friday-chat': executable, 'fridai-chat': executable },
}

await mkdir(output, { recursive: true })
const scratch = await mkdtemp(join(output, 'pack-'))
const stage = join(scratch, 'package')

async function include(path) {
  if (!(await lstat(join(root, path))).isFile()) throw new Error('Expected built file: ' + path)
  await copyFile(join(root, path), join(stage, path))
}

try {
  await mkdir(join(stage, 'dist'), { recursive: true })
  await mkdir(join(stage, web, 'assets'), { recursive: true })
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  await include(executable)
  await include('dist/being.mjs')
  await include('dist/channel.mjs')
  await chmod(join(stage, executable), 0o755)

  // Stage only generated client assets. Never copy a working directory, credentials or databases.
  await include(web + '/index.html')
  for (const file of await readdir(join(root, web), { withFileTypes: true })) {
    if (
      file.isFile() &&
      /^(?:apple-touch-icon\.png|icon-(?:192|512)\.png|icon\.svg|manifest\.webmanifest|registerSW\.js|sw\.js|workbox-[\w-]+\.js)$/.test(
        file.name,
      )
    )
      await include(web + '/' + file.name)
  }
  for (const file of await readdir(join(root, web, 'assets'), { withFileTypes: true })) {
    if (file.isFile() && /^[\w.-]+-[\w-]{8}\.(?:js|css|png|webp|svg|woff2)$/.test(file.name))
      await include(web + '/assets/' + file.name)
  }
  execFileSync(
    'npm',
    ['pack', '--ignore-scripts', '--offline', '--silent', '--pack-destination', scratch],
    {
      cwd: stage,
      env: { ...process.env, npm_config_cache: join(scratch, 'cache') },
    },
  )
  await rename(
    join(scratch, manifest.name + '-' + manifest.version + '.tgz'),
    join(output, 'friday-chat.tgz'),
  )
  console.log('Created .release/friday-chat.tgz')
} finally {
  await rm(scratch, { recursive: true, force: true })
}
