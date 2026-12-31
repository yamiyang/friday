import { Element, Muser, RootRenderer } from 'muser'
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'

// A Muser root with a native display list. Only committed inputs reach the scene.
// React reconciles its output in place, preserving selection, focus and IME composition.
export function scene<P extends object, S extends Record<string, unknown>>(
  initial: (input: P) => S,
  draw: (input: P, state: Readonly<S>, patch: (change: Partial<S>) => void) => ReactElement,
) {
  class NativeScene extends Element<{ input: P }> {
    readonly app = new Muser([this])
    declare state: S
    private commit: (tree: ReactElement) => void
    constructor(input: P, commit: (tree: ReactElement) => void) {
      super()
      this.state = initial(input)
      this.commit = commit
    }
    private patch = (change: Partial<S>) => {
      if (this.disposed) return
      void this.setState(change)
      // Controlled fields must see their new value before the input event returns.
      this.app.flush()
    }
    override render() {
      return new RootRenderer(() => this.commit(draw(this.props.input, this.state, this.patch)))
    }
  }
  return function Scene(input: P) {
    const [frame, commit] = useState<ReactElement | null>(null)
    const root = useRef<Muser>(null)
    useLayoutEffect(() => {
      const app = new NativeScene(input, commit).app
      root.current = app
      return () => app.destroy()
    }, [])
    useLayoutEffect(() => root.current!.render({ input }), [input])
    return frame
  }
}
