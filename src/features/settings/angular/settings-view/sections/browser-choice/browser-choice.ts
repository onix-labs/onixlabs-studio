import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnInit,
  Signal,
} from '@angular/core';
import {
  CUSTOM_BROWSER,
  sanitizeBrowserPath,
  SYSTEM_BROWSER,
  type BrowserInfo,
} from '@shared/api/browsers';
import { Button } from '@shared/angular/components/forms/button/button';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { SettingRow } from '@shared/angular/components/forms/setting-row/setting-row';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Icon } from '@shared/angular/icons/icon';
import { Browsers } from '@shared/angular/services/browsers/browsers';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';
import { SETTINGS_BY_KEY } from '@shared/angular/services/settings/settings-registry';
import type { SettingDef } from '@shared/angular/services/settings/settings-schema';

/**
 * Represents Settings › Application › Browser (#1060): the browser every web address Studio opens goes
 * to. It offers the system's default, each browser found on the machine (looked for again as the page
 * opens, so one installed since Studio started is there), and Other, a program the user chooses or
 * types.
 */
@Component({
  selector: 'app-browser-choice',
  imports: [Button, Dropdown, SettingRow, TextField],
  templateUrl: './browser-choice.html',
  styleUrls: ['../section.scss', './browser-choice.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BrowserChoice implements OnInit {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds the settings the choice is kept in.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the browsers found on the machine.
   */
  private readonly browsers: Browsers = inject(Browsers);

  /**
   * Holds the file system, whose dialog chooses a program.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Gets the Browser setting's registry entry, whose title and description the row shows.
   */
  private readonly browserDefinition: SettingDef | undefined =
    SETTINGS_BY_KEY.get('browser.browser');

  /**
   * Gets the Browser Program setting's registry entry.
   */
  private readonly pathDefinition: SettingDef | undefined =
    SETTINGS_BY_KEY.get('browser.customPath');

  /**
   * Gets the Browser row's title.
   */
  protected readonly browserTitle: string = this.browserDefinition?.title ?? '';

  /**
   * Gets the Browser row's description.
   */
  protected readonly browserDescription: string = this.browserDefinition?.description ?? '';

  /**
   * Gets the Browser Program row's title.
   */
  protected readonly pathTitle: string = this.pathDefinition?.title ?? '';

  /**
   * Gets the Browser Program row's description.
   */
  protected readonly pathDescription: string = this.pathDefinition?.description ?? '';

  /**
   * Gets the label of the button that opens the file dialog.
   */
  protected readonly chooseLabel: string = $localize`:Button that opens the file dialog to choose a browser program:Choose…`;

  /**
   * Gets the accessible name of the field a browser program's path is typed in.
   */
  protected readonly pathLabel: string = $localize`:Accessible name of the field a browser program's path is typed in:Browser program`;

  /**
   * Gets the choice, as the setting holds it.
   */
  protected readonly choice: Signal<string> = computed((): string =>
    this.settings.value('browser.browser')(),
  );

  /**
   * Gets the program Other opens addresses with.
   */
  protected readonly customPath: Signal<string> = computed((): string =>
    this.settings.value('browser.customPath')(),
  );

  /**
   * Gets the choices offered: the system's default, each browser found, Other, and — so a choice made on
   * another computer, or a browser since removed, still reads as itself — the current one when it is
   * none of those.
   */
  protected readonly options: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] => {
      const found: readonly BrowserInfo[] = this.browsers.detected();
      const options: DropdownOption[] = [
        {
          value: SYSTEM_BROWSER,
          label: $localize`:Browser choice, the operating system's default browser:System Default`,
        },
        ...found.map((browser: BrowserInfo): DropdownOption => ({
          value: browser.id,
          label: browser.name,
        })),
        {
          value: CUSTOM_BROWSER,
          label: $localize`:Browser choice, a program the user chooses:Other…`,
        },
      ];
      const choice: string = this.choice();
      if (!options.some((option: DropdownOption): boolean => option.value === choice)) {
        options.splice(1, 0, {
          value: choice,
          label: $localize`:Browser choice that is not on this computer, followed by its identifier:${choice}:browser: (not found)`,
        });
      }
      return options;
    },
  );

  /**
   * Looks for the browsers again as the page opens.
   */
  public ngOnInit(): void {
    void this.browsers.load(true);
  }

  /**
   * Keeps the chosen browser.
   * @param browser The browser's identifier, `system` or `custom`.
   */
  protected choose(browser: string): void {
    this.log.info('settings.browser', 'Browser chosen', browser);
    this.settings.set('browser.browser', browser);
  }

  /**
   * Keeps the typed program, when it is an absolute path.
   * @param path The path as typed.
   */
  protected type(path: string): void {
    const program: string = sanitizeBrowserPath(path);
    if (program.length > 0 || path.trim().length === 0) {
      this.settings.set('browser.customPath', program);
    }
  }

  /**
   * Opens the file dialog and keeps the chosen program.
   * @returns Returns a promise that resolves once the dialog has closed.
   */
  protected async pick(): Promise<void> {
    const path: string | null = await this.fileSystem.pickPath('file');
    if (path !== null) {
      this.type(path);
    }
  }
}
