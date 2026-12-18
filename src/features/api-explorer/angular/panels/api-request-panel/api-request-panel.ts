import { SettingRow } from '@shared/angular/components/forms/setting-row/setting-row';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';
import { Settings } from '@shared/angular/services/settings/settings';
import { DecimalPipe, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  InputSignal,
  Signal,
  signal,
  viewChild,
  WritableSignal,
} from '@angular/core';
import type * as MonacoApi from 'monaco-editor';
import { Button } from '@shared/angular/components/forms/button/button';
import { TabList, TabListTab } from '@shared/angular/components/forms/tab-list/tab-list';
import { CodeField, CodeFieldMarker } from '@shared/angular/components/forms/code-field/code-field';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import {
  TextField,
  TextFieldCompleter,
  TextFieldSelection,
} from '@shared/angular/components/forms/text-field/text-field';
import { Textarea } from '@shared/angular/components/forms/textarea/textarea';
import { MarkdownRenderer } from '@shared/angular/components/markdown-renderer/markdown-renderer';
import { inertDocs } from '../../api-export/inert-docs';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { PanelToolbar } from '@shared/angular/components/panel-toolbar/panel-toolbar';
import {
  PropertyGrid,
  PropertyGridEdit,
  PropertyGridRow,
} from '@shared/angular/components/property-grid/property-grid';
import { Icon } from '@shared/angular/icons/icon';
import { Diagnostic, Diagnostics } from '@shared/angular/services/diagnostics/diagnostics';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import {
  ApiHistoryEntry,
  ApiRequest,
  ApiRequestKind,
  ApiSoap,
  isApiRequestKind,
  requestKindOf,
  HttpAuth,
  HttpBody,
  HttpBodyKind,
  HttpField,
  HttpMethod,
  HTTP_METHODS,
  HttpOutcome,
  HttpResponse,
} from '@shared/api/api-client-types';
import { SplitDivider } from '@shared/angular/components/split-panel/split-divider/split-divider';
import { SplitPane } from '@shared/angular/components/split-panel/split-pane/split-pane';
import { SplitPanel } from '@shared/angular/components/split-panel/split-panel/split-panel';
import { ApiEventStreams } from '../../api-connections/api-event-streams';
import { ApiSockets } from '../../api-connections/api-sockets';
import { ApiFind } from '../../api-find/api-find';
import { ApiEventLog } from './api-event-log/api-event-log';
import { ApiGraphqlEditor, EMPTY_GRAPHQL } from './api-graphql-editor/api-graphql-editor';
import { ApiGraphqlSchemaView } from './api-graphql-schema-view/api-graphql-schema-view';
import { ApiSocketComposer } from './api-socket-composer/api-socket-composer';
import { ApiSocketLog } from './api-socket-log/api-socket-log';
import { ApiGrpcLog } from './api-grpc-log/api-grpc-log';
import { ApiGrpcMessage } from './api-grpc-message/api-grpc-message';
import { ApiGrpcServiceSection } from './api-grpc-service/api-grpc-service';
import { ApiSoapWsdl } from './api-soap-wsdl/api-soap-wsdl';
import { ApiGrpcCalls, EMPTY_GRPC } from '../../api-grpc/api-grpc-calls';
import { EMPTY_SOAP, emptyEnvelope } from '../../api-soap/soap-request';
import { ENVELOPE_NAMESPACES } from '../../api-soap/wsdl';
import { ApiRequestOpener } from '../../api-request-opener/api-request-opener';
import { ApiWorkspace } from '../../api-workspace/api-workspace';
import { ApiTls } from '../../api-tls/api-tls';
import { ApiAuthEditor, ApiAuthSecretChange } from '../../api-auth-editor/api-auth-editor';
import { ApiSecretField } from '../../api-secret-field/api-secret-field';
import { withAuthSecret } from '@shared/api/api-secrets';
import { addField, editField, removeField } from '../../api-field-edits/api-field-edits';
import { ApiScopeEditor } from '../../api-scope-editor/api-scope-editor';
import { parseTags, tagsText } from '../../api-runner/run-plan';
import {
  authKindText,
  useText,
  variableCompleter,
} from '../../api-variable-text/api-variable-text';
import {
  blankAuth,
  type ApiEffectiveAuth,
  pathLabel,
} from '../../api-workspace/api-request-scopes';
import { ApiVariableUse } from '../../api-workspace/api-workspace';
import {
  type ApiDynamicVariable,
  DYNAMIC_VARIABLES,
  referencesIn,
} from '@shared/api/api-variables';
import { ApiConversions } from '../../api-conversions/api-conversions';
import { ApiTestsEditor } from '../../api-tests-editor/api-tests-editor';
import { ApiTestResults } from '../../api-test-results/api-test-results';
import { reportCounts } from '../../api-scripts/api-script-runs';
import { ApiScripts } from '../../api-scripts/api-scripts';
import type { ApiScriptPhase, ApiTestReport } from '@shared/api/api-scripts';
import { diagnosticsForBody } from './api-body-diagnostics';
import { languageForBodyKind } from './api-body-language';
import { ApiResponseView } from '../../api-response/api-response-view/api-response-view';
import { ApiBodyFiles } from '../../api-response/api-body-files/api-body-files';
import { ApiExamples } from '../../api-response/api-examples/api-examples';
import { exampleOf } from '../../api-response/response-body';

/**
 * The editor sections of a request, in the order the tab strip offers them.
 */
type RequestSection =
  | 'params'
  | 'auth'
  | 'headers'
  | 'body'
  | 'tests'
  | 'scripts'
  | 'settings'
  | 'query'
  | 'variables'
  | 'operation'
  | 'schema'
  | 'messages'
  | 'message'
  | 'service'
  | 'metadata'
  | 'envelope'
  | 'wsdl'
  | 'examples'
  | 'docs';

/**
 * One piece of the URL as the preview beneath the URL bar shows it: text as typed, or a reference
 * shown as what it resolves to, with a hover saying where that came from.
 */
interface UrlPiece {
  /**
   * Gets the text shown.
   */
  readonly text: string;

  /**
   * Gets the hover, or an empty string for text as typed.
   */
  readonly title: string;

  /**
   * Gets whether the piece is a reference with no value, shown as a warning.
   */
  readonly missing: boolean;
}

/**
 * The sections shown in the tab strip, with the label each carries.
 */
const SECTIONS: readonly { readonly id: RequestSection; readonly label: string }[] = [
  { id: 'params', label: 'Params' },
  { id: 'auth', label: 'Auth' },
  { id: 'headers', label: 'Headers' },
  { id: 'body', label: 'Body' },
  {
    id: 'variables',
    label: $localize`:Tab of a request listing its own variables and the ones it uses:Variables`,
  },
  { id: 'tests', label: 'Tests' },
  {
    id: 'scripts',
    label: $localize`:Tab of a request holding its pre-request and post-response scripts:Scripts`,
  },
  {
    id: 'examples',
    label: $localize`:Tab of a request holding the responses kept as examples of what it returns:Examples`,
  },
  {
    id: 'docs',
    label: $localize`:Tab of a request holding its documentation, written in markdown:Docs`,
  },
  { id: 'settings', label: 'Settings' },
];

/**
 * The sections only the newer request kinds have (#1673), with their labels.
 */
