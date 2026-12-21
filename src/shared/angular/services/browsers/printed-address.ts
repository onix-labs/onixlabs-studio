import { webAddress } from '@shared/api/browsers';

/**
 * Reading the address a program serves at from what it prints (#1060). Dev servers print it once they
 * are listening ("Local: http://localhost:5173/", "Now listening on: http://localhost:5000"), coloured,
 * and that line is the signal a run's browser waits for.
 */

/**
 * Holds the longest unfinished line kept between chunks; a longer one is no address line.
 */
const MAX_PENDING_LINE: number = 4096;

/**
 * Matches the escape sequences a terminal program colours and decorates its output with: control
 * sequences (colours, cursor moves), operating-system commands (titles, OSC 8 hyperlinks, whose visible
 * text stays) and the two-character escapes.
 */
const TERMINAL_CODES: RegExp =
  // eslint-disable-next-line no-control-regex -- escape sequences are exactly what is matched
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

/**
 * Matches a web address in plain text, up to the first space or quote.
 */
const ADDRESS: RegExp = /https?:\/\/[^\s'"<>`]+/g;

/**
 * Removes a terminal's escape sequences from text.
 * @param text The text as the program printed it.
 * @returns Returns the text as it reads.
 */
export function stripTerminalCodes(text: string): string {
  return text.replace(TERMINAL_CODES, '');
}

/**
 * Finds the first address on this computer in a line of output. Only an address on this computer
 * counts (`localhost`, `127.x.x.x`, `[::1]`, or a server listening on every interface, `0.0.0.0` or
 * `[::]`, which is opened as `localhost`): a program also prints links to its documentation, and those
 * are not what it serves.
 * @param line The line, escape sequences and all.
 * @returns Returns the address, or undefined when the line has none.
 */
export function localAddressIn(line: string): string | undefined {
  for (const match of stripTerminalCodes(line).matchAll(ADDRESS)) {
    const candidate: string = match[0].replace(/[.,;:!?)\]}]+$/, '');
    const address: string | undefined = webAddress(candidate);
    if (address === undefined) {
      continue;
    }
    const url: URL = new URL(address);
    if (url.hostname === '0.0.0.0' || url.hostname === '[::]') {
      url.hostname = 'localhost';
      return url.href;
    }
    if (
      url.hostname === 'localhost' ||
      url.hostname === '[::1]' ||
      /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(url.hostname)
    ) {
      return url.href;
    }
  }
  return undefined;
}

/**
 * Gets the port an address connects to, its scheme's own when it names none.
 * @param address The address.
 * @returns Returns the port, or undefined when the text is not an address.
 */
export function portOf(address: string): number | undefined {
  const parsed: string | undefined = webAddress(address);
  if (parsed === undefined) {
    return undefined;
  }
  const url: URL = new URL(parsed);
  return url.port.length > 0 ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
}

/**
 * Reads a program's output as it arrives, chunk by chunk, and reports the first address on this
 * computer it prints. Chunks split lines anywhere, so a line is read only once it ends.
 */
export class PrintedAddressScanner {
  /**
   * Holds the unfinished line the last chunk ended with.
   */
  private pending: string = '';

  /**
   * Reads the next chunk of output.
   * @param chunk The chunk, as the terminal received it.
   * @returns Returns the first address on this computer a line finished by this chunk holds, or
   * undefined when none does.
   */
  public feed(chunk: string): string | undefined {
    const lines: string[] = (this.pending + chunk).split(/\r\n|\r|\n/);
    const last: string = lines.pop() ?? '';
    this.pending = last.length > MAX_PENDING_LINE ? '' : last;
    for (const line of lines) {
      const address: string | undefined = localAddressIn(line);
      if (address !== undefined) {
        return address;
      }
    }
    return undefined;
  }
}
