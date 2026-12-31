export type Codec = {
  seal(label: string, value: unknown): Uint8Array
  open<T>(label: string, data: Uint8Array): T
}
