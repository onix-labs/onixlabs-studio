import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  Signal,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { DomSanitizer, SafeHtml, SafeUrl } from '@angular/platform-browser';
import { DecimalPipe, NgTemplateOutlet } from '@angular/common';
import type * as MonacoApi from 'monaco-editor';
import { Button } from '@shared/angular/components/forms/button/button';
import { CodeField } from '@shared/angular/components/forms/code-field/code-field';
import { TabList, TabListTab } from '@shared/angular/components/forms/tab-list/tab-list';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Icon } from '@shared/angular/icons/icon';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';
import { Settings } from '@shared/angular/services/settings/settings';
import type { ApiBodyPreview, ApiHeaderLine, ApiTimelineHop } from '@shared/api/api-client-bytes';
import type { HttpResponse } from '@shared/api/api-client-types';
import type { ApiCookie } from '@shared/api/api-cookies';
import type { ApiConsoleLine } from '@shared/api/api-scripts';
import { ApiHttp } from '../../api-http/api-http';
import {
  filterBody,
  filterKind,
  FilterResult,
  headerRows,
  hexDumpOf,
  imageDataUrl,
  prettyBody,
  responseLanguage,
  responsePreview,
  sandboxedDocument,
  suggestedName,
} from '../response-body';

/**
 * The tabs of a response: its body, its headers, its cookies, and the timeline of the send.
 */
type ResponseTab = 'body' | 'headers' | 'cookies' | 'timeline';

/**
 * How a body is shown: as the server sent it, or formatted (JSON indented, a page rendered).
 */
type BodyMode = 'pretty' | 'raw';

/**
 * Shows one response (#1672): its body — pretty or raw, filtered by JSONPath or XPath, an image, a
 * page in a sandbox that runs nothing and fetches nothing, a PDF to open, or a hex dump of bytes — its
 * headers a line each, the cookies it set and those its collection keeps, and the timeline of the send.
 * The body can be saved to a file, and the response kept on its request as an example.
 */
