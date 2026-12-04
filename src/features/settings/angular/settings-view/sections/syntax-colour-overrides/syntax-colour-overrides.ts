import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { ColourField } from '@shared/angular/components/forms/colour-field/colour-field';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { SettingRow } from '@shared/angular/components/forms/setting-row/setting-row';
import { Icon } from '@shared/angular/icons/icon';
import { LanguageInfo, Monaco } from '@shared/angular/services/monaco/monaco';
import {
  LanguageSyntaxColours,
  SYNTAX_COLOUR_CATEGORIES,
  SyntaxColourCategory,
  SyntaxColourOverrides,
  themeColourOf,
  withoutSyntaxLanguage,
  withSyntaxColour,
  withSyntaxLanguage,
} from '@shared/angular/services/monaco/syntax-colour-overrides';
import type { SyntaxTheme } from '@shared/angular/services/monaco/syntax-theme';
import { Settings } from '@shared/angular/services/settings/settings';
import { SETTINGS_BY_KEY } from '@shared/angular/services/settings/settings-registry';
import type { SettingDef } from '@shared/angular/services/settings/settings-schema';
import { Theme } from '@shared/angular/services/theme/theme';

/**
 * Holds the registry's entry for the setting, whose title and description the row shows, so the text
 * is written — and translated — once.
 */
const SETTING: SettingDef | undefined = SETTINGS_BY_KEY.get('textEditor.syntaxColours.languages');

/**
 * Holds the name of each kind of code, as listed.
 */
const CATEGORY_LABELS: Readonly<Record<SyntaxColourCategory, string>> = {
  keywords: $localize`:A kind of code a language's own colour can be set for:Keywords`,
  strings: $localize`:A kind of code a language's own colour can be set for, text in quotes:Strings`,
  comments: $localize`:A kind of code a language's own colour can be set for:Comments`,
  numbers: $localize`:A kind of code a language's own colour can be set for:Numbers`,
  types: $localize`:A kind of code a language's own colour can be set for, such as classes:Types`,
  functions: $localize`:A kind of code a language's own colour can be set for, including methods:Functions`,
  variables: $localize`:A kind of code a language's own colour can be set for, including parameters:Variables`,
};

/**
 * One kind of code in a listed language: its colour, and the theme's beside it.
 */
interface ColourCell {
  /**
   * Gets the kind.
   */
  readonly category: SyntaxColourCategory;

  /**
   * Gets the kind's name.
   */
  readonly label: string;

  /**
   * Gets the language's own colour for it, or null when it uses the theme's.
   */
  readonly colour: string | null;

  /**
   * Gets the colour the theme in force gives it, shown while the language has none of its own.
   */
  readonly themeColour: string | null;

  /**
   * Gets the label read out by its colour field.
   */
  readonly fieldLabel: string;

  /**
   * Gets the label read out by its button that goes back to the theme's colour.
   */
  readonly resetLabel: string;
}

/**
 * One listed language and its colours.
 */
interface LanguageRow {
  /**
   * Gets the Monaco language identifier.
   */
  readonly language: string;

  /**
   * Gets the language's display name.
   */
  readonly name: string;

  /**
   * Gets its kinds of code.
   */
  readonly cells: readonly ColourCell[];

  /**
   * Gets the label read out by its remove button.
   */
  readonly removeLabel: string;
}

/**
 * Represents Syntax Colours by Language on Settings › Code › Appearance (#1003): a list of languages,
 * each using the syntax colour theme until given a colour of its own for keywords, strings, comments,
 * numbers, types, functions or variables. A language's colours apply in light and dark mode, over
 * whichever theme is in force, and reach every editor, diff, Markdown fence and transcript code block
 * at once; nothing else is recoloured. The list is a setting, so it travels with Export and Import.
 */
