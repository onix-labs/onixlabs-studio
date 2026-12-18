import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  InputSignal,
  OnDestroy,
  OnInit,
  Provider,
  Signal,
  untracked,
} from '@angular/core';
import { ConversationContext } from '@shared/api/agent-conversation-channels';
import { Agent } from '@shared/angular/services/agent/agent';
import { AgentConversation } from '@shared/angular/services/agent-conversation/agent-conversation';
import {
  AGENT_CONVERSATION_CONTEXT,
  AGENT_CONVERSATION_KIND,
  ConversationContextResolver,
  GLOBAL_CONVERSATION_CONTEXT,
} from '@shared/angular/services/agent-conversations/agent-conversation-context';
import { Button } from '@shared/angular/components/forms/button/button';
import { Dropdown } from '@shared/angular/components/forms/dropdown/dropdown';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { DockContainer } from '@shared/angular/components/dock-layout/dock-container/dock-container';
import { Diagnostics } from '@shared/angular/services/diagnostics/diagnostics';
import {
  dockScopeProviders,
  dockViewProviders,
} from '@shared/angular/services/dock-layout/dock-providers';
import { StudioWindows } from '@shared/angular/services/studio-windows/studio-windows';
import {
  provideTabScoped,
  tabScopedProviders,
  TabScopedProviders,
  TabScopeOnce,
} from '@shared/angular/services/tab-scopes/tab-scopes';
import { DockState } from '@shared/angular/services/dock-layout/dock-state';
import { DockTabContext } from '@shared/angular/services/dock-layout/dock-tab-context';
import { TerminalSessions } from '@shared/angular/services/terminal-sessions/terminal-sessions';
import { StackNode } from '@shared/angular/services/dock-layout/dock-node';
import { firstStackOfRole } from '@shared/angular/services/dock-layout/dock-tree';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { Log } from '@shared/angular/services/log/log';
import { ApiFiles, OpenApiDocument } from '@shared/angular/services/api-files/api-files';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import { UnsavedDocument } from '@shared/angular/services/unsaved-work/unsaved-work';
import { UnsavedWorkRegistry } from '@shared/angular/services/unsaved-work/unsaved-work-registry';
import { ApiEnvironment, ApiFolder, ApiRequest } from '@shared/api/api-client-types';
import { ApiAgentCapabilities } from '../api-agent-capabilities/api-agent-capabilities';
import { ApiScopeDialogs } from '../api-scope-dialogs/api-scope-dialogs';
import { ApiScopeEditor } from '../api-scope-editor/api-scope-editor';
import { ApiVariablePrompts } from '../api-variable-prompts/api-variable-prompts';
import { ApiScripts } from '../api-scripts/api-scripts';

