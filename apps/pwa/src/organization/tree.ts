export interface TreeMember {
  id: string
  parent: string | null
}
export const cardWidth = 144
export const cardHeight = 46
const gap = 20
export const tier = 80
type Node<T> = { member: T; x: number; y: number }
export function treeLayout<T extends TreeMember>(members: readonly T[], viewport: number) {
  const groups = new Map<string | null, T[]>()
  for (const member of members) {
    const siblings = groups.get(member.parent) ?? []
    siblings.push(member)
    groups.set(member.parent, siblings)
  }
  const nodes: Node<T>[] = []
  const edges: { from: Node<T>; to: Node<T> }[] = []
  let leaves = 0
  let height = 0
  function place(member: T, y: number, from?: Node<T>) {
    const node = { member, x: 0, y }
    nodes.push(node)
    if (from) edges.push({ from, to: node })
    height = Math.max(height, y + cardHeight)
    const first = leaves
    for (const child of groups.get(member.id) ?? []) place(child, y + tier, node)
    if (first === leaves) leaves++
    node.x = ((first + leaves - 1) * (cardWidth + gap)) / 2
  }
  for (const root of groups.get(null) ?? []) place(root, 8)
  const content = leaves * (cardWidth + gap) - gap
  const width = Math.max(viewport, content + 16)
  for (const node of nodes) node.x += (width - content) / 2
  return { nodes, edges, width, height: height + 8 }
}