@Component({
  selector: 'app-syntax-colour-overrides',
  imports: [Button, ColourField, Dropdown, SettingRow],
  templateUrl: './syntax-colour-overrides.html',
  styleUrls: ['../section.scss', './syntax-colour-overrides.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SyntaxColourOverridesSection {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the row's title.
   */
  protected readonly title: string = SETTING?.title ?? '';

  /**
   * Gets the row's description.
   */
  protected readonly description: string = SETTING?.description ?? '';

  /**
   * Holds the settings the colours are kept in.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the Monaco service, which knows the languages and reads the setting.
   */
  private readonly monaco: Monaco = inject(Monaco);

  /**
   * Holds the theme service, which says the mode on screen and so the theme whose colours are shown.
   */
  private readonly theme: Theme = inject(Theme);

  /**
   * Holds the language picked to add, or empty while none is.
   */
  protected readonly languageDraft: WritableSignal<string> = signal<string>('');

  /**
   * Gets the colours by language, as the editor reads them.
   */
  private readonly overrides: Signal<SyntaxColourOverrides> = computed((): SyntaxColourOverrides =>
    this.monaco.syntaxColourOverrides(),
  );

  /**
   * Gets the languages whose code can have colours of its own, by identifier.
   */
  private readonly colourable: Signal<ReadonlyMap<string, string>> = computed(
    (): ReadonlyMap<string, string> =>
      new Map<string, string>(
        this.monaco
          .colourableLanguages()
          .map((language: LanguageInfo): [string, string] => [language.id, language.name]),
      ),
  );

  /**
   * Gets the languages that can be added: every one not listed yet.
   */
  protected readonly languages: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] => {
      const listed: SyntaxColourOverrides = this.overrides();
      return [...this.colourable()]
        .filter(([id]: [string, string]): boolean => !(id in listed))
        .map(([id, name]: [string, string]): DropdownOption => ({ value: id, label: name }));
    },
  );

  /**
   * Gets the listed languages, by name, each with its kinds of code.
   */
  protected readonly rows: Signal<readonly LanguageRow[]> = computed((): readonly LanguageRow[] => {
    const theme: SyntaxTheme = this.monaco.syntaxThemes()[this.theme.resolvedMode()];
    const names: ReadonlyMap<string, string> = this.colourable();
    return Object.entries(this.overrides())
      .map(([language, colours]: [string, LanguageSyntaxColours]): LanguageRow => {
        const name: string = names.get(language) ?? language;
        return {
          language,
          name,
          removeLabel: $localize`:Accessible label of the button removing a language's own syntax colours:Remove the colours for ${name}:language:`,
          cells: SYNTAX_COLOUR_CATEGORIES.map((category: SyntaxColourCategory): ColourCell => {
            const label: string = CATEGORY_LABELS[category];
            return {
              category,
              label,
              colour: colours[category] ?? null,
              themeColour: themeColourOf(theme, category),
              fieldLabel: $localize`:Accessible label of a colour field, for example Keywords in C#:${label}:kind: in ${name}:language:`,
              resetLabel: $localize`:Accessible label of the button that goes back to the theme's colour, for example Keywords in C#:Use the theme for ${label}:kind: in ${name}:language:`,
            };
          }),
        };
      })
      .sort((a: LanguageRow, b: LanguageRow): number => a.name.localeCompare(b.name));
  });

  /**
   * Initializes a new instance of the {@link SyntaxColourOverridesSection} class, loading Monaco once
   * the row is drawn, so the language list offers every language it knows rather than only Studio's
   * own.
   */
  public constructor() {
    afterNextRender((): void => {
      // The list fills in when the load finishes; a failed load leaves Studio's own languages, which
      // the editor logs, so nothing more is owed here.
      void this.monaco.ensureLoaded().catch((): void => undefined);
    });
  }

  /**
   * Lists the picked language, using the theme until a colour is set, and clears the picker.
   */
  protected add(): void {
    const language: string = this.languageDraft();
    if (language === '') {
      return;
    }
    this.save(withSyntaxLanguage(this.overrides(), language));
    this.languageDraft.set('');
  }

  /**
   * Sets one kind of a language's colours, or sends it back to the theme's.
   * @param language The language.
   * @param category The kind.
   * @param colour The colour, as `#rrggbb`, or null for the theme's.
   */
  protected setColour(
    language: string,
    category: SyntaxColourCategory,
    colour: string | null,
  ): void {
    this.save(withSyntaxColour(this.overrides(), language, category, colour));
  }

  /**
   * Removes a language, so its code uses the theme again.
   * @param language The language.
   */
  protected remove(language: string): void {
    this.save(withoutSyntaxLanguage(this.overrides(), language));
  }

  /**
   * Saves the colours.
   * @param overrides The colours by language.
   */
  private save(overrides: SyntaxColourOverrides): void {
    this.settings.set('textEditor.syntaxColours.languages', overrides);
  }
}
