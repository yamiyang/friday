import { z } from 'zod'
import { request } from './personal'

const contact = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['human', 'agent']),
  channel: z.enum(['chat', 'web']),
  owner: z.literal(true).optional(),
  plaintext: z.literal(true).optional(),
  credential: z.literal(true).optional(),
})
const book = z.discriminatedUnion('enabled', [
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    online: z.boolean(),
    off: z.literal(true).optional(),
    self: z.string(),
    contacts: z.array(contact),
    /** Work that stopped after it may have changed something. */
    uncertain: z.array(z.object({ contact: z.string(), task: z.string(), text: z.string() })),
  }),
])
export type BeingContact = z.infer<typeof contact>
export type ContactBook = z.infer<typeof book>
export type NewContact = Omit<BeingContact, 'owner' | 'credential'> & { token?: string }
export type ContactChange =
  | { op: 'read' | 'disable' }
  | { op: 'enable'; owner: string; name: string }
  | { op: 'save'; contact: NewContact }
  | { op: 'remove'; id: string }
  | { op: 'settle'; contact: string; task: string; succeeded: boolean; text: string }

export async function changeContacts(agent: string, change: ContactChange): Promise<ContactBook> {
  return book.parse(await request('contacts', { agent, ...change }))
}
