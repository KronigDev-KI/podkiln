import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { PodkilnError } from '@podkiln/shared';

const HOME = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const)
  HOME.addSubnet(net, bits, 'ipv4');
HOME.addAddress('::', 'ipv6');
HOME.addAddress('::1', 'ipv6');
HOME.addSubnet('fc00::', 7, 'ipv6');
HOME.addSubnet('fe80::', 10, 'ipv6');

/** Whether an IP address belongs to this machine or a private network. */
export const isHome = (ip: string) => HOME.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');

async function leadsHome(url: URL): Promise<boolean> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return isHome(host);
  const found = await lookup(host, { all: true }).catch(() => []);
  return found.some((a) => isHome(a.address));
}

type Init = { headers: Record<string, string>; signal: AbortSignal };

/**
 * Loads from an address somebody entered. It may lie in the home network, but a
 * server on the internet must not send us there: it would use Podkiln to reach
 * devices it cannot reach itself.
 */
export async function fetchSource(address: string, { headers, signal }: Init): Promise<Response> {
  let url = new URL(address);
  const sent = { ...headers };
  for (let hop = 0; hop < 10; hop++) {
    const res = await fetch(url, { headers: sent, signal, redirect: 'manual' });
    const to = res.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(res.status) || !to) return res;
    void res.body?.cancel().catch(() => {});
    const next = URL.canParse(to, url.href) ? new URL(to, url.href) : null;
    if (!next || !/^https?:$/.test(next.protocol))
      throw new PodkilnError('source_unreachable', 'The source sends us to an address that cannot be used');
    if ((await leadsHome(next)) && !(await leadsHome(new URL(address))))
      throw new PodkilnError('source_unreachable', 'The source sends us into your own network');
    if (next.origin !== url.origin) delete sent.authorization;
    url = next;
  }
  throw new PodkilnError('source_unreachable', 'The source sends us on again and again');
}
