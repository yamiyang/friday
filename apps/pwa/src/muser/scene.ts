import { useReducer, type ReactElement } from 'react'

// All scenes share the same Muser stage. React only reconciles in-memory instances.
export function scene<P extends object, S extends Record<string, unknown>>(
  initial: (input: P) => S,
  draw: (input: P, state: Readonly<S>, patch: (change: Partial<S>) => void) => ReactElement,
) {
  return function Scene(input: P) {
    const [state, patch] = useReducer(
      (prev: S, change: Partial<S>) => ({ ...prev, ...change }),
      input,
      initial,
    )
    return draw(input, state, patch)
  }
}
