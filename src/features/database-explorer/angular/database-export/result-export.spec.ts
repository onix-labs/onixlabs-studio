// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import { DatabaseValue, ResultColumn } from '@shared/api/database-engine-protocol';
import { toCellText, toCsv, toJson, toMarkdown, toTsv, toXlsx, uniqueNames } from './result-export';

/**
 * One file read back out of a zip archive.
 */
interface ZipFile {
  readonly name: string;
  readonly text: string;
  readonly crc: number;
  readonly method: number;
}

/**
 * Reads a zip archive the way an unzipper does: from the end-of-central-directory record, through
 * the central directory, to each file's local header and its deflated data.
 * @param bytes The archive.
 * @returns Returns its files, by name.
 */
function unzip(bytes: Uint8Array): ReadonlyMap<string, ZipFile> {
  const view: DataView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder: TextDecoder = new TextDecoder();
  const end: number = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count: number = view.getUint16(end + 10, true);
  let at: number = view.getUint32(end + 16, true);
  const files: Map<string, ZipFile> = new Map<string, ZipFile>();
  for (let index: number = 0; index < count; index++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const method: number = view.getUint16(at + 10, true);
    const crc: number = view.getUint32(at + 16, true);
    const compressed: number = view.getUint32(at + 20, true);
    const size: number = view.getUint32(at + 24, true);
    const nameLength: number = view.getUint16(at + 28, true);
    const local: number = view.getUint32(at + 42, true);
    const name: string = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    expect(view.getUint32(local, true)).toBe(0x04034b50);
    const start: number = local + 30 + view.getUint16(local + 26, true);
    const data: Buffer = inflateRawSync(bytes.subarray(start, start + compressed));
    expect(data.length).toBe(size);
    files.set(name, { name, text: data.toString('utf8'), crc, method });
    at += 46 + nameLength;
  }
  return files;
}

/**
 * Computes a CRC-32 independently of the code under test, bit by bit.
 * @param text The text, as UTF-8.
 * @returns Returns the checksum.
 */