const KIND_SECTIONS: Readonly<
  Record<
    | 'query'
    | 'operation'
    | 'schema'
    | 'messages'
    | 'message'
    | 'service'
    | 'metadata'
    | 'envelope'
    | 'wsdl',
    string
  >
> = {
  query: $localize`:Tab of a GraphQL request holding its query:Query`,
  // The operation's own variables, as JSON; the request's variables (#1667) are the Variables tab.
  operation: $localize`:Tab of a GraphQL request holding the GraphQL operation's variables, as JSON:GraphQL Variables`,
  schema: $localize`:Tab of a GraphQL request showing the endpoint's schema:Schema`,
  messages: $localize`:Tab of a WebSocket request holding the messages to send:Messages`,
  message: $localize`:Tab of a gRPC request holding the message it sends, as JSON:Message`,
  service: $localize`:Tab of a gRPC request holding where its services come from and the method it calls:Service`,
  // gRPC carries its headers as metadata; the rows are the request's headers all the same.
  metadata: $localize`:Tab of a gRPC request holding the metadata sent with the call:Metadata`,
  envelope: $localize`:Tab of a SOAP request holding its version, action and envelope:Envelope`,
  wsdl: 'WSDL',
};

/**
 * The sections each request kind offers, in order: a GraphQL request's operation comes first, and a
 * WebSocket's messages.
 */
const SECTIONS_BY_KIND: Readonly<Record<ApiRequestKind, readonly RequestSection[]>> = {
  http: [
    'params',
    'auth',
    'headers',
    'body',
    'variables',
    'tests',
    'scripts',
    'examples',
    'docs',
    'settings',
  ],
  graphql: [
    'query',
    'operation',
    'schema',
    'auth',
    'headers',
    'variables',
    'tests',
    'scripts',
    'examples',
    'docs',
    'settings',
  ],
  // An event stream runs its pre-request script when it opens; there is no single response to test.
  // A WebSocket runs no scripts (#1669).
  sse: ['params', 'auth', 'headers', 'body', 'variables', 'scripts', 'docs', 'settings'],
  websocket: ['messages', 'params', 'auth', 'headers', 'variables', 'docs', 'settings'],
  // A gRPC call runs no scripts: like a WebSocket, it has no one request and response for them.
  grpc: ['message', 'service', 'auth', 'metadata', 'variables', 'docs', 'settings'],
  soap: [
    'envelope',
    'wsdl',
    'params',
    'auth',
    'headers',
    'variables',
    'tests',
    'scripts',
    'docs',
    'settings',
  ],
};

/**
 * Names the request's three name/value lists, so one set of grid handlers serves all of them.
 */
type FieldList = 'params' | 'headers' | 'body';

/**
 * The body kinds offered by the body-kind picker.
 */
const BODY_KINDS: readonly { readonly id: HttpBodyKind; readonly label: string }[] = [
  { id: 'none', label: 'None' },
  { id: 'json', label: 'JSON' },
  { id: 'text', label: 'Text' },
  { id: 'xml', label: 'XML' },
  { id: 'form', label: 'Form data' },
  { id: 'urlencoded', label: 'URL encoded' },
  {
    id: 'binary',
    label: $localize`:A request body kind that sends one file as it is:File`,
  },
];

/**
 * The fraction of the panel the response pane opens at, so a short well and a tall one both show a
 * usable request half.
 */
const RESPONSE_FRACTION: number = 0.4;

/**
 * Counts the request panels created, so each registers its body diagnostics under its own provider.
 */
let panelSequence: number = 0;

/**
 * One request open in the API well — the API Explorer's document. It is to this view what an open file
 * is to a workspace: the dock panel's id *is* the request's id, so the well tabs, splits, floats and
 * pops these out with no knowledge that they are HTTP calls.
 *
 * Every edit writes straight through to the {@link ApiWorkspace}, which is the tab's document: the edit
 * marks the whole document dirty, and Save writes it to its `*.api.json` file. A request has no dirty
 * state or Save of its own, so closing its tab loses nothing — the edit is already in the document,
 * waiting with the rest of it to be saved. Sending is likewise routed through the workspace, so the
 * History panel and the status strip see every send without this panel telling them about it.
 *
 * The problems Monaco marks in the raw body — a JSON syntax error, an XML tag mismatch — are published
 * to the view's diagnostics as this panel's own provider, so the well's status strip counts them the
 * way it counts a file's. They are held while another section is showing, since the body is still
 * wrong, and cleared when the body kind changes, since the old grammar no longer applies.
 */
