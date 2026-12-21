import { describe, expect, it } from 'vitest';
import { APACHE_LICENCE_FIXTURE } from './apache-licence-fixture';
import { describeLicence, StudioLicence } from './studio-licence';
import { STUDIO_LICENCE_TEXT } from './studio-licence-text';

const MIT: string = `MIT License

Copyright (c) 2026 Example Ltd

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software.
`;

describe('describeLicence', () => {
  it('anMitFile_isNamedByItsHeading_andCreditsItsHolder', () => {
    const licence: StudioLicence = describeLicence(MIT);

    expect(licence.title).toBe('MIT License');
    expect(licence.copyright).toEqual(['Copyright (c) 2026 Example Ltd']);
  });

  it('theWholeApacheLicence_isNamedWithItsVersion', () => {
    expect(describeLicence(APACHE_LICENCE_FIXTURE).title).toBe(
      'Apache License, Version 2.0, January 2004',
    );
  });

  // The terms speak of "copyright notice" and "copyright license" at the start of lines, and the
  // appendix carries a blank template: none of them is a holder.
  it('theWholeApacheLicence_unfilled_namesNoHolder', () => {
    expect(describeLicence(APACHE_LICENCE_FIXTURE).copyright).toEqual([]);
  });

  it('theWholeApacheLicence_withItsAppendixFilledIn_namesTheHolderOnly', () => {
    const filled: string = APACHE_LICENCE_FIXTURE.replace(
      'Copyright [yyyy] [name of copyright owner]',
      'Copyright 2027 ONIXLABS LIMITED',
    );

    expect(describeLicence(filled).copyright).toEqual(['Copyright 2027 ONIXLABS LIMITED']);
  });

  it('aHolderWrittenWithTheSymbol_isNamed', () => {
    expect(describeLicence('MIT License\n\nCopyright © 2026 Example Ltd\n').copyright).toEqual([
      'Copyright © 2026 Example Ltd',
    ]);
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
