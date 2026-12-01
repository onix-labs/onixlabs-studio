import * as net from 'node:net';
import { webAddress } from '@shared/api/browsers';

/**
 * Holds how long a connection attempt may take before the address counts as not listening yet.
 */
const CONNECT_TIMEOUT_MS: number = 750;

/**
 * Describes where a loopback web address connects to.
 */
export interface LoopbackEndpoint {
  /**
   * Gets the host to connect to.
   */
  readonly host: string;

  /**
   * Gets the port to connect to.
   */
  readonly port: number;
}

/**
 * Reads where a web address on this computer connects to. Only `localhost`, `127.0.0.0/8` and `[::1]`
 * are this computer: a run's browser waits on its own program's server, and the renderer cannot use
 * this to reach anywhere else.
 * @param url The address, from an untrusted source.
 * @returns Returns the endpoint, or undefined when the address is not a web address on this computer.
 */
export function loopbackEndpoint(url: unknown): LoopbackEndpoint | undefined {
  const address: string | undefined = webAddress(url);
  if (address === undefined) {
    return undefined;
  }
  const parsed: URL = new URL(address);
  const host: string = parsed.hostname;
  const isLoopback: boolean =
    host === 'localhost' || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  if (!isLoopback) {
    return undefined;
  }
  const port: number =
    parsed.port.length > 0 ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  return { host: host === '[::1]' ? '::1' : host, port };
}

/**
 * Answers whether a web address on this computer accepts connections yet.
 * @param url The address, from an untrusted source.
 * @returns Returns a promise of true when a connection was accepted; false otherwise, and for any
 * address that is not on this computer.
 */
export function isListening(url: unknown): Promise<boolean> {
  const endpoint: LoopbackEndpoint | undefined = loopbackEndpoint(url);
  if (endpoint === undefined) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve: (listening: boolean) => void): void => {
    const socket: net.Socket = net.connect({ host: endpoint.host, port: endpoint.port });
    const finish: (listening: boolean) => void = (listening: boolean): void => {
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS, (): void => finish(false));
    socket.once('connect', (): void => finish(true));
    socket.once('error', (): void => finish(false));
  });
}
