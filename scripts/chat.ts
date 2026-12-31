import { startChat } from '../server/shared'

const host = await startChat(process.env)
console.log('Friday Chat listening on port', host.port)
const signals = ['SIGINT', 'SIGTERM'] as const
let closing = false
function stop() {
  if (closing) return
  closing = true
  for (const signal of signals) process.off(signal, stop)
  void host.close()
}
for (const signal of signals) process.once(signal, stop)