import { API_EXPLORER_DOCK_BLUEPRINT } from '../api-explorer-dock-blueprint';
import {
  ApiExplorerCommandHandler,
  ApiExplorerCommands,
} from '../api-explorer-commands/api-explorer-commands';
import {
  createViewInjectorRegistrar,
  ViewInjectorRegistrar,
} from '@shared/angular/services/view-injectors/view-injector-registration';
import {
  AgentHostRegistrar,
  createAgentHostRegistrar,
} from '@shared/angular/services/agent-hosts/agent-host-registration';
import { FIND_HOST } from '@shared/angular/services/find-router/find-host';
import { ApiFind } from '../api-find/api-find';
import { ApiEnvironmentEditor } from '../api-environment-editor/api-environment-editor';
import { ApiPrompts } from '../api-prompts/api-prompts';
import { ApiTreeState } from '../api-tree-state/api-tree-state';
import { ApiEventStreams } from '../api-connections/api-event-streams';
import { ApiSockets } from '../api-connections/api-sockets';
import { ApiGrpcCalls } from '../api-grpc/api-grpc-calls';
import { ApiGrpcClient } from '../api-grpc/api-grpc-client';
import { ApiWsdl } from '../api-soap/api-wsdl';
import { ApiGraphqlSchemas } from '../api-graphql/api-graphql-schemas';
import { ApiHttp } from '../api-http/api-http';
import { ApiSecrets } from '../api-secrets/api-secrets';
import { ApiCredentialOffer } from '../api-secrets/api-credential-offer';
import { ApiFormatOffer } from '../api-workspace/api-format-offer';
import { ApiMocks } from '../api-mocks/api-mocks';
import { ApiRequestOpener } from '../api-request-opener/api-request-opener';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { ApiTls } from '../api-tls/api-tls';
import { ApiTlsDialogs } from '../api-tls-dialogs/api-tls-dialogs';
import { ApiImports } from '../api-imports/api-imports';
import { ApiImportDialogs } from '../api-import-dialogs/api-import-dialogs';
import { ApiConversions } from '../api-conversions/api-conversions';
import { ApiConversionDialogs } from '../api-conversion-dialogs/api-conversion-dialogs';
import { ApiRunner } from '../api-runner/api-runner';
import { ApiRunnerAgent } from '../api-runner/api-runner-agent';
import { ApiRunnerDialogs } from '../api-runner-dialogs/api-runner-dialogs';

/**
 * An API Explorer tab's services, its agent and its dock, which a move to another window keeps. (#1587)
 */
export const API_EXPLORER_TAB_SCOPE: TabScopedProviders = tabScopedProviders((): Provider[] => [
  TabScopeOnce,
  // The API document model and its transport: one per tab, shared by every panel in it.
  ApiHttp,
  // The secrets kept on this computer, and the offer to move credentials into them (#1665).
  ApiSecrets,
  ApiCredentialOffer,
  // The offer to move a document kept in one file to a folder (#1675).
  ApiFormatOffer,
  ApiWorkspace,
  // Mock servers serving a collection's examples on this computer (#1675).
  ApiMocks,
  // The request kinds beyond plain HTTP (#1673): GraphQL schemas fetched, event streams and sockets.
  ApiGraphqlSchemas,
  ApiEventStreams,
  ApiSockets,
  // gRPC calls and the WSDLs SOAP requests read (#1673).
  ApiGrpcClient,
  ApiGrpcCalls,
  ApiWsdl,
  ApiPrompts,
  // Which environment the Environment panel edits, which needn't be the active one (#1664).
  ApiEnvironmentEditor,
  // How the explorer tree is unfolded, which outlives the dock making its panel again.
  ApiTreeState,
  // The TLS dialogs: a collection's certificates, and the passphrase a send finds missing.
  ApiTls,
  // The variable dialogs: a folder's variables, headers and auth, the globals, Set as Variable, and
  // the questions a request's `{{?Question}}` asks at send time.
  ApiScopeEditor,
  ApiVariablePrompts,
  // A request's scripts: who wrote each, whether it may run, and its last send's results (#1669).
  ApiScripts,
  ApiRequestOpener,
  // Imports from other tools' files, and a collection's export to them (#1671).
  ApiImports,
  // cURL import and export, and code generation (#1666).
  ApiConversions,
  // Collection runs, and the agent's way to start one and read its results (#1670).
  ApiRunner,
  ApiRunnerAgent,
  // The explorer's one Find & Replace, which answers ⌘F in any request's bodies.
  ApiFind,
  { provide: FIND_HOST, useExisting: ApiFind },
  // The diagnostics the well's status strip counts: this tab's own, so a request body's JSON or XML
  // problems are counted here and nowhere else, as a workspace tab's are.
  Diagnostics,
  // The agent's in-app tools, registered against this tab's workspace for as long as it is open.
  ApiAgentCapabilities,
  TerminalSessions,
  // The dock framework, instantiated per dock-hosting view.
  ...dockScopeProviders(API_EXPLORER_DOCK_BLUEPRINT),
  // The agent conversation lives at the view's level for the same reason it does in a workspace: a
  // conversation scoped to the dock panel would lose its transcript whenever a sibling tool
  // activated.
  Agent,
  AgentConversation,
  { provide: AGENT_CONVERSATION_KIND, useValue: 'workspace' },
  {
    // The API Explorer has no folder on disk to key conversations on, so its agent talks in the
    // global bucket. Keying on the collection (once collections are files on disk) is the obvious
    // next step, and is why this is a resolver rather than a constant.
    provide: AGENT_CONVERSATION_CONTEXT,
    useFactory: (): ConversationContextResolver => (): ConversationContext =>
      GLOBAL_CONVERSATION_CONTEXT,
  },
]);

