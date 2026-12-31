import type { Style } from './theme'
export type Props = Record<string, any>
export type Run = {
  x: number
  y: number
  w: number
  start: number
  end: number
  text: string
  owner: Instance
}
export type Rect = { x: number; y: number; w: number; h: number }
export class Instance {
  parent?: Instance
  children: Instance[] = []
  content: Instance[] = []
  runs: Run[] = []
  hidden = false
  x = 0
  y = 0
  w = 0
  h = 0
  scrollHeight = 0
  scrollTop = 0
  anchor: number | undefined = undefined
  scrollLeft = 0
  fieldHeight = 0
  manualScroll = false
  open = false
  checked = false
  input = ''
  image?: HTMLImageElement
  style!: Style
  type: string
  props: Props
  tree: Tree
  constructor(tree: Tree, type: string, props: Props) {
    this.tree = tree
    this.type = type
    this.props = props
    this.input = props.defaultValue ?? ''
    this.open = !!props.open
  }
  get clientHeight() {
    return this.h
  }
  get value(): string {
    return this.props.value ?? this.input
  }
  get disabled(): boolean {
    return !!this.props.disabled || !!this.parent?.disabled
  }
  get cls(): string {
    return this.props.className || ''
  }
  has(c: string) {
    return this.cls.split(' ').includes(c)
  }
  closest(name: string): Instance | undefined {
    return this.type === name || this.has(name) ? this : this.parent?.closest(name)
  }
  contains(node?: Instance): boolean {
    return !!node && (node === this || this.contains(node.parent))
  }
  get text(): string {
    return this.props.text ?? this.children.map((n) => n.text).join('')
  }
  get control() {
    return this.type === 'input' || this.type === 'textarea'
  }
  get check() {
    return this.props.type === 'checkbox' || this.props.type === 'radio'
  }
  get interactive() {
    return this.control || ['button', 'summary', 'a'].includes(this.type)
  }
  *walk(): Generator<Instance> {
    yield this
    for (const n of this.children) yield* n.walk()
  }
  formData() {
    const form = new FormData()
    for (const field of this.walk())
      if (field.control && field.props.name) form.set(field.props.name, field.value)
    return form
  }
  focus() {
    this.tree.focus(this)
  }
  select() {
    this.tree.select()
  }
  click() {
    this.tree.activate(this)
  }
  querySelector() {
    return this.children.find((n) => n.props['aria-selected'] === false)
  }
}
export class Tree {
  children: Instance[] = []
  hover?: Instance
  active?: Instance
  commit!: () => void
  focus!: (node?: Instance) => void
  select!: () => void
  activate!: (node: Instance) => void
  instance(type: string, props: Props) {
    return new Instance(this, type, props)
  }
  clear() {
    this.children = []
  }
}
export function remove(parent: Instance | Tree, child: Instance) {
  parent.children.splice(parent.children.indexOf(child), 1)
  child.parent = undefined
}
export function insert(parent: Instance | Tree, child: Instance, before?: Instance) {
  if (child.parent) remove(child.parent, child)
  if (parent instanceof Instance) child.parent = parent
  parent.children.splice(
    before ? parent.children.indexOf(before) : parent.children.length,
    0,
    child,
  )
}
