import UDP from 'embedded:io/socket/udp'
import DNS from 'dns'
import Parser from 'dns/parser'
import Serializer from 'dns/serializer'
import Timer from 'timer'

export const BRIDGE_HOST = 'zazen-heart.local'

export function isIPv4(host: string) {
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) && host.split('.').every((part) => Number(part) <= 255)
}

export function resolveBridge(onAddress: (address?: string) => void) {
  const id = 1 + Math.floor(Math.random() * 65535)
  let socket: UDP | undefined
  let timeout: ReturnType<typeof Timer.set> | undefined

  const close = () => {
    if (timeout !== undefined) Timer.clear(timeout)
    timeout = undefined
    const udp = socket
    socket = undefined
    udp?.close()
  }
  const finish = (address?: string) => {
    close()
    onAddress(address)
  }

  // A query from an ephemeral port requests a unicast legacy mDNS reply.
  // Match the transaction and the A record's name before opening HTTP.
  try {
    const query = new Serializer({ query: true, opcode: DNS.OPCODE.QUERY, id })
    query.add(DNS.SECTION.QUESTION, BRIDGE_HOST, DNS.RR.A, DNS.CLASS.IN)
    socket = new UDP({
      onReadable(count) {
        while (count-- && socket === this) {
          const buffer = this.read()
          if (!buffer || buffer.port !== 5353 || buffer.byteLength < 12) continue
          let address: string | undefined
          try {
            const packet = new Parser(buffer)
            if (packet.id !== id || !(packet.flags & 0x8000) || (packet.flags & 0x020f)) continue
            for (let i = 0; i < packet.answers; i++) {
              const answer = packet.answer(i)
              if (answer?.qtype === DNS.RR.A && (answer.qclass & 0x7fff) === DNS.CLASS.IN &&
                  answer.ttl > 0 && answer.qname.join('.').toLowerCase() === BRIDGE_HOST &&
                  typeof answer.rdata === 'string' && isIPv4(answer.rdata) && answer.rdata !== '0.0.0.0') {
                address = answer.rdata
                break
              }
            }
          } catch {
            // Ignore an invalid datagram and keep waiting for the answer.
          }
          if (address) finish(address)
        }
      },
    })
    timeout = Timer.set(() => finish(), 1000)
    socket.write(query.build(), '224.0.0.251', 5353)
  } catch {
    close()
    timeout = Timer.set(() => finish(), 1)
  }
  return close
}
