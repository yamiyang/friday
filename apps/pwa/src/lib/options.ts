export interface OptionsSpec {
  question: string
  choices: string[]
  multiple: boolean
}

export type OptionsReplyHandler = (text: string) => Promise<boolean>

/** A bounded, data-only contract. Unknown properties never become actions or commands. */
export function parseOptions(source: string): OptionsSpec | null {
  // Enough for every allowed string even when each character uses a JSON Unicode escape.
  if (source.length > 16_384) return null
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (Object.keys(record).some((key) => key !== 'question' && key !== 'choices' && key !== 'multiple')) return null
  const { question, choices, multiple } = record
  if (typeof question !== 'string' || !question.trim() || question.length > 300) return null
  if (!Array.isArray(choices) || choices.length < 2 || choices.length > 8) return null
  if (choices.some((choice) => typeof choice !== 'string' || !choice.trim() || choice.length > 200)) return null
  if (new Set(choices.map((choice: string) => choice.trim())).size !== choices.length) return null
  if (Object.hasOwn(record, 'multiple') && typeof multiple !== 'boolean') return null
  return { question, choices: [...choices], multiple: multiple === true }
}