function crcOf(text: string): number {
  let crc: number = 0xffffffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc ^= byte;
    for (let bit: number = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Builds a workbook and reads back its sheet.
 * @param columns The columns.
 * @param rows The rows.
 * @returns Returns the sheet's XML.
 */
async function sheetOf(
  columns: readonly ResultColumn[],
  rows: readonly (readonly DatabaseValue[])[],
): Promise<string> {
  return unzip(await toXlsx(columns, rows)).get('xl/worksheets/sheet1.xml')?.text ?? '';
}

const COLUMNS: readonly ResultColumn[] = [{ name: 'id', type: 'int4' }, { name: 'name' }];

describe('toCsv', () => {
  it('writesAHeaderThenARowPerLine_eachEndingInCrLf', () => {
    expect(
      toCsv(COLUMNS, [
        [1, 'Ada'],
        [2, 'Grace'],
      ]),
    ).toBe('id,name\r\n1,Ada\r\n2,Grace\r\n');
  });

  it('withNoRows_isTheHeaderAlone', () => {
    expect(toCsv(COLUMNS, [])).toBe('id,name\r\n');
  });

  it('quotesAFieldHoldingACommaAQuoteOrALineBreak_doublingItsQuotes', () => {
    expect(
      toCsv(
        [{ name: 'a,b' }, { name: 'plain' }],
        [
          ['say "hi"', 'one\ntwo'],
          ['carriage\rreturn', 'fine'],
        ],
      ),
    ).toBe('"a,b",plain\r\n"say ""hi""","one\ntwo"\r\n"carriage\rreturn",fine\r\n');
  });

  it('writesANullCellEmpty_notAsTheGridsNull', () => {
    expect(toCsv(COLUMNS, [[null, 'NULL']])).toBe('id,name\r\n,NULL\r\n');
  });

  it('writesTypedCellsAsTheGridShowsThem', () => {
    const row: readonly DatabaseValue[] = [
      true,
      { type: 'bigint', value: '9007199254740993' },
      { type: 'temporal', value: '2026-10-27T10:00:00Z' },
      { type: 'json', value: { a: 1 } },
      { type: 'list', items: [1, 'x'] },
    ];

    expect(
      toCsv(
        row.map((_: DatabaseValue, index: number): ResultColumn => ({ name: `c${index}` })),
        [row],
      ),
    ).toBe('c0,c1,c2,c3,c4\r\ntrue,9007199254740993,2026-10-27T10:00:00Z,"{""a"":1}","[1, x]"\r\n');
  });
});

describe('toXlsx', () => {
  it('zipsTheSmallestWorkbookASpreadsheetOpens_eachPartDeflatedWithItsCrc', async () => {
    const files: ReadonlyMap<string, ZipFile> = unzip(await toXlsx(COLUMNS, [[1, 'Ada']]));

    expect([...files.keys()]).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
    ]);
    for (const file of files.values()) {
      expect(file.method).toBe(8);
      expect(file.crc).toBe(crcOf(file.text));
      expect(file.text.startsWith('<?xml')).toBe(true);
    }
    expect(files.get('[Content_Types].xml')?.text).toContain('/xl/worksheets/sheet1.xml');
    expect(files.get('xl/workbook.xml')?.text).toContain('<sheet name="Results"');
    expect(files.get('xl/styles.xml')?.text).toContain('<font><b/>');
  });

  it('writesTheHeaderBoldAndFrozenAboveTheData', async () => {
    const sheet: string = await sheetOf(COLUMNS, []);

    expect(sheet).toContain(
      '<row r="1"><c t="inlineStr" s="1"><is><t xml:space="preserve">id</t></is></c>' +
        '<c t="inlineStr" s="1"><is><t xml:space="preserve">name</t></is></c></row>',
    );
    expect(sheet).toContain('ySplit="1"');
    expect(sheet).toContain('state="frozen"');
  });

  it('writesNumbersAsValues_andNullsEmpty', async () => {
    const sheet: string = await sheetOf(COLUMNS, [
      [42, null],
      [-1.5, null],
    ]);

    expect(sheet).toContain('<row r="2"><c><v>42</v></c><c/></row>');
    expect(sheet).toContain('<row r="3"><c><v>-1.5</v></c><c/></row>');
  });

  it('writesANonFiniteNumberAsText', async () => {
    const sheet: string = await sheetOf(
      [{ name: 'n' }],
      [[Number.NaN], [Number.POSITIVE_INFINITY]],
    );

    expect(sheet).toContain('<t xml:space="preserve">NaN</t>');
    expect(sheet).toContain('<t xml:space="preserve">Infinity</t>');
    expect(sheet).not.toContain('<v>NaN</v>');
  });

  it('writesBooleansAsBooleans', async () => {
    const sheet: string = await sheetOf([{ name: 'a' }, { name: 'b' }], [[true, false]]);

    expect(sheet).toContain('<row r="2"><c t="b"><v>1</v></c><c t="b"><v>0</v></c></row>');
  });

  it('writesABigIntegerAndAStringAsInlineText', async () => {
    const sheet: string = await sheetOf(COLUMNS, [
      [{ type: 'bigint', value: '9007199254740993' }, 'Ada'],
    ]);

    expect(sheet).toContain(
      '<row r="2"><c t="inlineStr"><is><t xml:space="preserve">9007199254740993</t></is></c>' +
        '<c t="inlineStr"><is><t xml:space="preserve">Ada</t></is></c></row>',
    );
  });

  it('escapesTextForXml', async () => {
    const sheet: string = await sheetOf([{ name: '<a & "b">' }], [['x < y & z > "w"']]);

    expect(sheet).toContain('&lt;a &amp; &quot;b&quot;&gt;');
    expect(sheet).toContain('x &lt; y &amp; z &gt; &quot;w&quot;');
  });

  it('dropsTheControlCharactersXmlCannotHold_keepingTabsAndLineBreaks', async () => {
    const sheet: string = await sheetOf(
      [{ name: 'n' }],
      [['a\u0000b\u0001c\u001Fd\tE\nF\rG\uFFFEH\uFFFF']],
    );

    expect(sheet).toContain('<t xml:space="preserve">abcd\tE\nF\rGH</t>');
  });

  it('keepsTextBeyondAsciiAsUtf8', async () => {
    const sheet: string = await sheetOf([{ name: 'n' }], [['café — 東京']]);

    expect(sheet).toContain('café — 東京');
  });
});

