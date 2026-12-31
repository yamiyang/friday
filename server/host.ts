import { startChat as serve } from './shared'
import { createPersonal, type PersonalOptions } from './personal'

export function startChat(env: NodeJS.ProcessEnv, root: string, options: PersonalOptions = {}) {
  return serve(
    env,
    root,
    env.FRIDAY_PERSONAL === '1' ? (launch) => createPersonal(launch, options) : undefined,
  )
}
