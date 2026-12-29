import { expect, it } from 'vitest'
import { parseProfile } from '../src/profile'

it.each(['null', 'false', '2', '"display name"', '[{"name":"unexpected"}]'])(
  'ignores non-object profile JSON %s',
  (input) => {
    expect(parseProfile(input)).toStrictEqual({})
  },
)

it('keeps extensions and precise public seeds while isolating invalid known fields', () => {
  const good = {
    name: 'Alice',
    friday_seed: '340282366920938463463374607431768211455',
    extension: { version: 2 },
  }
  expect(
    parseProfile(JSON.stringify({ ...good, bot: 'true', picture: 'data:image/png;base64,AA' })),
  ).toStrictEqual(good)
  expect(parseProfile(JSON.stringify({ ...good, friday_seed: '00123' }))).not.toHaveProperty(
    'friday_seed',
  )
})