@Component({
  selector: 'app-api-request-panel',
  imports: [
    ApiBodyFiles,
    ApiEventLog,
    ApiExamples,
    ApiResponseView,
    ApiGraphqlEditor,
    ApiGraphqlSchemaView,
    ApiGrpcLog,
    ApiGrpcMessage,
    ApiGrpcServiceSection,
    ApiSoapWsdl,
    ApiSocketComposer,
    ApiSocketLog,
    Button,
    TabList,
    CodeField,
    DecimalPipe,
    Dropdown,
    AppIcon,
    ApiAuthEditor,
    ApiSecretField,
    ApiTestResults,
    ApiTestsEditor,
    NgTemplateOutlet,
    PanelToolbar,
    PropertyGrid,
    SettingRow,
    SplitDivider,
    SplitPane,
    SplitPanel,
    Textarea,
    TextField,
    MarkdownRenderer,
  ],
  templateUrl: './api-request-panel.html',
  styleUrl: './api-request-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiRequestPanel {
  /**
   * Gets the dock panel this component is projected into; its id is the request's id.
   */
  public readonly panel: InputSignal<DockPanel> = input.required<DockPanel>();

  /**
   * Holds the API workspace the request is read from and written to.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the opener, so renaming a request re-titles its tab.
   */
  private readonly opener: ApiRequestOpener = inject(ApiRequestOpener);

  /**
   * Holds the view's diagnostics, which the well's status strip counts.
   */
  private readonly diagnostics: Diagnostics = inject(Diagnostics);

  /**
   * Holds the settings behind the panel's defaults.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the choices the panel remembers from one request to the next.
   */
  private readonly remembered: RememberedState = inject(RememberedState);

  /**
   * Holds the TLS dialogs' state, which records the certificate checks the user turned off here.
   */
  private readonly tls: ApiTls = inject(ApiTls);

  /**
   * Holds the explorer's Find, which searches this request's bodies while it is in front.
   */
  private readonly find: ApiFind = inject(ApiFind);

  /**
   * Holds the request scripts, told when a script has been shown in full in the Scripts tab.
   */
  private readonly scripts: ApiScripts = inject(ApiScripts);

  /**
   * Holds the variable dialogs, which Set as Variable opens.
   */
  private readonly scopes: ApiScopeEditor = inject(ApiScopeEditor);

  /**
   * Holds the URL field, whose selection Set as Variable takes.
   */
  private readonly urlField: Signal<TextField | undefined> = viewChild<TextField>('urlField');

  /**
   * Gets what offers variable names after `{{` in the request's fields.
   */
  protected readonly completer: TextFieldCompleter = variableCompleter(() =>
    this.workspace.variableNames(this.request()),
  );

  /**
   * Gets the texts of the variables parts of the panel, marked here because a binding can't be.
   */
  protected readonly variableText: Readonly<
    Record<
      | 'setAs'
      | 'setAsHint'
      | 'undefined'
      | 'own'
      | 'variable'
      | 'value'
      | 'inUse'
      | 'none'
      | 'pending'
      | 'atSend'
      | 'special'
      | 'held'
      | 'heldTitle',
      string
    >
  > = {
    setAs: $localize`:Button that makes the text selected in the URL a variable:Set as Variable`,
    setAsHint: $localize`:Tooltip of Set as Variable:Select part of the URL, then make it a variable`,
    undefined: $localize`:Warning listing the variables a request uses that have no value:Not defined:`,
    own: $localize`:Heading of a request's own variables:This Request's Variables`,
    variable: $localize`:Column heading in a list of API variables:Variable`,
    value: $localize`:Column heading of a variable's or header's value:Value`,
    inUse: $localize`:Heading of the variables a request uses, with their values and where each came from:In Use`,
    none: $localize`:Shown when a request uses no variables:This request uses no variables.`,
    pending: $localize`:Said of a variable a request uses that has no value:not defined`,
    atSend: $localize`:Said of a dynamic or prompt variable, whose value is made when the request is sent:given a value when sent`,
    held: $localize`:Mark on a response whose redirect to another host was not followed:redirect not followed`,
    heldTitle: $localize`:Tooltip on a redirect not followed, before the address it led to:The request carried .env or global values allowed for its own host only, so it didn't follow the redirect to`,
    special: $localize`:Lists the special API variables; the placeholders are the variables themselves, which are not translated:Besides your own variables, ${DYNAMIC_VARIABLES.map(
      (variable: ApiDynamicVariable): string => `{{${variable.name}}}`,
    ).join(
      ', ',
    )}:dynamic: make a new value each time the request is sent, ${'{{?Question}}'}:prompt: asks you for a value when it is sent and keeps it nowhere, and ${'{{process.env.NAME}}'}:dotenv: reads NAME from the .env file beside this document.`,
  };

  /**
   * Gets the texts of the Scripts tab, marked here because a binding can't be.
   */
  protected readonly scriptText: Readonly<
    Record<'pre' | 'preHint' | 'post' | 'postHint' | 'api' | 'sandbox', string>
  > = {
    pre: $localize`:Heading of a request's pre-request script:Pre-request Script`,
    preHint: $localize`:Says what a pre-request script can do:Runs before the request is sent. It can change the request with req.setHeader, req.setQuery, req.setBody, req.setUrl and req.setMethod.`,
    post: $localize`:Heading of a request's post-response script:Post-response Script`,
    postHint: $localize`:Says what a post-response script can do; test, expect and res are code and are not translated:Runs after the response arrives. Write tests as test('name', () => expect(res.status).to.equal(200)).`,
    api: $localize`:Lists what both kinds of request script can use; the names are code and are not translated:Both can use variables.get, variables.set (for this session, so the next request can use it), variables.replaceIn, console.log, and crypto.sha256, crypto.hmac, crypto.randomUUID, crypto.base64Encode and crypto.base64Decode.`,
    sandbox: $localize`:Says how request scripts are confined:Scripts run in a sandbox with no access to your files, other programs or the network, and stop after 1 second or 32 MB. A script from a file, the agent, an import or a paste asks before it first runs.`,
  };

  /**
   * Gets the texts of the Docs tab (#1675), marked here because a binding can't be.
   */
  protected readonly docsText: Readonly<
    Record<'edit' | 'done' | 'empty' | 'placeholder' | 'hint' | 'label', string>
  > = {
    edit: $localize`:Button that starts editing a request's documentation:Edit`,
    done: $localize`:Button that stops editing a request's documentation and shows it formatted:Done`,
    empty: $localize`:Shown in a request's Docs tab when it has no documentation yet:No docs yet. Say what this request does, what it expects and what it returns.`,
    placeholder: $localize`:Placeholder of the box a request's documentation is written in:What this endpoint does, what it expects, what it returns… Markdown works here.`,
    hint: $localize`:Hint beneath the box a request's documentation is written in:Written in markdown and saved with the request. The agent writes here when it adds an endpoint, so the explanation stays with the request.`,
    label: $localize`:Accessible name of the box a request's documentation is written in:Request docs`,
  };

  /**
   * Holds whether the Docs tab shows the markdown being written rather than how it reads. A request
   * with no docs opens straight into writing them.
   */
  protected readonly editingDocs: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Makes docs inert for the Docs tab (#1675): they can come from a file anyone wrote, so an image
   * is shown as a link rather than fetched, and raw HTML as text.
   */
  protected readonly inertDocs: (markdown: string) => string = inertDocs;

  /**
   * Holds whether the response pane shows the latest send's results rather than the response.
   */
  protected readonly showTests: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets the results of this request's latest send, or undefined when it had nothing to run.
   */
  protected readonly report: Signal<ApiTestReport | undefined> = computed(
    (): ApiTestReport | undefined => this.workspace.testReport(this.panel().id),
  );

  /**
   * Gets whether everything the latest send checked passed and no script stopped.
   */
  protected readonly reportPassed: Signal<boolean> = computed((): boolean => {
    const report: ApiTestReport | undefined = this.report();
    if (report === undefined) {
      return false;
    }
    const { passed, total } = reportCounts(report);
    return (
      passed === total &&
      report.errors === undefined &&
      report.notAllowed !== true &&
      report.unread !== true
    );
  });

  /**
   * Gets the label of the button that shows the results: how many checks passed.
   */
  protected readonly reportLabel: Signal<string> = computed((): string => {
    const report: ApiTestReport | undefined = this.report();
    if (report === undefined) {
      return '';
    }
    const { passed, total } = reportCounts(report);
    return $localize`:Button showing a request's test results; the placeholders are how many passed and how many there were:Tests ${passed}:passed:/${total}:total:`;
  });

  /**
   * Holds the conversions, which turn a cURL command pasted into the URL field into the request.
   */
  private readonly conversions: ApiConversions = inject(ApiConversions);

  /**
   * Gets the fraction of the panel the response pane opens at, until the user drags the divider.
   */
  protected readonly responseFraction: number = RESPONSE_FRACTION;

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds the problems last marked in the raw body editor.
   */
  private readonly bodyMarkers: WritableSignal<readonly CodeFieldMarker[]> = signal<
    readonly CodeFieldMarker[]
  >([]);

  /**
   * Holds the diagnostics service's listener for this panel's provider, or null once disconnected.
   */
  private publish: ((diagnostics: readonly Diagnostic[]) => void) | null = null;

  /**
   * Holds the tab's event streams.
   */
  private readonly streams: ApiEventStreams = inject(ApiEventStreams);

  /**
   * Holds the tab's WebSockets.
   */
  private readonly sockets: ApiSockets = inject(ApiSockets);

  /**
   * Holds the tab's gRPC calls.
   */
  private readonly grpcCalls: ApiGrpcCalls = inject(ApiGrpcCalls);

  /**
   * Holds the section last chosen, remembered across requests and launches.
   */
  protected readonly section: WritableSignal<RequestSection> =
    this.remembered.acrossLaunches<RequestSection>('apiExplorer.requestSection', 'params');

  /**
   * Gets the request's kind: one this build knows, or null for a newer build's.
   */
  protected readonly kind: Signal<ApiRequestKind | null> = computed((): ApiRequestKind | null => {
    const request: ApiRequest | undefined = this.request();
    const kind: string = request === undefined ? 'http' : requestKindOf(request);
    return isApiRequestKind(kind) ? kind : null;
  });

  /**
   * Gets the sections the request's kind offers, for the tab strip.
   */
  protected readonly sectionTabs: Signal<readonly TabListTab[]> = computed(
    (): readonly TabListTab[] =>
      SECTIONS_BY_KIND[this.kind() ?? 'http'].map((id: RequestSection): TabListTab => ({
        value: id,
        label:
          SECTIONS.find(
            (item: { readonly id: RequestSection; readonly label: string }): boolean =>
              item.id === id,
          )?.label ?? KIND_SECTIONS[id as keyof typeof KIND_SECTIONS],
      })),
  );

  /**
   * Gets the section shown: the one last chosen when the request's kind has it, else the kind's first.
   */
  protected readonly shownSection: Signal<RequestSection> = computed((): RequestSection => {
    const offered: readonly RequestSection[] = SECTIONS_BY_KIND[this.kind() ?? 'http'];
    return offered.includes(this.section()) ? this.section() : offered[0];
  });

  /**
   * Gets the request kinds offered by the kind picker.
   */
  protected readonly kindOptions: readonly DropdownOption[] = [
    { value: 'http', label: 'HTTP' },
    { value: 'graphql', label: 'GraphQL' },
    {
      value: 'sse',
      label: $localize`:A request kind that reads server-sent events:Event Stream`,
    },
    { value: 'websocket', label: 'WebSocket' },
    { value: 'grpc', label: 'gRPC' },
    { value: 'soap', label: 'SOAP' },
  ];

  /**
   * Gets the SOAP versions offered by the version picker.
   */
  protected readonly soapVersionOptions: readonly DropdownOption[] = [
    { value: '1.1', label: 'SOAP 1.1' },
    { value: '1.2', label: 'SOAP 1.2' },
  ];

  /**
   * Gets the texts of the gRPC and SOAP kinds, marked here because a binding can't be.
   */
  protected readonly rpcText: Readonly<
    Record<
      | 'call'
      | 'cancel'
      | 'callTitle'
      | 'cancelTitle'
      | 'grpcHint'
      | 'soapHint'
      | 'version'
      | 'action'
      | 'envelope'
      | 'metadata'
      | 'metadataKey',
      string
    >
  > = {
    metadata: $localize`:Accessible name of a gRPC request's metadata list:gRPC metadata`,
    metadataKey: $localize`:Column heading of a gRPC metadata key:Key`,
    call: $localize`:Button that starts a gRPC call:Call`,
    cancel: $localize`:Button that cancels a running gRPC call:Cancel`,
    callTitle: $localize`:Tooltip of the button that starts a gRPC call:Call the method and show what the server sends`,
    cancelTitle: $localize`:Tooltip of the button that cancels a gRPC call:Cancel the call`,
    grpcHint: $localize`:Shown under a gRPC request's address:The address is grpc://host:port, or grpcs://host:port for TLS. Headers go as metadata. Calls go directly, not through a proxy.`,
    soapHint: $localize`:Shown under a SOAP request's address:The envelope is sent as a POST, with the action in a SOAPAction header for SOAP 1.1 or in the content type for SOAP 1.2.`,
    version: $localize`:Accessible name of the picker of a SOAP request's version:SOAP version`,
    action: $localize`:Label and placeholder of a SOAP request's action field:SOAP action`,
    envelope: $localize`:Accessible name of a SOAP request's envelope editor:SOAP envelope`,
  };

  /**
   * Gets the texts of the newer request kinds, marked here because a binding can't be.
   */
  protected readonly kindText: Readonly<
    Record<
      | 'kind'
      | 'start'
      | 'stop'
      | 'startTitle'
      | 'stopTitle'
      | 'connect'
      | 'disconnect'
      | 'connectTitle'
      | 'disconnectTitle'
      | 'variables'
      | 'unknown'
      | 'socketHint'
      | 'streamHint',
      string
    >
  > = {
    kind: $localize`:Accessible name of the picker of what kind a request is:Request kind`,
    start: $localize`:Button that starts reading an event stream:Start`,
    stop: $localize`:Button that stops an event stream:Stop`,
    startTitle: $localize`:Tooltip of the button that starts an event stream:Open the stream and show its events as they arrive`,
    stopTitle: $localize`:Tooltip of the button that stops an event stream:Stop the stream; Studio doesn't reconnect on its own`,
    connect: $localize`:Button that opens a WebSocket:Connect`,
    disconnect: $localize`:Button that closes a WebSocket:Disconnect`,
    connectTitle: $localize`:Tooltip of the button that opens a WebSocket:Open the WebSocket`,
    disconnectTitle: $localize`:Tooltip of the button that closes a WebSocket:Close the WebSocket`,
    variables: $localize`:Accessible name of a GraphQL request's variables editor:GraphQL variables`,
    unknown: $localize`:Shown for a request of a kind made by a newer Studio:This request is of a kind this version of Studio can't open. It is kept as it is when the file is saved.`,
    socketHint: $localize`:Shown under a WebSocket request's address:The address starts with ws:// or wss://. Headers, auth and query parameters go with the opening handshake.`,
    streamHint: $localize`:Shown under an event-stream request's address:Events show as they arrive. The timeout covers only the wait for the stream to begin, and a stream that ends isn't reconnected.`,
  };

  /**
   * Gets the choices for this request's own timeout.
   */
  protected readonly timeoutOptions: readonly DropdownOption[] = [
    { value: '', label: 'As Settings Say' },
    { value: '10', label: '10 Seconds' },
    { value: '30', label: '30 Seconds' },
    { value: '60', label: '1 Minute' },
    { value: '300', label: '5 Minutes' },
    { value: '0', label: 'No Limit' },
  ];

  /**
   * Gets the choices for this request's own redirects.
   */
  protected readonly redirectOptions: readonly DropdownOption[] = [
    { value: '', label: 'As Settings Say' },
    { value: 'follow', label: 'Follow' },
    { value: 'report', label: 'Do Not Follow' },
  ];

  /**
   * Gets the choices for whether this request verifies the server's certificate.
   */
  protected readonly verifyOptions: readonly DropdownOption[] = [
    {
      value: '',
      label: $localize`:A request's certificate check follows Accept Self-Signed Certificates in Settings:As Settings Say`,
    },
    { value: 'on', label: $localize`:A request always verifies the server's certificate:Verify` },
    {
      value: 'off',
      label: $localize`:A request accepts any server certificate without verifying it:Don't Verify`,
    },
  ];

  /**
   * Gets the choices for the most redirects this request follows.
   */
  protected readonly maxRedirectOptions: readonly DropdownOption[] = [
    {
      value: '',
      label: $localize`:A request's redirect limit follows Maximum Redirects in Settings:As Settings Say`,
    },
    ...['1', '5', '10', '20', '50'].map((count: string): DropdownOption => ({
      value: count,
      label: count,
    })),
  ];

  /**
   * Gets the choices for whether this request may use HTTP/2.
   */
  protected readonly http2Options: readonly DropdownOption[] = [
    {
      value: '',
      label: $localize`:A request's use of HTTP/2 follows Allow HTTP/2 in Settings:As Settings Say`,
    },
    {
      value: 'on',
      label: $localize`:A request uses HTTP/2 when the server offers it:Allow`,
    },
    {
      value: 'off',
      label: $localize`:A request is always sent as HTTP/1.1, never HTTP/2:HTTP/1.1 Only`,
    },
  ];

  /**
   * Gets the texts of the TLS, redirect-limit and HTTP/2 rows, marked here because a binding can't
   * be.
   */
  protected readonly tlsText: Readonly<
    Record<
      | 'verify'
      | 'verifyDescription'
      | 'maxRedirects'
      | 'maxRedirectsDescription'
      | 'unverified'
      | 'unverifiedTitle'
      | 'http2'
      | 'http2Description'
      | 'protocolTitle',
      string
    >
  > = {
    verify: $localize`:Label of a request's setting that says whether the server's certificate is checked:Verify TLS Certificates`,
    verifyDescription: $localize`:Description of a request's certificate check setting:Whether this request checks the server's certificate.`,
    maxRedirects: $localize`:Label of a request's setting for the most redirects it follows:Maximum Redirects`,
    maxRedirectsDescription: $localize`:Description of a request's redirect limit setting:The most redirects this request follows.`,
    unverified: $localize`:Mark on a response whose server certificate was not checked:certificate not verified`,
    unverifiedTitle: $localize`:Tooltip on the mark of a response whose server certificate was not checked:The server's certificate wasn't checked, by this request's Settings tab or by Accept Self-Signed Certificates in Settings.`,
    http2: $localize`:Label of a request's setting that says whether it may use HTTP/2:HTTP/2`,
    http2Description: $localize`:Description of a request's HTTP/2 setting:Whether this request uses HTTP/2 when an HTTPS server offers it.`,
    protocolTitle: $localize`:Tooltip on the protocol shown in a response's summary, such as HTTP/2:The protocol the response came by`,
  };

  /**
   * Gets the tooltips of the response summary's timings and sizes, marked here because a binding
   * can't be.
   */
  protected readonly metricText: Readonly<
    Record<'totalTitle' | 'firstByteTitle' | 'sizeTitle' | 'wireTitle', string>
  > = {
    totalTitle: $localize`:Tooltip on a response's total time:From sending the request to the whole body arriving`,
    firstByteTitle: $localize`:Tooltip on a response's time to first byte:From sending the request to the status and headers arriving`,
    sizeTitle: $localize`:Tooltip on a response body's size:The body's size once decompressed, as shown below`,
    wireTitle: $localize`:Tooltip on a response body's size on the wire:The body's size as it came over the network, compressed`,
  };

  /**
   * Gets the method options offered by the method picker.
   */
  protected readonly methodOptions: readonly DropdownOption[] = HTTP_METHODS.map(
    (method: HttpMethod): DropdownOption => ({ value: method, label: method }),
  );

  /**
   * Gets the body-kind options offered by the body-kind picker.
   */
  protected readonly bodyKindOptions: readonly DropdownOption[] = BODY_KINDS.map(
    (kind: { readonly id: HttpBodyKind; readonly label: string }): DropdownOption => ({
      value: kind.id,
      label: kind.label,
    }),
  );

  /**
   * Gets the request being edited, or undefined once it has been deleted from under this tab.
   */
  protected readonly request: Signal<ApiRequest | undefined> = computed(
    (): ApiRequest | undefined =>
      this.workspace
        .requests()
        .find((candidate: ApiRequest): boolean => candidate.id === this.panel().id),
  );

  /**
   * Gets whether this request is currently in flight.
   */
  protected readonly sending: Signal<boolean> = computed((): boolean => {
    const id: string = this.panel().id;
    switch (this.kind()) {
      case 'sse':
        return this.streams.stateOf(id)?.running === true;
      case 'websocket': {
        const status: string | undefined = this.sockets.stateOf(id)?.status;
        return status === 'connecting' || status === 'open';
      }
      case 'grpc': {
        const status: string | undefined = this.grpcCalls.stateOf(id)?.status;
        return status === 'starting' || status === 'open';
      }
      default:
        return this.workspace.inFlight().has(id);
    }
  });

  /**
   * Gets what the tool strip's button says and does for the request's kind: send or cancel, start or
   * stop a stream, connect or disconnect a socket.
   */
  protected readonly action: Signal<{
    readonly label: string;
    readonly tooltip: string;
    readonly icon: Icon;
  }> = computed((): { readonly label: string; readonly tooltip: string; readonly icon: Icon } => {
    const busy: boolean = this.sending();
    switch (this.kind()) {
      case 'sse':
        return busy
          ? { label: this.kindText.stop, tooltip: this.kindText.stopTitle, icon: Icon.STOP }
          : { label: this.kindText.start, tooltip: this.kindText.startTitle, icon: Icon.PLAY };
      case 'websocket':
        return busy
          ? {
              label: this.kindText.disconnect,
              tooltip: this.kindText.disconnectTitle,
              icon: Icon.STOP,
            }
          : {
              label: this.kindText.connect,
              tooltip: this.kindText.connectTitle,
              icon: Icon.PLAY,
            };
      case 'grpc':
        return busy
          ? { label: this.rpcText.cancel, tooltip: this.rpcText.cancelTitle, icon: Icon.STOP }
          : { label: this.rpcText.call, tooltip: this.rpcText.callTitle, icon: Icon.SEND };
      default:
        return busy
          ? { label: 'Cancel', tooltip: 'Cancel this request', icon: Icon.STOP }
          : { label: 'Send', tooltip: 'Send this request', icon: Icon.SEND };
    }
  });

  /**
   * Gets the latest outcome for this request, or null when it has not been sent this session.
   */
  protected readonly outcome: Signal<HttpOutcome | null> = computed((): HttpOutcome | null => {
    // Read the in-flight set so a completed send re-evaluates this: the outcome map is written before
    // the id is removed from the set, so the set is the later of the two signals to settle.
    this.workspace.inFlight();
    return this.workspace.outcome(this.panel().id);
  });

  /**
   * Gets whether the response pane is shown: once the request has been sent this session, or is in
   * flight. Until then the request has the whole panel, and the pane opens with the first send.
   */
  protected readonly responseVisible: Signal<boolean> = computed((): boolean => {
    const id: string = this.panel().id;
    switch (this.kind()) {
      case 'sse':
        return this.streams.stateOf(id) !== undefined;
      case 'websocket':
        return this.sockets.stateOf(id) !== undefined;
      case 'grpc':
        return this.grpcCalls.stateOf(id) !== undefined;
      default:
        return this.sending() || this.outcome() !== null;
    }
  });

  /**
   * Gets the latest response, or null when the request has not been sent or did not produce one.
   */
  protected readonly response: Signal<HttpResponse | null> = computed((): HttpResponse | null => {
    const outcome: HttpOutcome | null = this.outcome();
    return outcome !== null && outcome.kind === 'response' ? outcome : null;
  });

  /**
   * Gets the URL as it will actually be sent, each reference shown as its value from whichever scope
   * it comes from, with a hover saying which. Shown beneath the URL bar whenever the URL holds a
   * reference, so a wrong or missing variable is visible before the request is sent rather than after
   * it fails. A secret shows masked; a dynamic or prompt reference shows as written, since it has no
   * value until the send.
   */
  protected readonly resolvedUrl: Signal<readonly UrlPiece[]> = computed(
    (): readonly UrlPiece[] => {
      const request: ApiRequest | undefined = this.request();
      if (request === undefined) {
        return [];
      }
      const uses: readonly ApiVariableUse[] = this.workspace.variableUses([request.url], request);
      if (uses.length === 0) {
        return [];
      }
      return this.urlPieces(request, uses);
    },
  );

  /**
   * Gets the references the request makes that have no value, warned of beneath the URL bar.
   */
  protected readonly undefinedVariables: Signal<string> = computed((): string => {
    const request: ApiRequest | undefined = this.request();
    return request === undefined
      ? ''
      : this.workspace
          .undefinedVariables(request)
          .map((name: string): string => `{{${name}}}`)
          .join(', ');
  });

  /**
   * Gets every reference the request makes — in its address, parameters, headers (its own and those
   * it inherits), body and auth — with what each resolves to and where from, for the Variables tab.
   */
  protected readonly variableUses: Signal<readonly ApiVariableUse[]> = computed(
    (): readonly ApiVariableUse[] => {
      const request: ApiRequest | undefined = this.request();
      return request === undefined
        ? []
        : this.workspace.variableUses(this.workspace.requestTexts(request), request);
    },
  );

  /**
   * Gets what the sentence under an inheriting auth says — what it inherits and from where — and
   * whether what it inherits is OAuth 2.0, whose token row it then shows too.
   */
  protected readonly inheritedAuth: Signal<{
    readonly kind: string | null;
    readonly from: string | null;
    readonly token: boolean;
  }> = computed(
    (): { readonly kind: string | null; readonly from: string | null; readonly token: boolean } => {
      const request: ApiRequest | undefined = this.request();
      const effective: ApiEffectiveAuth | undefined =
        request === undefined ? undefined : this.workspace.effectiveAuth(request);
      return effective === undefined || effective.from === null
        ? { kind: null, from: null, token: false }
        : {
            kind: authKindText(effective.auth),
            from: pathLabel(this.workspace.folderPath(effective.from.id)),
            token: effective.auth.kind === 'oauth2',
          };
    },
  );

  /**
   * Constructs the panel, registering its body diagnostics with the view and publishing them whenever
   * the marked problems or the request's name change.
   */
  public constructor() {
    panelSequence += 1;
    const unregister: () => void = this.diagnostics.register({
      id: `api-request-body-${panelSequence}`,
      connect: (onChange: (diagnostics: readonly Diagnostic[]) => void): (() => void) => {
        this.publish = onChange;
        return (): void => {
          this.publish = null;
        };
      },
    });
    effect((): void => {
      const request: ApiRequest | undefined = this.request();
      const markers: readonly CodeFieldMarker[] = this.bodyMarkers();
      this.publish?.(request === undefined ? [] : diagnosticsForBody(request, markers));
    });
    // A script too long for the question that allows it is allowed only once it has been in front of
    // the user here, as it reads now.
    effect((): void => {
      const request: ApiRequest | undefined = this.request();
      if (this.section() === 'scripts' && request !== undefined) {
        this.scripts.shown(request.id, 'pre', request.preRequestScript ?? '');
        this.scripts.shown(request.id, 'post', request.postResponseScript ?? '');
      }
    });
    inject(DestroyRef).onDestroy(unregister);
  }

  /**
   * Records the problems marked in the raw body editor.
   * @param markers The problems.
   */
  protected onBodyMarkers(markers: readonly CodeFieldMarker[]): void {
    this.bodyMarkers.set(markers);
  }

  /**
   * Offers a body's editor to the explorer's Find.
   * @param editor The editor, which Find lets go of when it is disposed.
   */
  protected onBodyEditor(editor: MonacoApi.editor.ICodeEditor): void {
    this.find.attach(this.panel().id, editor);
  }

  /**
   * Sends the request, or cancels it when it is already in flight.
   */
  protected send(): void {
    const id: string = this.panel().id;
    const busy: boolean = this.sending();
    switch (this.kind()) {
      case 'sse':
        if (busy) {
          this.streams.stop(id);
        } else {
          void this.streams.start(id);
        }
        return;
      case 'websocket':
        if (busy) {
          this.sockets.disconnect(id);
        } else {
          void this.sockets.connect(id);
        }
        return;
      case 'grpc':
        if (busy) {
          this.grpcCalls.cancel(id);
        } else {
          void this.grpcCalls.start(id);
        }
        return;
      case null:
        return;
      default:
        if (busy) {
          this.workspace.cancel(id);
        } else {
          void this.workspace.send(id);
        }
    }
  }

  /**
   * Changes what kind the request is, keeping what was written under every kind, so switching back
   * loses nothing. A GraphQL request starts with an empty operation.
   * @param value The kind picked.
   */
  protected setKind(value: string): void {
    const request: ApiRequest | undefined = this.request();
    if (request === undefined || !isApiRequestKind(value) || value === this.kind()) {
      return;
    }
    this.update({
      kind: value === 'http' ? undefined : value,
      ...(value === 'graphql' && request.graphql === undefined ? { graphql: EMPTY_GRAPHQL } : {}),
      ...(value === 'grpc' && request.grpc === undefined ? { grpc: EMPTY_GRPC } : {}),
      ...(value === 'soap' ? this.asSoap(request) : {}),
    });
  }

  /**
   * Gets what a request becomes a SOAP request with: version 1.1 and no action, unless it has them
   * already, and an XML body — an empty envelope when it has no text yet.
   * @param request The request.
   * @returns Returns the fields to change.
   */
  private asSoap(request: ApiRequest): Partial<ApiRequest> {
    return {
      ...(request.soap === undefined ? { soap: EMPTY_SOAP } : {}),
      body: {
        kind: 'xml',
        text:
          request.body.text.trim() === ''
            ? emptyEnvelope(request.soap?.version ?? EMPTY_SOAP.version)
            : request.body.text,
        fields: request.body.fields,
      },
    };
  }

  /**
   * Changes a SOAP request's version, and its envelope's namespace with it when the envelope uses the
   * old version's.
   * @param value The version picked.
   */
  protected setSoapVersion(value: string): void {
    const request: ApiRequest | undefined = this.request();
    if (request === undefined || (value !== '1.1' && value !== '1.2')) {
      return;
    }
    const soap: ApiSoap = request.soap ?? EMPTY_SOAP;
    if (soap.version === value) {
      return;
    }
    this.update({
      soap: { ...soap, version: value },
      body: {
        ...request.body,
        text: request.body.text.replaceAll(
          ENVELOPE_NAMESPACES[soap.version],
          ENVELOPE_NAMESPACES[value],
        ),
      },
    });
  }

  /**
   * Changes a SOAP request's action.
   * @param action The action.
   */
  protected setSoapAction(action: string): void {
    const request: ApiRequest | undefined = this.request();
    if (request !== undefined) {
      this.update({ soap: { ...(request.soap ?? EMPTY_SOAP), action } });
    }
  }

  /**
   * Changes a SOAP request's envelope.
   * @param text The envelope.
   */
  protected setEnvelope(text: string): void {
    const request: ApiRequest | undefined = this.request();
    if (request !== undefined) {
      this.update({ body: { kind: 'xml', text, fields: request.body.fields } });
    }
  }

  /**
   * Changes a GraphQL request's variables.
   * @param variables The variables, as JSON text.
   */
  protected setGraphqlVariables(variables: string): void {
    const request: ApiRequest | undefined = this.request();
    if (request !== undefined) {
      this.update({ graphql: { ...(request.graphql ?? EMPTY_GRAPHQL), variables } });
    }
  }

  /**
   * Turns a cURL command pasted into the URL field into the request, rather than pasting it as the
   * address. Anything else pastes as it would.
   * @param event The paste.
   */
  protected onUrlPaste(event: ClipboardEvent): void {
    const text: string = event.clipboardData?.getData('text/plain') ?? '';
    if (this.conversions.pasteInto(this.panel().id, text)) {
      event.preventDefault();
    }
  }

  /**
   * Renames the request, keeping its tab title in step.
   * @param name The new name.
   */
  protected rename(name: string): void {
    this.workspace.updateRequest(this.panel().id, { name });
    this.opener.retitle(this.panel().id, name);
  }

  /**
   * Applies a partial change to the request.
   * @param changes The fields to change.
   */
  protected update(changes: Partial<ApiRequest>): void {
    this.workspace.updateRequest(this.panel().id, changes);
  }

  /**
   * Gets the texts of the Tags row, marked here because a binding can't be.
   */
  protected readonly runText: Readonly<
    Record<'tags' | 'tagsDescription' | 'tagsPlaceholder', string>
  > = {
    tags: $localize`:Label of the tags of an API request, which a collection run picks requests by:Tags`,
    tagsDescription: $localize`:Explains the tags of an API request:A collection run can be limited to requests with a tag.`,
    tagsPlaceholder: $localize`:Placeholder of the tags of an API request:smoke, orders`,
  };

  /**
   * Gets the request's tags as they are typed: separated by commas (#1670).
   */
  protected readonly tagsText: (tags: readonly string[] | undefined) => string = tagsText;

  /**
   * Stores the tags typed, once the field is left, so a comma typed is not tidied away mid-word.
   * @param text The tags, separated by commas.
   */
  protected setTags(text: string): void {
    const tags: readonly string[] = parseTags(text);
    this.update({ tags: tags.length === 0 ? undefined : tags });
  }

  /**
   * Stores a script the user typed in its editor, which makes it theirs: it runs without asking.
   * @param phase When the script runs.
   * @param script The script.
   */
  protected setScript(phase: ApiScriptPhase, script: string): void {
    this.workspace.setScript(this.panel().id, phase, script);
  }

  /**
   * Applies an edit from a property grid to one row of a field list, dropping a row the user has
   * blanked out entirely.
   * @param list Which list the row belongs to.
   * @param edit The edit reported by the grid.
   */
  protected updateField(list: FieldList, edit: PropertyGridEdit): void {
    this.writeFields(list, (fields: readonly HttpField[]): readonly HttpField[] =>
      editField(fields, edit),
    );
  }

  /**
   * Stores a row the user has started typing into the grid's blank row, under the identity the grid
   * handed over — which is what keeps the caret in the cell being typed into.
   * @param list Which list the row belongs to.
   * @param row The new row.
   */
  protected addField(list: FieldList, row: PropertyGridRow): void {
    this.writeFields(list, (fields: readonly HttpField[]): readonly HttpField[] =>
      addField(fields, row),
    );
  }

  /**
   * Removes a row from a field list.
   * @param list Which list the row belongs to.
   * @param id The row identifier.
   */
  protected removeField(list: FieldList, id: string): void {
    this.writeFields(list, (fields: readonly HttpField[]): readonly HttpField[] =>
      removeField(fields, id),
    );
  }

  /**
   * Applies a transformation to one of the request's field lists and writes it back.
   * @param list Which list to transform.
   * @param transform The transformation to apply.
   */
  private writeFields(
    list: FieldList,
    transform: (fields: readonly HttpField[]) => readonly HttpField[],
  ): void {
    const request: ApiRequest | undefined = this.request();
    if (request === undefined) {
      return;
    }
    switch (list) {
      case 'params':
        this.update({ params: transform(request.params) });
        return;
      case 'headers':
        this.update({ headers: transform(request.headers) });
        return;
      case 'body':
        this.update({ body: { ...request.body, fields: transform(request.body.fields) } });
        return;
    }
  }

  /**
   * Changes the body kind, keeping whatever was typed under the previous kind. The problems marked
   * under the previous kind's grammar are dropped; the editor re-marks the text under the new one.
   * @param kind The kind to switch to.
   */
  protected setBodyKind(kind: string): void {
    const request: ApiRequest | undefined = this.request();
    if (request === undefined) {
      return;
    }
    const body: HttpBody = { ...request.body, kind: kind as HttpBodyKind };
    this.bodyMarkers.set([]);
    this.update({ body });
  }

  /**
   * Changes the auth scheme, resetting its fields to the new scheme's empty form.
   * @param kind The scheme to switch to.
   */
  protected setAuthKind(kind: string): void {
    this.update({ auth: blankAuth(kind) });
  }

  /**
   * Says, for a hover, what a reference in the Variables tab resolves to and where from.
   * @param use The reference.
   * @returns Returns the line.
   */
  protected useTitle(use: ApiVariableUse): string {
    return useText(use.reference.name, use.resolved, this.pendingText(use));
  }

  /**
   * Starts Set as Variable on the text selected in the URL: the dialog names the variable and picks
   * its scope, and the reference then takes the selection's place.
   */
  protected setAsVariable(): void {
    const request: ApiRequest | undefined = this.request();
    const selection: TextFieldSelection | null = this.urlField()?.selection() ?? null;
    if (request === undefined || selection === null) {
      return;
    }
    const url: string = request.url;
    this.scopes.startSetAs({
      value: url.slice(selection.start, selection.end),
      requestId: request.id,
      replace: (reference: string): void => {
        // The URL as it is when the dialog closes, in case it changed meanwhile.
        const now: string = this.workspace.request(request.id)?.url ?? url;
        if (
          now.slice(selection.start, selection.end) === url.slice(selection.start, selection.end)
        ) {
          // By the request's id rather than this panel's: the dock may have rebuilt the panel since.
          this.workspace.updateRequest(request.id, {
            url: `${now.slice(0, selection.start)}${reference}${now.slice(selection.end)}`,
          });
        }
      },
    });
  }

  /**
   * Applies an edit to one of the request's own variables.
   * @param edit The edit the grid reported.
   */
  protected editVariable(edit: PropertyGridEdit): void {
    this.update({ variables: editField(this.request()?.variables ?? [], edit) });
  }

  /**
   * Adds one of the request's own variables.
   * @param row The row.
   */
  protected addVariable(row: PropertyGridRow): void {
    this.update({ variables: addField(this.request()?.variables ?? [], row) });
  }

  /**
   * Removes one of the request's own variables.
   * @param id The row.
   */
  protected removeVariable(id: string): void {
    this.update({ variables: removeField(this.request()?.variables ?? [], id) });
  }

  /**
   * Splits the URL into the pieces the preview shows.
   * @param request The request.
   * @param uses The references in the URL, once each.
   * @returns Returns the pieces.
   */
  private urlPieces(request: ApiRequest, uses: readonly ApiVariableUse[]): readonly UrlPiece[] {
    const url: string = request.url;
    const missing: ReadonlySet<string> = new Set<string>(
      this.workspace.undefinedVariables(request),
    );
    const pieces: UrlPiece[] = [];
    let at: number = 0;
    for (const reference of referencesIn(url)) {
      const use: ApiVariableUse | undefined = uses.find(
        (candidate: ApiVariableUse): boolean => candidate.reference.name === reference.name,
      );
      if (reference.start > at) {
        pieces.push({ text: url.slice(at, reference.start), title: '', missing: false });
      }
      const written: string = url.slice(reference.start, reference.end);
      pieces.push({
        text: use?.resolved === undefined ? written : this.workspace.preview(written, request),
        title: use === undefined ? '' : this.useTitle(use),
        missing: missing.has(reference.name),
      });
      at = reference.end;
    }
    if (at < url.length) {
      pieces.push({ text: url.slice(at), title: '', missing: false });
    }
    return pieces;
  }

  /**
   * Says what a reference with no value is: one that gets a value when the request is sent, or one
   * that is not defined.
   * @param use The reference.
   * @returns Returns the words.
   */
  private pendingText(use: ApiVariableUse): string {
    return use.reference.kind === 'dynamic' || use.reference.kind === 'prompt'
      ? this.variableText.atSend
      : this.variableText.pending;
  }

  /**
   * Applies a partial change to the current auth scheme.
   * @param changes The auth fields to change.
   */
  protected updateAuth(changes: Record<string, string | boolean>): void {
    const request: ApiRequest | undefined = this.request();
    if (request === undefined) {
      return;
    }
    const auth: HttpAuth = { ...request.auth, ...changes };
    this.update({ auth });
  }

  /**
   * Names the keychain entry of one of the request's secret auth fields.
   * @param field The field.
   * @returns Returns the key.
   */
  protected readonly authSecretKey: (field: string) => string = (field: string): string =>
    this.workspace.authSecretKey(this.panel().id, field);

  /**
   * Marks a field of the request's auth secret, or plain again.
   * @param change The field and whether it is a secret.
   */
  protected setAuthSecret(change: ApiAuthSecretChange): void {
    const request: ApiRequest | undefined = this.request();
    if (request !== undefined) {
      this.update({ auth: withAuthSecret(request.auth, change.field, change.secret) });
    }
  }

  /**
   * Names the keychain entry of one of the request's secret variables.
   * @param rowId The variable's row identifier.
   * @returns Returns the key.
   */
  protected requestSecretKey(rowId: string): string {
    return this.workspace.variableSecretKey('request', this.panel().id, rowId);
  }

  /**
   * Formats a byte count for the response summary.
   * @param bytes The byte count.
   * @returns Returns the formatted size.
   */
  protected formatSize(bytes: number): string {
    if (bytes < 1024) {
      return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
      return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  /**
   * Words the time the response's head took to arrive, for the summary beside the total.
   * @param response The response.
   * @returns Returns the text, such as `12 ms to first byte`.
   */
  protected firstByteText(response: HttpResponse): string {
    const ms: number = Math.round(response.timings.firstByteMs);
    return $localize`:Response summary, milliseconds until the response's status and headers arrived:${ms}:ms: ms to first byte`;
  }

  /**
   * Words the size the response's body came over the wire at, for the summary beside its decoded size.
   * @param response The response.
   * @returns Returns the text, such as `340 B on the wire`, or null when the body wasn't compressed,
   * was cut at the size limit (only part of it came), or is from history kept before the size on the
   * wire was recorded — when there is nothing true to add.
   */
  protected wireSizeText(response: HttpResponse): string | null {
    const wire: number | undefined = response.wireBytes;
    if (wire === undefined || wire === response.sizeBytes || response.truncated === true) {
      return null;
    }
    const size: string = this.formatSize(wire);
    return $localize`:Response summary, the size the body came over the network at, before it was decompressed:${size}:size: on the wire`;
  }

  /**
   * Sets this request's own timeout.
   * @param value The choice: seconds, or the empty string for the setting's.
   */
  protected setTimeoutChoice(value: string): void {
    this.update({ timeoutSeconds: value === '' ? undefined : Number(value) });
  }

  /**
   * Sets whether this request follows redirects.
   * @param value The choice, or the empty string for the setting's.
   */
  protected setRedirectChoice(value: string): void {
    this.update({ followRedirects: value === '' ? undefined : value === 'follow' });
  }

  /**
   * Sets whether this request verifies the server's certificate.
   * @param value The choice: `on`, `off`, or the empty string for the setting's.
   */
  protected setVerifyChoice(value: string): void {
    if (value === 'off') {
      // The user's own choice, so sending it doesn't ask whether the collection may.
      this.tls.authorUnverified(this.panel().id);
    }
    this.update({ verifyTls: value === '' ? undefined : value === 'on' });
  }

  /**
   * Sets whether this request may use HTTP/2.
   * @param value The choice: `on`, `off`, or the empty string for the setting's.
   */
  protected setHttp2Choice(value: string): void {
    this.update({ allowHttp2: value === '' ? undefined : value === 'on' });
  }

  /**
   * Sets the most redirects this request follows.
   * @param value The choice: a count, or the empty string for the setting's.
   */
  protected setMaxRedirectsChoice(value: string): void {
    this.update({ maxRedirects: value === '' ? undefined : Number(value) });
  }

  /**
   * Resolves the language the request body is edited as, from the kind it is sent as.
   * @param kind The body kind.
   * @returns Returns the Monaco language identifier.
   */
  protected bodyLanguage(kind: HttpBodyKind): string {
    return languageForBodyKind(kind);
  }

  /**
   * Gets the cookie jar of the request's collection, whose cookies its response's Cookies tab lists.
   * @param request The request.
   * @returns Returns the jar's name, or null for a request outside a collection.
   */
  protected cookieJar(request: ApiRequest): string | null {
    return this.workspace.cookieJarOf(request);
  }

  /**
   * Keeps a response on the request as an example, in its Examples tab.
   * @param response The response.
   */
  protected keepExample(response: HttpResponse): void {
    const request: ApiRequest | undefined = this.request();
    if (request === undefined) {
      return;
    }
    // The history's copy of this send has any secret a server echoed back masked: an example goes
    // into the file, where a secret never does (#1665).
    const kept: HttpOutcome | undefined = this.workspace
      .history()
      .find((entry: ApiHistoryEntry): boolean => entry.requestId === request.id)?.outcome;
    const source: HttpResponse =
      kept?.kind === 'response' && kept.id === response.id && kept.status === response.status
        ? kept
        : response;
    this.update({
      examples: [...(request.examples ?? []), exampleOf(source, crypto.randomUUID(), Date.now())],
    });
  }

  /**
   * Classifies a status code, so the summary can colour it.
   * @param status The status code.
   * @returns Returns the class suffix for the status.
   */
  protected statusTone(status: number): string {
    if (status < 300) {
      return 'ok';
    }
    return status < 400 ? 'redirect' : 'error';
  }
}