/**
 * The API Explorer tab: a dock surface for building, sending and reasoning about HTTP APIs.
 *
 * It is the first *tool* view to host the dock framework rather than laying out its own body, and it
 * does so for the reason the workspace does — the arrangement is the user's, not the feature's. The
 * view itself is therefore almost empty: it provides the dock services, the blueprint that names its
 * panels, the API workspace those panels share, and an agent conversation scoped to this tab. The
 * template is a single dock container.
 *
 * The services are provided *here* rather than in the panels on purpose. A dock tool stack destroys an
 * inactive panel when a sibling activates, so state owned by a panel would be lost on a tab switch:
 * collections, history, the agent's transcript and the terminal's PTYs all live at the view's level,
 * exactly as they do in a workspace tab.
 */
@Component({
  selector: 'app-api-explorer-view',
  imports: [
    DockContainer,
    Modal,
    ModalContent,
    Button,
    ButtonRow,
    Dropdown,
    TextField,
    ApiTlsDialogs,
    ApiScopeDialogs,
    ApiImportDialogs,
    ApiConversionDialogs,
    ApiRunnerDialogs,
  ],
  templateUrl: './api-explorer-view.html',
  styleUrl: './api-explorer-view.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [...provideTabScoped(API_EXPLORER_TAB_SCOPE), ...dockViewProviders()],
})
export class ApiExplorerView implements OnInit, OnDestroy, ApiExplorerCommandHandler {
  /**
   * Holds what the tab has already done once, kept with the tab.
   */
  private readonly once: TabScopeOnce = inject(TabScopeOnce);

  /**
   * Holds the windows, which say whether the tab is moving to another (#1587).
   */
  private readonly studioWindows: StudioWindows = inject(StudioWindows);

  /**
   * Gets the owning tab's id.
   */
  public readonly tabId: InputSignal<string> = input.required<string>();

