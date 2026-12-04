import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RibbonHost } from '@shared/angular/components/ribbon-strip/ribbon-host/ribbon-host';
import { RibbonStripGroup } from '@shared/angular/components/ribbon-strip/ribbon-strip-group/ribbon-strip-group';
import { RibbonStripButtonSmall } from '@shared/angular/components/ribbon-strip/ribbon-strip-button-small/ribbon-strip-button-small';
import { RibbonStripColumn } from '@shared/angular/components/ribbon-strip/ribbon-strip-column/ribbon-strip-column';
import { RibbonStripOverflow } from '@shared/angular/components/ribbon-strip/ribbon-strip-overflow/ribbon-strip-overflow';
import {
  RibbonStripMenuButton,
  RibbonMenuItem,
} from '@shared/angular/components/ribbon-strip/ribbon-strip-menu-button/ribbon-strip-menu-button';
import { Icon } from '@shared/angular/icons/icon';
import { ApiExplorerCommands } from '../api-explorer-commands/api-explorer-commands';
import { contributeFeatureMenu } from '@shared/angular/services/app-menu/contribute-feature-menu';
import { MenuContribution } from '@shared/angular/services/app-menu/app-menu-model';

/**
 * Identifies the Save-As item in the Save menu button's dropdown.
 */
const VARIANT_SAVE_AS: string = 'save-as';

/**
 * The contextual ribbon shown while an API Explorer tab is active: save the collection, and add to
 * the tree. Its API menu also carries Next Environment, whose chord is in the keybinding catalogue. Its actions drive the active view through the {@link ApiExplorerCommands} registry.
 *
 * The File group is deliberately the code editor's, down to the Save-As item hanging off the Save
 * button: an API document is a file like any other, and this is where a user reaches for it. What is
 * absent is as deliberate: sending acts on the request open in the well rather than on the tab, so it
 * lives in that request's own tool strip beside the URL it will send, and the environment is chosen
 * in the explorer tree — where the rest of the tree it belongs to is — and reported in the status
 * strip.
 */
@Component({
  selector: 'app-api-explorer-ribbon',
  imports: [
    RibbonStripOverflow,
    RibbonStripGroup,
    RibbonStripButtonSmall,
    RibbonStripColumn,
    RibbonStripMenuButton,
  ],
  templateUrl: './api-explorer-ribbon.html',
  hostDirectives: [RibbonHost],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiExplorerRibbon {
  /**
   * Gets the New group's Folder label, marked here because a binding can't be.
   */
  protected readonly folderLabel: string = $localize`:Ribbon button that names and adds a folder inside a collection:Folder`;

  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds the command registry the buttons drive the active view through.
   */
  private readonly commands: ApiExplorerCommands = inject(ApiExplorerCommands);

  /**
   * Gets the Import group's texts, marked here because a binding can't be.
   */
  protected readonly importText: Readonly<Record<'group' | 'file' | 'curl', string>> = {
    group: $localize`:Title of the API Explorer ribbon group that imports requests:Import`,
    file: $localize`:API Explorer ribbon button that imports a Postman, Insomnia, OpenAPI, HAR or OpenCollection file:From File`,
    curl: $localize`:API Explorer ribbon button that imports a cURL command as a new request:cURL`,
  };

  /**
   * Gets the extra actions offered by the Save menu button's dropdown.
   */
  protected readonly saveItems: readonly RibbonMenuItem[] = [
    { id: VARIANT_SAVE_AS, label: 'Save As', icon: Icon.SAVE_AS },
  ];

  /**
   * Contributes this tab's menu while the API Explorer ribbon is mounted.
   */
  private readonly menu: void = contributeFeatureMenu(
    'api-explorer',
    (): readonly MenuContribution[] => [
      {
        id: 'file',
        label: 'File',
        items: [
          {
            id: 'api.save',
            label: 'Save',
            binding: 'api.save',
            run: (): void => this.onSave(),
          },
          {
            id: 'api.importFile',
            label: $localize`:Menu command that imports a Postman, Insomnia, OpenAPI, HAR or OpenCollection file into the API Explorer:Import from File…`,
            run: (): void => this.onImportFile(),
          },
          {
            id: 'api.importCurl',
            label: $localize`:Menu command that imports a cURL command as a new request:Import cURL…`,
            run: (): void => this.onImportCurl(),
          },
        ],
      },
      {
        id: 'api',
        label: 'API',
        items: [
          { id: 'api.newRequest', label: 'New Request', run: (): void => this.onNewRequest() },
          {
            id: 'api.newCollection',
            label: 'New Collection',
            run: (): void => this.onNewCollection(),
          },
          {
            id: 'api.newFolder',
            label: $localize`:API menu command that names and adds a folder inside a collection:New Folder`,
            run: (): void => this.onNewFolder(),
          },
          {
            id: 'api.newEnvironment',
            label: 'New Environment',
            run: (): void => this.onNewEnvironment(),
          },
          {
            id: 'api.cycleEnvironment',
            label: $localize`:API menu command that makes the next environment the one requests are sent with:Next Environment`,
            binding: 'api.cycleEnvironment',
            run: (): void => this.commands.cycleEnvironment(),
          },
        ],
      },
    ],
  );

  /**
   * Saves the collection to its file, asking for one when it is still untitled.
   */
  protected onSave(): void {
    this.commands.saveDocument();
  }

  /**
   * Runs the action chosen from the Save menu button's dropdown.
   * @param id The chosen save variant's identifier.
   */
  protected onSaveVariant(id: string): void {
    if (id === VARIANT_SAVE_AS) {
      this.commands.saveDocumentAs();
      return;
    }
    this.commands.saveDocument();
  }

  /**
   * Adds a request.
   */
  protected onNewRequest(): void {
    this.commands.newRequest();
  }

  /**
   * Names and adds a collection.
   */
  protected onNewCollection(): void {
    this.commands.newCollection();
  }

  /**
   * Names and adds a folder.
   */
  protected onNewFolder(): void {
    this.commands.newFolder();
  }

  /**
   * Names and adds an environment.
   */
  protected onNewEnvironment(): void {
    this.commands.newEnvironment();
  }

  /**
   * Asks for a file from another API tool and imports it.
   */
  protected onImportFile(): void {
    this.commands.importFile();
  }

  /**
   * Opens the dialog that imports a cURL command as a new request.
   */
  protected onImportCurl(): void {
    this.commands.importCurl();
  }
}
