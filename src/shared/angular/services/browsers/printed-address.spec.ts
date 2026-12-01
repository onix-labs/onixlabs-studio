import {
  localAddressIn,
  portOf,
  PrintedAddressScanner,
  stripTerminalCodes,
} from './printed-address';

describe('localAddressIn', () => {
  it('readsVitesColouredLocalLine', () => {
    const line: string =
      '  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m';

    expect(localAddressIn(line)).toBe('http://localhost:5173/');
  });

  it('readsNextAndAspNetCoreLines', () => {
    expect(localAddressIn('   - Local:        http://localhost:3000')).toBe(
      'http://localhost:3000/',
    );
    expect(localAddressIn('      Now listening on: https://127.0.0.1:7001.')).toBe(
      'https://127.0.0.1:7001/',
    );
  });

  it('opensAServerOnEveryInterface_asLocalhost', () => {
    expect(localAddressIn('Serving on http://0.0.0.0:8000/ (Press CTRL+C to quit)')).toBe(
      'http://localhost:8000/',
    );
    expect(localAddressIn('listening at http://[::]:4000')).toBe('http://localhost:4000/');
  });

  it('readsTheVisibleTextOfAnOsc8Hyperlink', () => {
    expect(
      localAddressIn(
        'Local: \u001b]8;;http://localhost:4321/\u0007http://localhost:4321/\u001b]8;;\u0007',
      ),
    ).toBe('http://localhost:4321/');
  });

  it('skipsAddressesThatAreNotOnThisComputer', () => {
    expect(localAddressIn('See https://vitejs.dev/config/ for more')).toBeUndefined();
    expect(localAddressIn('Docs at https://vitejs.dev, served at http://localhost:5173/')).toBe(
      'http://localhost:5173/',
    );
    expect(localAddressIn('  ➜  Network: use --host to expose')).toBeUndefined();
  });
});

describe('stripTerminalCodes', () => {
  it('leavesTheTextAsItReads', () => {
    expect(stripTerminalCodes('\u001b[1;32mready\u001b[0m in \u001b]0;title\u0007 1s')).toBe(
      'ready in  1s',
    );
  });
});

describe('portOf', () => {
  it('readsTheNamedPort_orTheSchemesOwn', () => {
    expect(portOf('http://localhost:5173/')).toBe(5173);
    expect(portOf('http://localhost/')).toBe(80);
    expect(portOf('https://localhost/')).toBe(443);
    expect(portOf('nonsense')).toBeUndefined();
  });
});

describe('PrintedAddressScanner', () => {
  it('readsALineOnlyOnceItEnds_howeverTheOutputIsSplit', () => {
    const scanner: PrintedAddressScanner = new PrintedAddressScanner();

    expect(scanner.feed('  VITE v5 ready\r\n  ➜  Local:   http://local')).toBeUndefined();
    expect(scanner.feed('host:51')).toBeUndefined();
    expect(scanner.feed('73/\r\n')).toBe('http://localhost:5173/');
  });

  it('dropsAnOverlongUnfinishedLine', () => {
    const scanner: PrintedAddressScanner = new PrintedAddressScanner();

    scanner.feed(`http://localhost:1/${'a'.repeat(5000)}`);

    expect(scanner.feed('\n')).toBeUndefined();
  });
});
