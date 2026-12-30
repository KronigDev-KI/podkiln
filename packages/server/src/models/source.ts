import dns from 'node:dns';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { PodkilnError } from '@podkiln/shared';
import { Agent, fetch } from 'undici';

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
export const isHome = (ip: string) => isIP(ip) !== 0 && HOME.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');

/** Whether an address leads only to this machine or a private network right now. */
export async function leadsHome(url: URL): Promise<boolean> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return isHome(host);
  const found = await lookup(host, { all: true }).catch(() => []);
  return found.length > 0 && found.every((a) => isHome(a.address));
}

const intoYourNetwork = () => new PodkilnError('source_unreachable', 'The source sends us into your own network');

/** Looks up names when connecting. A name can lead somewhere else each time, so this is where it counts. */
const lookupOnly =
  (home: boolean): LookupFunction =>
  (host, options, done) =>
    dns.lookup(host, { ...options, all: true }, (error, found) => {
      if (error) return done(error, []);
      if (found.length === 0 || found.some((a) => isHome(a.address) !== home))
        return done(
          home ? new PodkilnError('source_unreachable', 'The source changes its address') : intoYourNetwork(),
          [],
        );
      if (options.all) return done(null, found);
      done(null, found[0]?.address ?? '', found[0]?.family);
    });

// Over HTTP/2 all parts of a file would share one connection, and with it one speed limit.
const HOME_ONLY = new Agent({ allowH2: false, connect: { lookup: lookupOnly(true) } });
const OUTSIDE = new Agent({ allowH2: false, connect: { lookup: lookupOnly(false) } });

type Init = {
  headers: Record<string, string>;
  signal: AbortSignal;
  /** Whether the address was in the home network when the download began. Looked up here if missing. */
  home?: boolean;
};

/**
 * Loads from an address somebody entered. It may lie in the home network, but a
 * server on the internet must not send us there: it would use Podkiln to reach
 * devices it cannot reach itself.
 */
export async function fetchSource(address: string, { headers, signal, home }: Init): Promise<Response> {
  let url = new URL(address);
  let allowed = home ?? (await leadsHome(url));
  const sent = { ...headers };
  for (let hop = 0; hop < 10; hop++) {
    // Names are checked when connecting, plain IP addresses are never looked up.
    if (!allowed && isHome(url.hostname.replace(/^\[|\]$/g, ''))) throw intoYourNetwork();
    const res = await fetch(url, {
      headers: sent,
      signal,
      redirect: 'manual',
      dispatcher: allowed ? HOME_ONLY : OUTSIDE,
    }).catch((e) => {
      throw e.cause instanceof PodkilnError ? e.cause : e;
    });
    const to = res.headers.get('location');
    // The same class as the built-in one, only with types of its own.
    if (![301, 302, 303, 307, 308].includes(res.status) || !to) return res as unknown as Response;
    void res.body?.cancel().catch(() => {});
    const next = URL.canParse(to, url.href) ? new URL(to, url.href) : null;
    if (!next || !/^https?:$/.test(next.protocol))
      throw new PodkilnError('source_unreachable', 'The source sends us to an address that cannot be used');
    // Once a server on the internet has a say, there is no way back.
    allowed &&= await leadsHome(next);
    if (next.origin !== url.origin) delete sent.authorization;
    url = next;
  }
  throw new PodkilnError('source_unreachable', 'The source sends us on again and again');
}
