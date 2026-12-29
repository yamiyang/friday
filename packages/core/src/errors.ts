export type FridayErrorCode =
  | 'invalid_key'
  | 'invalid_passphrase'
  | 'invalid_mnemonic'
  | 'invalid_pubkey'
  | 'invalid_message'
  | 'no_recipients'
  | 'unknown_conversation'
  | 'self_contact'

export class FridayError extends Error {
  readonly code: FridayErrorCode

  constructor(code: FridayErrorCode, message: string) {
    super(message)
    this.name = 'FridayError'
    this.code = code
  }
}
