import { z } from 'zod'

/** Public, non-authentication entropy, encoded as decimal to avoid JS precision loss. */
export const UserSeedSchema = z.string().regex(/^[1-9][0-9]{0,38}$/)
export const ProfileSchema = z.object({
  name: z.string().max(64).optional(),
  about: z.string().max(1000).optional(),
  picture: z.url({ protocol: /^https?$/ }).max(1000).optional(),
  bot: z.boolean().optional(),
  friday_seed: UserSeedSchema.optional(),
}).passthrough()
export type Profile = z.infer<typeof ProfileSchema>

/** Preserve extensions; discard invalid known fields instead of the entire valid profile. */
export function parseProfile(content: string): Profile {
  let data: unknown
  try { data = JSON.parse(content) } catch { return {} }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {}
  const result = { ...data } as Record<string, unknown>
  for (const [key, schema] of Object.entries(ProfileSchema.shape)) {
    if (key in result && !schema.safeParse(result[key]).success) delete result[key]
  }
  return result as Profile
}
