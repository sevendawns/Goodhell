import { once } from 'node:events'
// Windows can allocate 5060 (SIP), 6000 (X11), etc. to an ephemeral
// listener. Fetch clients reject these before reaching our local HTTP server.
// Discard only our own as-yet-unadvertised listener and let the OS pick again.
const reserved = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080,
])
export function usablePort(port) {
  return Number.isInteger(port) && port > 1023 && port <= 65535 && !reserved.has(port)
}
export async function listenLocal(server, port = 0) {
  for (let i = 0; i < 12; i++) {
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
    const bound = server.address().port
    if (port || usablePort(bound)) return bound
    await new Promise(resolve => server.close(resolve))
  }
  throw Error('没有可用的本机端口。')
}
