import { parseConsent } from 'friday-being/client'
import { expect, test } from 'vitest'
import { readConsent } from '../packages/core/src/index'

// The browser cannot load the native package, so it has its own reader for the signed text.
test('the browser and the Body read the same consent text', () => {
  const consent = {
    type: 'friday-body-consent@1',
    id: 'request',
    bodyId: 'local',
    grantId: 'grant',
    tenant: 'local',
    workspace: 'self',
    principal: 'River',
    session: 'session',
    action: { name: 'sandbox.exec', args: { command: 'git push\n' } },
    expiresAt: 5000,
  }
  const text = JSON.stringify(consent)
  expect(readConsent(text)).toEqual(parseConsent(text))
  for (const invalid of [text + ' ', JSON.stringify({ ...consent, note: 'x' }), '{}', '1']) {
    expect(readConsent(invalid)).toBeUndefined()
    expect(() => parseConsent(invalid)).toThrow('INVALID_CONSENT')
  }
})