describe('toCsv options', () => {
  const columns: readonly { readonly name: string }[] = [{ name: 'a' }, { name: 'b' }];

  it('writes the delimiter chosen, quoting a field that holds it', () => {
    expect(toCsv(columns, [['x;y', 1]], { delimiter: ';' })).toBe('a;b\r\n"x;y";1\r\n');
    expect(toCsv(columns, [['x,y', 1]], { delimiter: '\t' })).toBe('a\tb\r\nx,y\t1\r\n');
  });

  it('leaves the header out when asked', () => {
    expect(toCsv(columns, [[1, 2]], { header: false })).toBe('1,2\r\n');
  });

  it('writes a NULL as the text chosen', () => {
    expect(toCsv(columns, [[null, 2]], { nullText: 'NULL' })).toBe('a,b\r\nNULL,2\r\n');
  });

  it('writes a formula as it was sent when the guard is turned off', () => {
    expect(toCsv(columns, [['=1+1', '@x']], { guardFormulas: false })).toBe('a,b\r\n=1+1,@x\r\n');
  });
});

describe('toCsv formula guard', () => {
  it('defusesTextAFormulaWouldStartWith_withAnApostrophe', () => {
    expect(
      toCsv([{ name: 'v' }], [['=SUM(A1)'], ['+A1'], ['-2+3'], ['@cmd'], ['plain'], ['a=b']]),
    ).toBe("v\r\n'=SUM(A1)\r\n'+A1\r\n'-2+3\r\n'@cmd\r\nplain\r\na=b\r\n");
  });

  it('defusesALeadingTabOrCarriageReturn_quotingTheFieldThatHoldsIt', () => {
    expect(toCsv([{ name: 'v' }], [['\t=1'], ['\r=1']])).toBe('v\r\n\'\t=1\r\n"\'\r=1"\r\n');
  });

  it('leavesNumbersBigIntegersAndBooleansAlone_evenWhenNegative', () => {
    expect(
      toCsv(
        [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
        [[-5, { type: 'bigint', value: '-9007199254740993' }, false]],
      ),
    ).toBe('a,b,c\r\n-5,-9007199254740993,false\r\n');
  });

  it('leavesTextThatIsAPlainNumberAlone_asPostgresSendsANumeric', () => {
    expect(toCsv([{ name: 'v' }], [['-5.00'], ['+1.5'], ['-1e3'], ['-.5'], ['-2+3']])).toBe(
      "v\r\n-5.00\r\n+1.5\r\n-1e3\r\n-.5\r\n'-2+3\r\n",
    );
  });

  it('leavesAMoneyOrIntervalColumnAlone_byItsType', () => {
    expect(
      toCsv(
        [
          { name: 'cost', type: 'money' },
          { name: 'took', type: 'interval' },
          { name: 'n', type: 'NUMERIC(10,2)' },
        ],
        [['-$5.00', '-01:00:00', '-5.00']],
      ),
    ).toBe('cost,took,n\r\n-$5.00,-01:00:00,-5.00\r\n');
  });

  it('leavesADateOrTimeAlone_asTheEngineTypedIt', () => {
    expect(toCsv([{ name: 'took' }], [[{ type: 'temporal', value: '-01:00:00' }]])).toBe(
      'took\r\n-01:00:00\r\n',
    );
  });

  it('stillDefusesAFormulaInATextColumn', () => {
    expect(toCsv([{ name: 'v', type: 'text' }], [['-2+3'], ['=1']])).toBe("v\r\n'-2+3\r\n'=1\r\n");
  });

  it('defusesAColumnNameToo', () => {
    expect(toCsv([{ name: '=cmd' }], [])).toBe("'=cmd\r\n");
  });
});

describe('toCsv text', () => {
  it('keepsUnicodeAsItIs', () => {
    expect(toCsv([{ name: 'naïve' }], [['日本語 😀'], ['Ærøskøbing']])).toBe(
      'naïve\r\n日本語 😀\r\nÆrøskøbing\r\n',
    );
  });

  it('writesABinaryValueInHex', () => {
    expect(toCsv([{ name: 'b' }], [[{ type: 'bytes', size: 3, preview: '00ff10' }]])).toBe(
      'b\r\n0x00ff10 (3 bytes)\r\n',
    );
  });
});

describe('toMarkdown', () => {
  it('writesAHeaderADividerAndOneLinePerRow', () => {
    expect(
      toMarkdown(COLUMNS, [
        [1, 'Ada'],
        [2, null],
      ]),
    ).toBe('| id | name |\n| --- | --- |\n| 1 | Ada |\n| 2 |  |\n');
  });

  it('keepsACellFromBreakingTheTable', () => {
    // A pipe would start a new column, a line break a new row.
    expect(toMarkdown(COLUMNS, [[1, 'a | b\nc\\d']])).toBe(
      '| id | name |\n| --- | --- |\n| 1 | a \\| b<br>c\\\\d |\n',
    );
  });

  it('writesANullAsTheTextItIsGiven', () => {
    expect(toMarkdown(COLUMNS, [[1, null]], 'NULL')).toContain('| 1 | NULL |');
  });

  it('escapesAColumnNameAsItDoesACell', () => {
    expect(toMarkdown([{ name: 'a|b' }], [])).toBe('| a\\|b |\n| --- |\n');
  });

  it('turnsEveryKindOfLineBreakIntoABreakTag', () => {
    expect(toMarkdown([{ name: 'v' }], [['a\r\nb\rc\nd']])).toContain('| a<br>b<br>c<br>d |');
  });

  it('withNoRows_isTheHeaderAndDividerAlone', () => {
    expect(toMarkdown(COLUMNS, [])).toBe('| id | name |\n| --- | --- |\n');
  });

  it('withNoColumns_isEmpty', () => {
    expect(toMarkdown([], [])).toBe('');
  });

  it('keepsUnicodeAsItIs', () => {
    expect(toMarkdown([{ name: '名前' }], [['😀']])).toBe('| 名前 |\n| --- |\n| 😀 |\n');
  });
});

describe('toTsv', () => {
  it('writesAHeaderAndATabBetweenCells_asASpreadsheetPastesIt', () => {
    expect(
      toTsv(COLUMNS, [
        [1, 'Ada'],
        [2, null],
      ]),
    ).toBe('id\tname\n1\tAda\n2\t\n');
  });

  it('turnsATabOrLineBreakInACellIntoASpace', () => {
    // The format cannot quote one, and either would shift every cell after it.
    expect(toTsv(COLUMNS, [[1, 'a\tb\r\nc']])).toBe('id\tname\n1\ta b c\n');
  });

  it('leavesTheHeaderOutWhenAsked', () => {
    expect(toTsv(COLUMNS, [[1, 'Ada']], '', false)).toBe('1\tAda\n');
  });

  it('writesANullAsTheTextItIsGiven_andLeavesAFormulaAsItIs', () => {
    // A copy is exactly what the grid holds: the CSV export's guard is no part of it.
    expect(toTsv(COLUMNS, [[null, '=1+1']], 'NULL', false)).toBe('NULL\t=1+1\n');
  });
});

describe('toCellText', () => {
  it('writesAValueAsTheGridShowsIt_andANullAsTheTextItIsGiven', () => {
    expect(toCellText('a\tb')).toBe('a\tb');
    expect(toCellText({ type: 'bigint', value: '12345678901234567890' })).toBe(
      '12345678901234567890',
    );
    expect(toCellText(null)).toBe('');
    expect(toCellText(null, 'NULL')).toBe('NULL');
  });
});

describe('toJson', () => {
  it('writes one object per row, a NULL staying null', () => {
    const text: string = toJson([{ name: 'a' }, { name: 'b' }], [[1, null]]);
    expect(JSON.parse(text)).toEqual([{ a: 1, b: null }]);
  });

  it('keepsNumbersAndBooleansTyped_andWritesWhatANumberCannotHoldAsAString', () => {
    const text: string = toJson(
      [{ name: 'n' }, { name: 'f' }, { name: 'b' }, { name: 'big' }, { name: 'dec' }],
      [[42, 1.5, true, { type: 'bigint', value: '9007199254740993' }, '12345.678900000000001']],
    );

    expect(JSON.parse(text)).toEqual([
      { n: 42, f: 1.5, b: true, big: '9007199254740993', dec: '12345.678900000000001' },
    ]);
    // The big integer is a string in the file, not a number rounded on the way in.
    expect(text).toContain('"big": "9007199254740993"');
  });

  it('writesANumberJsonHasNoLiteralFor_asAString', () => {
    expect(
      JSON.parse(
        toJson([{ name: 'a' }, { name: 'b' }, { name: 'c' }], [[NaN, Infinity, -Infinity]]),
      ),
    ).toEqual([{ a: 'NaN', b: 'Infinity', c: '-Infinity' }]);
  });

  it('writesBinaryInHex_andADateAsTheEngineSentIt', () => {
    expect(
      JSON.parse(
        toJson(
          [{ name: 'small' }, { name: 'large' }, { name: 'when' }],
          [
            [
              { type: 'bytes', size: 3, preview: '00ff10' },
              { type: 'bytes', size: 40, preview: '01'.repeat(16) },
              { type: 'temporal', value: '2026-11-30T23:00:00Z' },
            ],
          ],
        ),
      ),
    ).toEqual([
      { small: '0x00ff10', large: `0x${'01'.repeat(16)}…`, when: '2026-11-30T23:00:00Z' },
    ]);
  });

  it('givesARepeatedColumnNameASuffix_soNoValueIsLost', () => {
    expect(
      JSON.parse(toJson([{ name: 'id' }, { name: 'id' }, { name: 'id' }], [[1, 2, 3]])),
    ).toEqual([{ id: 1, id_2: 2, id_3: 3 }]);
  });

  it('keepsNestedValuesAsJson', () => {
    expect(
      JSON.parse(
        toJson(
          [{ name: 'j' }, { name: 'l' }],
          [
            [
              { type: 'json', value: { a: [1, 'x'] } },
              { type: 'list', items: [1, null, 'é'] },
            ],
          ],
        ),
      ),
    ).toEqual([{ j: { a: [1, 'x'] }, l: [1, null, 'é'] }]);
  });

  it('keepsUnicodeAsItIs', () => {
    const text: string = toJson([{ name: '名前' }], [['😀 café']]);

    expect(text).toContain('"名前": "😀 café"');
  });

  it('withNoRows_isAnEmptyArray', () => {
    expect(toJson(COLUMNS, [])).toBe('[]\n');
  });
});

describe('uniqueNames', () => {
  it('keepsTheFirstOfANameAndSuffixesEachRepeat', () => {
    expect(uniqueNames(['a', 'b', 'a', 'a'])).toEqual(['a', 'b', 'a_2', 'a_3']);
  });

  it('skipsASuffixAnotherColumnAlreadyHas', () => {
    expect(uniqueNames(['a', 'a', 'a_2'])).toEqual(['a', 'a_3', 'a_2']);
  });
});
