// Drive the Motmot interface in Playwright. The app ships without Motmot's semantic mirror, so
// each context asks for it. The mirror lists the controls on screen, and one native editor
// opens over the focused field.
export const mirror = (context) =>
  context.addInitScript(() => Object.assign(window, { fridaySemantics: true }))

const exact = (name) => ({ name, exact: true })
const editor = (page) => page.locator('textarea:focus')

export const button = (page, name) => page.getByRole('button', exact(name))
/** A conversation row is named after its title, badge and preview. */
export const row = (page, title) => page.getByRole('button', { name: new RegExp(`^${title}，`) })
/** Message text, without the preview in the sidebar. */
export const message = (page, text) =>
  page.locator('#stage p, #stage pre').filter({ hasText: text }).first()

export async function focus(page, name) {
  const input = editor(page)
  const label = (await input.count()) ? await input.getAttribute('aria-label') : undefined
  if (label !== name) {
    await page.getByRole('textbox', exact(name)).click()
    await page.locator(`textarea:focus[aria-label="${name}"]`).waitFor({ state: 'attached' })
  }
  return input
}
export async function fill(page, name, value) {
  await (await focus(page, name)).fill(value, { force: true })
}
/** Password fields stay out of the mirror, so reach them with Tab from the field before. */
export async function fillAfter(page, name, value) {
  const label = await focus(page, name).then((input) => input.getAttribute('aria-label'))
  await page.keyboard.press('Tab')
  await page.locator(`textarea:focus:not([aria-label="${label}"])`).waitFor({ state: 'attached' })
  await editor(page).fill(value, { force: true })
}
export async function read(page, name) {
  return (await focus(page, name)).inputValue()
}
export async function submit(page, name, value) {
  await fill(page, name, value)
  await page.keyboard.press('Enter')
}