@Component({
  selector: 'app-api-response-view',
  imports: [Button, CodeField, DecimalPipe, NgTemplateOutlet, TabList, TextField],
  templateUrl: './api-response-view.html',
  styleUrl: './api-response-view.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiResponseView {
  /**
   * Gets the response shown.
   */
  public readonly response: InputSignal<HttpResponse> = input.required<HttpResponse>();

  /**
   * Gets the name of the cookie jar of the request's collection, or null for none (an example).
   */
  public readonly jar: InputSignal<string | null> = input<string | null>(null);

  /**
   * Gets the request's name, which a saved body's file is named after.
   */
  public readonly requestName: InputSignal<string> = input<string>('');

  /**
   * Gets what the request's scripts wrote, which the timeline shows after the send.
   */
  public readonly console: InputSignal<readonly ApiConsoleLine[]> = input<
    readonly ApiConsoleLine[]
  >([]);

  /**
   * Gets whether something the panel projects (`responseCover`) is shown in place of the tabs'
   * content, as the test results are.
   */
  public readonly covered: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets whether the response answers a SOAP request, whose XML is laid out when pretty (#1673).
   */
  public readonly soap: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets whether the response can be kept as an example: false for one that already is.
   */
  public readonly canKeep: InputSignal<boolean> = input<boolean>(true);

  /**
   * Raised with the body's editor, so the explorer's Find can search it.
   */
  public readonly editorCreated: OutputEmitterRef<MonacoApi.editor.ICodeEditor> =
    output<MonacoApi.editor.ICodeEditor>();

  /**
   * Raised when the user keeps the response as an example.
   */
  public readonly keep: OutputEmitterRef<void> = output<void>();

  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds the request engine's client, for saving, opening and the cookie jar.
   */
  private readonly http: ApiHttp = inject(ApiHttp);

  /**
   * Holds Angular's sanitiser, which is told that a preview's page and image are safe to bind: the
   * frame's sandbox and policy, and the image element, are what keep them so.
   */
  private readonly sanitizer: DomSanitizer = inject(DomSanitizer);

  /**
   * Holds the settings, for whether a JSON body starts pretty.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Gets the words of the view.
   */
  protected readonly text: Readonly<Record<string, string>> = {
    body: $localize`:Tab of a response showing its body:Body`,
    headers: $localize`:Tab of a response showing its headers:Headers`,
    cookies: $localize`:Tab of a response showing its cookies:Cookies`,
    timeline: $localize`:Tab of a response showing the request as it was sent and each answer:Timeline`,
    sections: $localize`:Accessible name of a response's tabs:Response sections`,
    pretty: $localize`:Button that shows a response body formatted:Pretty`,
    raw: $localize`:Button that shows a response body exactly as it came:Raw`,
    preview: $localize`:Button that shows an HTML response as a page:Preview`,
    source: $localize`:Button that shows an HTML response's source:Source`,
    filterJson: $localize`:Placeholder of the field that filters a JSON response body:Filter with JSONPath, such as $.items[*].name`,
    filterXml: $localize`:Placeholder of the field that filters an XML response body:Filter with XPath, such as //item/name`,
    filter: $localize`:Accessible name of the field that filters a response body:Filter the body`,
    save: $localize`:Button that saves a response body to a file:Save to File`,
    keep: $localize`:Button that keeps a response on its request as an example:Save as Example`,
    keepHint: $localize`:Tooltip of Save as Example:Keep this response on the request, in its Examples tab. Cookies it set aren't kept.`,
    openPdf: $localize`:Button that opens a PDF response in the system's PDF viewer:Open in PDF Viewer`,
    pdfHint: $localize`:Says how a PDF response is shown:This response is a PDF. Studio opens it in your PDF viewer rather than inside the app.`,
    binaryHint: $localize`:Says that a binary response is shown as bytes:This response isn't text, so its bytes are shown in hex.`,
    hexCut: $localize`:Says only the start of a long binary response is shown:Only the first 64 KB are shown. Save it to a file to see it all.`,
    image: $localize`:Accessible name of an image response:Response image`,
    page: $localize`:Accessible name of an HTML response shown as a page:Response page`,
    pageHint: $localize`:Says how an HTML response is previewed:Shown without running its scripts or loading anything from the network.`,
    received: $localize`:Heading of the cookies a response set:Set by This Response`,
    jarHeading: $localize`:Heading of the cookies a collection keeps:Kept for This Collection`,
    noReceived: $localize`:Shown when a response set no cookies:This response set no cookies.`,
    noJar: $localize`:Shown when a collection keeps no cookies:No cookies are kept for this collection.`,
    clear: $localize`:Button that forgets every cookie a collection keeps:Clear Cookies`,
    jarHint: $localize`:Says how cookies are kept:Cookies are sent with this collection's requests as a browser sends them, and never saved in the file.`,
    name: $localize`:Column heading of a cookie's name:Name`,
    value: $localize`:Column heading of a cookie's value:Value`,
    domain: $localize`:Column heading of a cookie's domain:Domain`,
    path: $localize`:Column heading of a cookie's path:Path`,
    expires: $localize`:Column heading of when a cookie expires:Expires`,
    session: $localize`:Said of a cookie that lasts until Studio quits:Session`,
    sent: $localize`:Heading of a request as it went out, in the timeline:Sent`,
    answered: $localize`:Heading of a response as it came back, in the timeline:Received`,
    noTimeline: $localize`:Shown when a response has no timeline:There is no timeline for this response.`,
    scripts: $localize`:Heading of what a request's scripts wrote, in the timeline:Scripts Wrote`,
    masked: $localize`:Says a credential's value is hidden in the timeline:Credentials are shown masked.`,
  };

  /**
   * Holds the tab shown, remembered across requests and launches.
   */
  protected readonly tab: WritableSignal<ResponseTab>;

  /**
   * Holds whether the body is shown pretty or raw: per response, starting as the setting says.
   */
  protected readonly mode: WritableSignal<BodyMode> = signal<BodyMode>('pretty');

  /**
   * Holds whether the filter field is open.
   */
  protected readonly filtering: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the filter typed, per response.
   */
  protected readonly filter: WritableSignal<string> = signal<string>('');

  /**
   * Holds the cookies the collection keeps, once asked for.
   */
  protected readonly jarCookies: WritableSignal<readonly ApiCookie[]> = signal<
    readonly ApiCookie[]
  >([]);

  /**
   * Gets the tabs offered.
   */
  protected readonly tabs: readonly TabListTab[] = [
    { value: 'body', label: this.text['body'] },
    { value: 'headers', label: this.text['headers'] },
    { value: 'cookies', label: this.text['cookies'] },
    { value: 'timeline', label: this.text['timeline'] },
  ];

  /**
   * Gets how the body is shown.
   */
  protected readonly preview: Signal<ApiBodyPreview> = computed((): ApiBodyPreview =>
    responsePreview(this.response()),
  );

  /**
   * Gets which filter the body takes, or null.
   */
  protected readonly filterable: Signal<'json' | 'xml' | null> = computed(
    (): 'json' | 'xml' | null => filterKind(this.response()),
  );

  /**
   * Gets the text a text body is shown as: filtered when a filter is typed, else pretty or raw.
   */
  protected readonly shown: Signal<FilterResult> = computed((): FilterResult => {
    const response: HttpResponse = this.response();
    const expression: string = this.filter().trim();
    if (expression !== '' && this.filterable() !== null) {
      return filterBody(response, expression);
    }
    return {
      ok: true,
      text: this.mode() === 'pretty' ? prettyBody(response, this.soap()) : response.body,
      language: responseLanguage(response),
    };
  });

  /**
   * Gets a binary body's hex dump.
   */
  protected readonly hex: Signal<string> = computed((): string => {
    const base64: string | undefined = this.response().bodyBase64;
    return base64 === undefined ? '' : hexDumpOf(base64);
  });

  /**
   * Gets an image response's address, marked safe to bind: it is a data address of an `image/` type
   * only, and an image element runs nothing.
   */
  protected readonly imageUrl: Signal<SafeUrl | null> = computed((): SafeUrl | null => {
    const url: string | null = imageDataUrl(this.response());
    return url === null ? null : this.sanitizer.bypassSecurityTrustUrl(url);
  });

  /**
   * Gets an HTML response as the document its preview frame shows, marked safe to bind: the frame is
   * sandboxed with nothing allowed — no scripts, forms, pop-ups or navigation — and the document's own
   * policy lets nothing load from the network.
   */
  protected readonly page: Signal<SafeHtml> = computed((): SafeHtml =>
    this.sanitizer.bypassSecurityTrustHtml(sandboxedDocument(this.response().body)),
  );

  /**
   * Gets the response's header lines.
   */
  protected readonly headerLines: Signal<readonly ApiHeaderLine[]> = computed(
    (): readonly ApiHeaderLine[] => headerRows(this.response()),
  );

  /**
   * Gets the hops of the send.
   */
  protected readonly timeline: Signal<readonly ApiTimelineHop[]> = computed(
    (): readonly ApiTimelineHop[] => this.response().timeline ?? [],
  );

  /**
   * Gets whether a long line wraps.
   */
  protected readonly wrap: Signal<boolean> = this.settings.value('apiExplorer.wrapResponseBody');

  /**
   * Initializes a new instance of the {@link ApiResponseView} class.
   */
  public constructor() {
    this.tab = inject(RememberedState).acrossLaunches<ResponseTab>(
      'apiExplorer.responseTab',
      'body',
    );
    // A new response starts as the setting says, unfiltered.
    effect((): void => {
      this.response();
      // Only a new response resets the view: a change to the setting leaves this one as it is.
      untracked((): void => {
        this.mode.set(this.settings.get('apiExplorer.prettyPrintJson') ? 'pretty' : 'raw');
        this.filter.set('');
      });
    });
    // The jar is asked for when its tab is shown, and again after each response, which may have
    // changed it.
    effect((): void => {
      this.response();
      if (this.tab() === 'cookies') {
        void this.loadJar();
      }
    });
  }

  /**
   * Shows a tab.
   * @param value The tab.
   */
  protected showTab(value: string): void {
    this.tab.set(value as ResponseTab);
  }

  /**
   * Opens the filter field, or closes it and clears the filter.
   */
  protected toggleFilter(): void {
    const open: boolean = this.filtering() || this.filter() !== '';
    this.filtering.set(!open);
    if (open) {
      this.filter.set('');
    }
  }

  /**
   * Saves the body to a file the user chooses.
   * @returns Returns a promise resolving once saved, or once the user cancelled.
   */
  protected async save(): Promise<void> {
    const response: HttpResponse = this.response();
    const base64: string | undefined = response.bodyBase64;
    await this.http.saveResponse(
      base64 ?? response.body,
      base64 !== undefined,
      suggestedName(response, this.requestName()),
    );
  }

  /**
   * Opens a PDF response in the system's PDF viewer.
   * @returns Returns a promise resolving once asked.
   */
  protected async openPdf(): Promise<void> {
    const base64: string | undefined = this.response().bodyBase64;
    if (base64 !== undefined) {
      await this.http.openPdf(base64);
    }
  }

  /**
   * Forgets every cookie the collection keeps.
   * @returns Returns a promise resolving once forgotten.
   */
  protected async clearJar(): Promise<void> {
    const jar: string | null = this.jar();
    if (jar !== null) {
      await this.http.clearCookies(jar);
      await this.loadJar();
    }
  }

  /**
   * Says when a cookie expires.
   * @param cookie The cookie.
   * @returns Returns the date and time, or that it lasts the session.
   */
  protected expiry(cookie: ApiCookie): string {
    return cookie.expires === undefined
      ? this.text['session']
      : new Date(cookie.expires).toLocaleString();
  }

  /**
   * Reads the cookies the collection keeps.
   * @returns Returns a promise resolving once read.
   */
  private async loadJar(): Promise<void> {
    const jar: string | null = this.jar();
    this.jarCookies.set(jar === null ? [] : await this.http.cookies(jar));
  }
}
