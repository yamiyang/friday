import type { DatabaseSync } from 'node:sqlite'
import type { Person, PluginContext, ToolProvider } from '@kinyo/being/client'
import { atomic } from './atomic'

export type OrganizationMember = {
  id: string
  name: string
  kind: 'human' | 'being'
  address: string | null
  parent: string | null
}

export const organizationSchema = `
CREATE TABLE IF NOT EXISTS organization_members (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  address TEXT,
  parent TEXT,
  PRIMARY KEY(owner,id),
  FOREIGN KEY(owner,parent) REFERENCES organization_members(owner,id)
) STRICT;
`

export function organization(db: DatabaseSync, owner: string) {
  const list = () =>
    db
      .prepare(
        'SELECT id,name,kind,address,parent FROM organization_members WHERE owner=? ORDER BY name,id',
      )
      .all(owner) as OrganizationMember[]
  const lookup = (id: string) =>
    db
      .prepare(
        'SELECT id,name,kind,address,parent FROM organization_members WHERE owner=? AND id=?',
      )
      .get(owner, id) as OrganizationMember | undefined
  return {
    list,
    lookup,
    adopt(
      root: Omit<OrganizationMember, 'parent'>,
      members: readonly Omit<OrganizationMember, 'parent'>[],
    ) {
      const put = db.prepare(`INSERT INTO organization_members VALUES(?,?,?,?,?,?)
        ON CONFLICT(owner,id) DO UPDATE SET name=excluded.name,address=excluded.address`)
      put.run(owner, root.id, root.name, root.kind, root.address, null)
      db.prepare('UPDATE organization_members SET parent=? WHERE owner=? AND parent=?').run(
        root.id,
        owner,
        root.address,
      )
      db.prepare('DELETE FROM organization_members WHERE owner=? AND id=?').run(owner, root.address)
      for (const member of members)
        put.run(owner, member.id, member.name, member.kind, member.address, root.id)
      db.prepare(
        'UPDATE organization_members SET parent=? WHERE owner=? AND id<>? AND parent IS NULL',
      ).run(root.id, owner, root.id)
    },
    add(member: Omit<OrganizationMember, 'parent'>) {
      const { id, name, kind, address } = member
      const result = db
        .prepare('INSERT OR IGNORE INTO organization_members VALUES(?,?,?,?,?,?)')
        .run(owner, id, name, kind, address, lookup('owner')?.id ?? null)
      if (!result.changes) throw Error('MEMBER_EXISTS')
    },
    address(id: string, address: string | null) {
      db.prepare('UPDATE organization_members SET address=? WHERE owner=? AND id=?').run(
        address,
        owner,
        id,
      )
    },
    move(id: string, parent: string | null) {
      atomic(db, () => {
        if (id === 'owner') throw Error('FIXED_ROOT')
        parent ??= lookup('owner')?.id ?? null
        if (!lookup(id)) throw Error('MEMBER_NOT_FOUND')
        for (let ancestor = parent; ancestor !== null; ) {
          if (ancestor === id) throw Error('CYCLE')
          const entry = lookup(ancestor)
          if (!entry) throw Error('MEMBER_NOT_FOUND')
          ancestor = entry.parent
        }
        db.prepare('UPDATE organization_members SET parent=? WHERE owner=? AND id=?').run(
          parent,
          owner,
          id,
        )
      })
    },
    remove(id: string) {
      if (id === 'owner') throw Error('FIXED_ROOT')
      const self = lookup(id)
      if (!self) return { removed: false, movedReports: 0 }
      const parent = self.parent ?? lookup('owner')?.id ?? null
      const moved = db
        .prepare('UPDATE organization_members SET parent=? WHERE owner=? AND parent=?')
        .run(parent, owner, id)
      db.prepare('DELETE FROM organization_members WHERE owner=? AND id=?').run(owner, id)
      return { removed: true, movedReports: Number(moved.changes) }
    },
    relations(id: string) {
      const members = list()
      const self = members.find((entry) => entry.id === id) ?? null
      const manager = members.find(({ id }) => id === self?.parent) ?? null
      const siblings = self
        ? members.filter((entry) => entry.id !== id && entry.parent === self.parent)
        : []
      return {
        self,
        manager,
        siblings,
        peers: siblings,
        reports: members.filter((entry) => entry.parent === self?.id),
      }
    },
  }
}

/** The paired device may exchange chat with its own Beings, independent of reporting edges. */
export function localPeers(db: DatabaseSync, owner: string, self: string): Person[] {
  const rows = db
    .prepare(
      `SELECT substr(m.address,7) AS id,m.id AS alias,m.name,'agent' AS kind,
      'chat' AS channel,'chat' AS access
    FROM organization_members m JOIN agents a ON a.owner=m.owner AND a.id=m.id
    WHERE m.owner=? AND m.id<>? AND m.kind='being' AND m.address LIKE 'being:%'
    ORDER BY m.id`,
    )
    .all(owner, self) as unknown as (Omit<Person, 'local' | 'aliases'> & { alias: string })[]
  // Local peers are marked only in the in-memory contact view; contact books never store it.
  return rows.map(({ alias, ...row }) => ({ ...row, local: true, aliases: [alias] })) as unknown as Person[]
}

/** Match the exact local Being address against the sender's current direct reports. */
export function maySendToReport(
  db: DatabaseSync,
  owner: string,
  sender: string,
  recipient: string,
) {
  return Boolean(
    db
      .prepare(
        `SELECT 1
    FROM organization_members m JOIN agents a ON a.owner=m.owner AND a.id=m.id
    WHERE m.owner=? AND m.parent=? AND m.kind='being' AND m.address=?`,
      )
      .get(owner, sender, 'being:' + recipient),
  )
}

export function organizationTools(db: DatabaseSync) {
  return ({ name, device }: PluginContext): ToolProvider | undefined => {
    if (!device) return
    const directory = organization(db, device)
    const member = directory
      .list()
      .find((member) => member.kind === 'being' && member.name === name)
    if (!member) return
    return {
      name: 'organization',
      version: '1',
      tools: [
        {
          name: 'org.relations',
          description:
            'Find your place in the organization: self (your own member entry), manager (the member whose id is your parent), siblings (members sharing your parent), and reports (members whose parent is you). Member ids and addresses are included when known; parent ids refer to organization members.',
          fields: [],
          write: false,
          approval: false,
          execute: () => JSON.stringify(directory.relations(member.id)),
        },
      ],
    }
  }
}

export function changeOrganization(
  directory: ReturnType<typeof organization>,
  input: Record<string, unknown>,
  being: (id: string) => Omit<OrganizationMember, 'parent'> | undefined,
) {
  const { op, id, kind, name, parent } = input
  if (op === 'list') return { members: directory.list() }
  if (typeof id !== 'string' || id.length > 72) throw Error('INVALID_ORGANIZATION_REQUEST')
  if (op === 'relations') return directory.relations(id)
  if (op === 'add' && kind === 'being') {
    const member = being(id)
    if (!member) throw Error('MEMBER_NOT_FOUND')
    directory.add(member)
  } else if (
    op === 'add' &&
    kind === 'human' &&
    /^[a-f0-9]{64}$/.test(id) &&
    typeof name === 'string' &&
    name.trim() &&
    name.length <= 80
  ) {
    const address = 'human:' + id
    directory.add({ id: address, name: name.trim(), kind, address })
  } else if (op === 'move' && (parent === null || typeof parent === 'string')) {
    directory.move(id, parent)
  } else throw Error('INVALID_ORGANIZATION_REQUEST')
  return { members: directory.list() }
}
