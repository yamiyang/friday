import { build } from 'esbuild'
import { dirname, join } from 'node:path'
import { readFileSync, globSync } from 'node:fs'
import { expect, test } from 'vitest'

test('conversations never import concrete cards; each plugin imports only shared contracts or its own files', () => {
  const files = globSync([
    'apps/pwa/src/conversation/**/*.{ts,tsx}',
    'server/conversation/**/*.ts',
    'apps/pwa/src/cards/plugins/**/*.{ts,tsx}',
    'server/cards/plugins/**/*.ts',
  ])
  const plugins = files.filter((path) => path.includes('/plugins/'))
  expect(plugins.length).toBeGreaterThan(0)
  for (const file of plugins) expect(file).toMatch(/\/plugins\/[^/]+\//)
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    expect(source, file).not.toMatch(
      /from ['"][^'"]*(?:cards\/(?:catalog|plugins)|\/conversation\/|\/agent-host\/|friday-being|@kinyo\/being)/,
    )
    if (file.includes('/plugins/'))
      for (const match of source.matchAll(/from ['"]([^'"]+)['"]/g)) {
        const path = match[1]!
        const resolved = join(dirname(file), path)
        if (resolved.includes('/plugins/'))
          expect(resolved.split('/plugins/')[1]!.split('/')[0], file).toBe(
            file.split('/plugins/')[1]!.split('/')[0],
          )
      }
  }
})

test('the shared relay bundle has no path to the local runtime, even with legacy environment flags', async () => {
  const bundle = await build({
    entryPoints: ['scripts/chat.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    metafile: true,
    external: ['ws'],
  })
  expect(
    Object.keys(bundle.metafile.inputs).filter((file) =>
      /friday-being|@kinyo\/being|(?:friday-harness|@kinyo\/harness)|server\/(personal|agent-store)|apps\/bridge/.test(
        file,
      ),
    ),
  ).toEqual([])
})
test('Chat contains no agent implementation, native-table access or model history projection', () => {
  const files = globSync(['server/**/*.ts', 'apps/*/src/**/*.{ts,tsx}', 'scripts/*.ts'])
  expect(files.length).toBeGreaterThan(20)
  for (const f of files) {
    const code = readFileSync(f, 'utf8')
    expect(code, f).not.toMatch(
      /\b(createBodyAuthority|openPersonal|needsReview|openAICompatible|createBeingSession|openBeing|LocalBody|FRIDAY_WITH_AGENT|FRIDAY_WORKSPACE|FRIDAY_BEING_CRITIC_TOKENS|allowance|learnFromOwner|psyche_v1|life_v1|dream_v1|learned_memories|summaries)\b|\.hold\(|\.reconcile\(|['"](?:(?:friday-harness|@kinyo\/harness)(?:\/body)?|friday-being|@kinyo\/being|@friday\/body)['"]/,
    )
  }
})
