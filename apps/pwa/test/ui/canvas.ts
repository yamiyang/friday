import type {} from '@vitest/browser-playwright'
import type { Child } from '@kinyo/ui'
import { expect } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import index from '../../index.html?raw'
import { mountCanvases } from '../../src/host'

// The app draws without a companion DOM. Tests ask for it to find controls by name.
Object.assign(window, { fridaySemantics: true })

/** Tests use the shipped page, real canvases, real input and Kinyo's semantic mirror. */
let unmount: (() => void) | undefined
export function close() {
  unmount?.()
  unmount = undefined
  document.body.replaceChildren()
}
export function install() {
  close()
  const shell = new DOMParser().parseFromString(index, 'text/html')
  shell.querySelectorAll('script').forEach((script) => script.remove())
  document.head.querySelector('style[data-shell]')?.remove()
  const style = shell.querySelector('style')!
  style.dataset.shell = ''
  document.head.append(style)
  document.body.replaceChildren(...shell.body.children)
}
export function mount(main: Child, layer?: Child) {
  install()
  unmount = mountCanvases(main, layer)
}

type Name = string | RegExp
type Role =
  | 'button'
  | 'checkbox'
  | 'combobox'
  | 'heading'
  | 'group'
  | 'img'
  | 'link'
  | 'textbox'
  | 'dialog'
  | 'region'
const within = (el: Element, selector: string) => el.closest(selector) !== null
/** Controls a user can reach. An open dialog makes the page behind it inert. */
export const all = (role: Role, name?: Name) =>
  page
    .getByRole(role, { name, exact: true })
    .elements()
    .filter((el) => !within(el, '[inert], [hidden]'))
/** Painted text, without the announcements for screen readers. */
const texts = (value: Name) =>
  page
    .getByText(value, { exact: true })
    .elements()
    .filter((el) => !within(el, '#live, [hidden]'))
export async function one(role: Role, name?: Name, index = 0) {
  await expect
    .poll(() => all(role, name).length, { message: String(name), timeout: 5000 })
    .toBeGreaterThan(index)
  return page.elementLocator(all(role, name).at(index)!)
}
export const click = async (name: Name, index = 0) => (await one('button', name, index)).click()
export const see = (value: Name) =>
  expect
    .poll(() => texts(value).length, { message: 'see ' + value, timeout: 5000 })
    .toBeGreaterThan(0)
export const gone = (value: Name) =>
  expect.poll(() => texts(value).length, { message: 'gone ' + value, timeout: 5000 }).toBe(0)
export const count = (role: Role, name: Name | undefined, total: number) =>
  expect
    .poll(() => all(role, name).length, { message: `${role} ${name}`, timeout: 5000 })
    .toBe(total)
export const shown = (role: Role, name?: Name) => one(role, name)
export const absent = (role: Role, name?: Name) => count(role, name, 0)
export const announced = () => document.getElementById('live')!.textContent
export const canvasOf = (id: 'stage' | 'layer') =>
  document.getElementById(id)!.querySelector('canvas')!
/** Click the picture itself, for places that have no control. */
export const tap = (id: 'stage' | 'layer', x: number, y: number) =>
  page.elementLocator(canvasOf(id)).click({ position: { x, y } })
/** Kinyo leaves pointer input for a select to the canvas below its mirrored element. */
export async function openMenu(name?: Name, id: 'stage' | 'layer' = 'stage') {
  const { x, y, width, height } = (await one('combobox', name)).element().getBoundingClientRect()
  await tap(id, x + width / 2, y + height / 2)
}
export const wheel = (deltaY: number, id: 'stage' | 'layer' = 'stage') =>
  canvasOf(id).dispatchEvent(
    new WheelEvent('wheel', {
      deltaY,
      clientX: 700,
      clientY: 500,
      bubbles: true,
      cancelable: true,
    }),
  )

/** Kinyo opens one native editor over the focused field. */
export const editor = () => document.activeElement as HTMLTextAreaElement
export async function focus(name: string) {
  // While a field is edited, the editor itself is the accessible text box.
  if (editor().getAttribute('aria-label') === name) return editor()
  await (await one('textbox', name)).click()
  await expect.poll(() => editor().getAttribute('aria-label'), { timeout: 5000 }).toBe(name)
  return editor()
}
export async function type(value: string) {
  await userEvent.fill(editor(), value)
}
export async function fill(name: string, value: string) {
  await focus(name)
  await type(value)
}
/** Password fields stay out of the accessibility mirror. Reach them from the field before. */
export async function fillAfter(name: string, value: string) {
  const before = await focus(name)
  await userEvent.keyboard('{Tab}')
  await expect.poll(editor).not.toBe(before)
  await type(value)
}
export const holds = (name: string, value: string) =>
  expect.poll(async () => (await focus(name)).value, { timeout: 5000 }).toBe(value)
export const press = (keys: string) => userEvent.keyboard(keys)
/** Everything a page script or assistive tool could read. */
export const exposed = () => document.documentElement.outerHTML
