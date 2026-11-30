import { describe, expect, it } from 'vitest';
import { describeLicence, StudioLicence } from './studio-licence';
import { STUDIO_LICENCE_TEXT } from './studio-licence-text';

const MIT: string = `MIT License

Copyright (c) 2026 Example Ltd

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software.
`;

const APACHE: string = `
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   APPENDIX: How to apply the Apache License to your work.

      Copyright [yyyy] [name of copyright owner]

   Copyright 2027 EXAMPLE LIMITED
`;

describe('describeLicence', () => {
  it('anMitFile_isNamedByItsHeading_andCreditsItsHolder', () => {
    const licence: StudioLicence = describeLicence(MIT);

    expect(licence.title).toBe('MIT License');
    expect(licence.copyright).toEqual(['Copyright (c) 2026 Example Ltd']);
  });

  it('anApacheFile_isNamedWithItsVersion_andSkipsTheAppendixTemplate', () => {
    const licence: StudioLicence = describeLicence(APACHE);

    expect(licence.title).toBe('Apache License, Version 2.0, January 2004');
    expect(licence.copyright).toEqual(['Copyright 2027 EXAMPLE LIMITED']);
  });

  it('keepsTheWholeText', () => {
    expect(describeLicence(MIT).text).toContain('Permission is hereby granted');
  });
});

describe('STUDIO_LICENCE_TEXT', () => {
  it('isTheRepositorysLicenceFile_readAtBuildTime', () => {
    const licence: StudioLicence = describeLicence(STUDIO_LICENCE_TEXT);

    // Whatever the licence is, the file names it and names a holder; the dialog's own spec holds what
    // it shows to this.
    expect(licence.title.length).toBeGreaterThan(0);
    expect(licence.copyright.length).toBeGreaterThan(0);
  });
});
