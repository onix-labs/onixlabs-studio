import { decodeRegistryExport } from './node-browser-probe';

describe('decodeRegistryExport', () => {
  it('readsTheUtf16FileRegExportWrites_withCharactersOutsideAnyCodePage', () => {
    const text: string = '@="C:\\\\Users\\\\Zoë 李\\\\browser.exe"';
    const bytes: Uint8Array = new Uint8Array([0xff, 0xfe, ...Buffer.from(text, 'utf16le')]);

    expect(decodeRegistryExport(bytes)).toBe(text);
  });

  it('readsUtf8WithoutAByteOrderMark', () => {
    expect(decodeRegistryExport(new TextEncoder().encode('@="Zoë"'))).toBe('@="Zoë"');
  });
});
