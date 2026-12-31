import { build } from 'esbuild'
import { readFileSync, globSync } from 'node:fs'
import { expect, test } from 'vitest'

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
      /friday-being|fridai-sdk|server\/(personal|agent-store)|apps\/bridge/.test(file),
    ),
  ).toEqual([])
})
test('Chat contains no agent implementation, native-table access or model history projection', () => {
  const files = globSync(['server/**/*.ts', 'apps/*/src/**/*.{ts,tsx}', 'scripts/*.ts'])
  expect(files.length).toBeGreaterThan(20)
  for (const f of files) {
    const code = readFileSync(f, 'utf8')
    expect(code, f).not.toMatch(
      /\b(createBodyAuthority|openPersonal|needsReview|openAICompatible|createBeingSession|openBeing|LocalBody|FRIDAY_WITH_AGENT|FRIDAY_WORKSPACE|FRIDAY_BEING_CRITIC_TOKENS|allowance|learnFromOwner|psyche_v1|life_v1|dream_v1|learned_memories|summaries)\b|\.hold\(|\.reconcile\(|['"](?:fridai-sdk(?:\/body)?|friday-being|@friday\/body)['"]/,
    )
  }
})