  /**
   * Gets whether the view belongs to the active tab.
   */
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);

  /**
   * Holds whether this view's tab is the one the user is working in.
   */
  private readonly currentTab: Signal<boolean> = inject(Tabs).isCurrent((): string => this.tabId());

  /**
   * Gets whether this is showing in the tab the user is working in — the active tab of the window in
   * front — which is when it may claim what the app has one of: the ribbon's commands, the shortcuts,
   * the active document (#1587). Showing alone ({@link isActive}) is enough for what only draws.
   */
  protected readonly isCurrent: Signal<boolean> = computed(
    (): boolean => this.isActive() && this.currentTab(),
  );

  /**
   * Holds the dock's layout state, read to find which request the well is showing.
   */
  private readonly dockState: DockState = inject(DockState);

  /**
   * Holds the ribbon's command registry this view registers itself with while it is alive.
   */
  private readonly commands: ApiExplorerCommands = inject(ApiExplorerCommands);

  /**
   * Holds the dock's tab context, carrying this tab's identity to the panels inside it.
   */
  private readonly tabContext: DockTabContext = inject(DockTabContext);

  /**
   * Gets the identifier of the request the well is currently showing, or null when the well is empty.
   * Derived from the dock's own active-panel state rather than tracked separately, so switching tabs
   * in the well is immediately what the ribbon acts on.
   */
  private readonly openRequestId: Signal<string | null> = computed((): string | null => {
    const well: StackNode | null = firstStackOfRole(this.dockState.layout(), 'document');
    return well?.active ?? null;
  });

  /**
   * Gets whether a request is open in the well and can therefore be sent.
   */
  public readonly canSend: Signal<boolean> = computed((): boolean => this.openRequestId() !== null);

  /**
   * Gets whether the open request is in flight.
   */
  public readonly sending: Signal<boolean> = computed((): boolean => {
    const id: string | null = this.openRequestId();
    return id !== null && this.workspace.inFlight().has(id);
  });

  /**
   * Gets the active environment's name, or null when none is active.
   */
  public readonly environmentName: Signal<string | null> = computed(
    (): string | null => this.workspace.activeEnvironment()?.name ?? null,
  );

  /**
   * Gets whether the document has edits not yet written to its file.
   */
  public readonly documentDirty: Signal<boolean> = computed((): boolean => this.workspace.dirty());

  /**
   * Holds the API workspace, so the view can open a request on first show.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the opener that puts a request into the well.
   */
  private readonly opener: ApiRequestOpener = inject(ApiRequestOpener);

  /**
   * Holds the naming dialogs this view renders, raised from here and from the explorer panel's
   * more-actions menu.
   */
  protected readonly prompts: ApiPrompts = inject(ApiPrompts);

  /**
   * Holds the imports from other tools' files, which the ribbon and the File menu start.
   */
  private readonly imports: ApiImports = inject(ApiImports);

  /**
   * Holds the cURL import and code generation, whose Import cURL dialog the ribbon raises.
   */
  private readonly conversions: ApiConversions = inject(ApiConversions);

  /**
   * Gets the variable syntax shown in the new-environment dialog, written out rather than
   * interpolated so the braces survive the template.
   */
  protected readonly variableSyntax: string = '{{name}}';

  /**
   * Gets the texts of the new-folder dialog, marked here because a binding can't be.
   */
  protected readonly folderText: Readonly<Record<'title' | 'message' | 'parent' | 'name', string>> =
    {
      title: $localize`:Title of the dialog that names a new folder in an API collection:New Folder`,
      message: $localize`:Explains what a folder in an API collection is for:A folder groups related requests inside a collection. Drag requests into it from the tree.`,
      parent: $localize`:Label of the list that picks the collection or folder a new folder goes in:Inside`,
      name: $localize`:Label of the field a new folder's name is typed into:Folder Name`,
    };

  /**
   * Registers this tab's live agent with Mission Control and the requests inbox for the tab's whole
   * life, service-only — the docked agent panel mounts lazily on first show, so registration cannot be
   * left to its chat. Finalised in {@link ngOnInit} once the tab id is readable.
   *
   * Without this the tab's conversation registered from the chat itself, with no tab id behind it,
   * which left the agent unattributed: it never lit this tab's waiting dot and never took a column of
   * its own in Mission Control. The other document-bearing views register the same way.
   */
  private readonly agentHost: AgentHostRegistrar = createAgentHostRegistrar({
    isActive: this.isActive,
    surface: 'api',
  });

  /**
   * Publishes this view's injector so the shell's status strip can mount the API Explorer status
   * component inside it, reaching this tab's own API workspace. Finalised in {@link ngOnInit} once
   * the tab id is readable.
   */
  private readonly statusHost: ViewInjectorRegistrar = createViewInjectorRegistrar({
    isActive: this.isActive,
  });

  /**
   * Holds the agent's in-app capabilities. Injected purely to instantiate them: they register
   * themselves with the runtime on construction and release on destroy.
   */
  private readonly capabilities: ApiAgentCapabilities = inject(ApiAgentCapabilities);

  /**
   * Holds the agent's collection-run tools, made with the view so they are registered while it is
   * open (#1670).
   */
  private readonly runnerAgent: ApiRunnerAgent = inject(ApiRunnerAgent);

  /**
   * Holds the registry an API document opened from disk is handed over by.
   */
  private readonly apiFiles: ApiFiles = inject(ApiFiles);

  /**
   * Holds the top-level tab registry, kept in step with the document's name and dirty state.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds the registry of unsaved work the close flows walk.
   */
  private readonly unsavedWork: UnsavedWorkRegistry = inject(UnsavedWorkRegistry);

  /**
   * Holds the keyboard accelerator router this tab registers its save chords with while active.
   */
  private readonly keybindings: Keybindings = inject(Keybindings);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the function that removes this view from the unsaved-work registry.
   */
  private releaseUnsavedWork: (() => void) | null = null;

  /**
   * Keeps the owning tab titled after the document and marked when it has unsaved edits, exactly as a
   * code tab is.
   */
  public constructor() {
    effect((): void => {
      const name: string = this.workspace.documentName();
      const dirty: boolean = this.workspace.dirty();
      const tabId: string = this.tabId();
      untracked((): void => {
        if (this.workspace.filePath() !== null) {
          this.tabs.rename(tabId, name);
        }
        this.tabs.setDirty(tabId, dirty);
      });
    });

    // Register the accelerators while active, so Cmd/Ctrl+S saves this document exactly as the
    // ribbon's Save does, and the next environment is a chord away wherever focus is. Bound only
    // while active, so background tabs do not intercept the chord.
    effect((): void => {
      const tabId: string = this.tabId();
      if (this.isCurrent()) {
        untracked((): void =>
          this.keybindings.register(tabId, [
            { id: 'api.save', command: (): void => this.saveDocument() },
            { id: 'api.saveAs', command: (): void => this.saveDocumentAs() },
            { id: 'api.cycleEnvironment', command: (): void => this.cycleEnvironment() },
          ]),
        );
      } else {
        untracked((): void => this.keybindings.deactivate(tabId));
      }
    });
  }

  /**
   * Opens the first saved request into the well, so the tab lands on something sendable rather than an
   * empty document area. A user who has closed every request tab gets the same treatment next time the
   * view opens, which matches how a workspace restores its documents.
   */
  public ngOnInit(): void {
    void this.capabilities;
    this.agentHost.register(this.tabId());
    this.statusHost.register(this.tabId());
    this.commands.register(this);
    // Panels that need a globally-unique session id (the terminal) read the owning tab from here.
    this.tabContext.setTabId(this.tabId());

    // A tab opened from a file loads it; one opened from the launcher carries on with the untitled
    // scratch workspace the store holds.
    const opened: OpenApiDocument | undefined = this.apiFiles.takeInitial(this.tabId());
    if (opened !== undefined) {
      this.workspace.load(opened.document, opened.path);
    }

    this.releaseUnsavedWork = this.unsavedWork.register(this);
    const first: ApiRequest | undefined = this.workspace.requests()[0];
    // Once per tab, whether or not there is one: a view made again after a move to another window
    // (#1587) must not bring the first request back to the front.
    if (this.once.first('open-first-request') && first !== undefined) {
      this.opener.open(first.id);
    }
    this.log.info('api-explorer.view', 'API Explorer opened', {
      requests: this.workspace.requests().length,
      file: this.workspace.filePath(),
    });
  }

  /**
   * Releases the ribbon's command registration, the save accelerators and the unsaved-work source, so
   * the ribbon, the keyboard and the close flows of a closed tab drive nothing.
   */
  public ngOnDestroy(): void {
    this.commands.clear(this);
    this.releaseUnsavedWork?.();
    // A move to another window is not the tab going (#1587): the view made there takes the shortcuts
    // up, and may already have, and the tab's connections stay open.
    if (this.studioWindows.moving().has(this.tabId())) {
      return;
    }
    this.keybindings.forget(this.tabId());
  }

  /**
   * Lists this workspace as unsaved work when it has unwritten edits, so closing the window prompts
   * for it. Untitled workspaces are listed too since #417 — they are no longer squirrelled away in a
   * shared session key, so the prompt is the only thing standing between a scratch workspace and
   * being lost.
   * @returns Returns the dirty document, or nothing.
   */
  public dirtyDocuments(): readonly UnsavedDocument[] {
    return this.workspace.dirty()
      ? [{ id: this.tabId(), name: this.workspace.documentName() }]
      : [];
  }

  /**
   * Lists this workspace as unsaved work when the closing tab is the one hosting it.
   * @param tabId The closing tab's identifier.
   * @returns Returns the dirty document, or nothing.
   */
  public dirtyDocumentsFor(tabId: string): readonly UnsavedDocument[] {
    return tabId === this.tabId() ? this.dirtyDocuments() : [];
  }

  /**
   * Saves this workspace on behalf of the close flows.
   * @param id The document identifier, which is this tab's id.
   * @returns Returns a promise resolving true when the document was saved.
   */
  public save(id: string): Promise<boolean> {
    return id === this.tabId() ? this.workspace.save() : Promise.resolve(true);
  }

  /**
   * Releases the document backing a tab. The workspace dies with the view, so there is nothing to
   * release; the method exists because the close flows call it on every source.
   */
  public release(): void {
    // Intentionally empty: this source's document is the view's own, released when the view is.
  }

  /**
   * Sends the request open in the well, or cancels it when it is already in flight.
   */
  public send(): void {
    const id: string | null = this.openRequestId();
    if (id === null) {
      return;
    }
    if (this.sending()) {
      this.workspace.cancel(id);
      return;
    }
    void this.workspace.send(id);
  }

  /**
   * Saves the workspace to its file, asking for one when it is still untitled.
   */
  public saveDocument(): void {
    void this.workspace.save();
  }

  /**
   * Saves the workspace to a newly chosen file, binding the tab to it.
   */
  public saveDocumentAs(): void {
    void this.workspace.saveAs();
  }

  /**
   * Adds a request to the first collection and opens it in the well.
   */
  public newRequest(): void {
    const collection: ApiFolder | undefined = this.workspace.foldersIn(null)[0];
    const parent: ApiFolder = collection ?? this.workspace.addCollection('My API');
    this.opener.open(this.workspace.addRequest(parent.id, { url: '{{base_url}}/' }).id);
  }

  /**
   * Opens the dialog that names a new collection.
   */
  public newCollection(): void {
    this.prompts.promptCollection();
  }

  /**
   * Opens the dialog that names a new folder, in the first collection; the dialog lets the user pick
   * another. With no collection yet there is nothing for a folder to go in, so the collection dialog
   * opens instead: a collection is the top-level folder.
   */
  public newFolder(): void {
    const collection: ApiFolder | undefined = this.workspace.foldersIn(null)[0];
    if (collection === undefined) {
      this.prompts.promptCollection();
      return;
    }
    this.prompts.promptFolder(collection.id);
  }

  /**
   * Opens the dialog that names a new environment.
   */
  public newEnvironment(): void {
    this.prompts.promptEnvironment();
  }

  /**
   * Asks for a file from another API tool and imports it.
   */
  public importFile(): void {
    void this.imports.importFile();
  }

  /**
   * Opens the dialog that imports a cURL command as a new request.
   */
  public importCurl(): void {
    this.conversions.promptImport();
  }

  /**
   * Switches to the next environment, wrapping at the end. With none defined this does nothing.
   */
  public cycleEnvironment(): void {
    const environments: readonly ApiEnvironment[] = this.workspace.environments();
    if (environments.length === 0) {
      return;
    }
    const current: number = environments.findIndex(
      (environment: ApiEnvironment): boolean =>
        environment.id === this.workspace.activeEnvironmentId(),
    );
    this.workspace.activateEnvironment(environments[(current + 1) % environments.length].id);
  }
}
