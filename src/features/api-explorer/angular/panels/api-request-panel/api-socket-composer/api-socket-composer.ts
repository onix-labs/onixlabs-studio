import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  InputSignal,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { CodeField } from '@shared/angular/components/forms/code-field/code-field';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Icon } from '@shared/angular/icons/icon';
import { ApiMessageFormat, ApiRequest, ApiSavedMessage } from '@shared/api/api-client-types';
import { ApiSockets, SocketDraft } from '../../../api-connections/api-sockets';
import { ApiWorkspace } from '../../../api-workspace/api-workspace';

/**
 * Makes a saved message's id.
 * @returns Returns the id.
 */
function messageId(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * A WebSocket request's Messages section: a message being written — as text, JSON, or binary written as
 * base64 — sent on the open socket, and the messages saved on the request, each of which can be sent
 * again or loaded back to change. Saved messages are part of the request, so they are written to the
 * collection's file with it.
 */
@Component({
  selector: 'app-api-socket-composer',
  imports: [Button, CodeField, Dropdown, TextField],
  templateUrl: './api-socket-composer.html',
  styleUrl: './api-socket-composer.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiSocketComposer {
  /**
   * Gets the request whose messages these are.
   */
  public readonly request: InputSignal<ApiRequest> = input.required<ApiRequest>();

  /**
   * Holds the tab's WebSockets.
   */
  private readonly sockets: ApiSockets = inject(ApiSockets);

  /**
   * Holds the API workspace the saved messages are written to.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds why the last send didn't go, or null when it did.
   */
  protected readonly problem: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets the texts of the section, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      | 'format'
      | 'message'
      | 'send'
      | 'save'
      | 'saved'
      | 'noSaved'
      | 'load'
      | 'remove'
      | 'name'
      | 'binaryHint'
      | 'notOpen',
      string
    >
  > = {
    format: $localize`:Accessible name of the picker of how a WebSocket message is written:Message format`,
    message: $localize`:Accessible name of the editor of a WebSocket message:Message`,
    send: $localize`:Button that sends a WebSocket message:Send`,
    save: $localize`:Button that saves a WebSocket message on its request:Save Message`,
    saved: $localize`:Heading of a WebSocket request's saved messages:Saved Messages`,
    noSaved: $localize`:Shown when a WebSocket request has no saved messages:No saved messages. Save one to send it again later.`,
    load: $localize`:Button that loads a saved WebSocket message into the editor:Load`,
    remove: $localize`:Button that deletes a saved WebSocket message:Delete`,
    name: $localize`:Accessible name of a saved WebSocket message's name:Message name`,
    binaryHint: $localize`:Explains how a binary WebSocket message is written:Write a binary message as base64; it is sent as the bytes it decodes to.`,
    notOpen: $localize`:Tooltip of the Send button of a WebSocket message while the socket is not connected:Connect first`,
  };

  /**
   * Gets the ways a message can be written.
   */
  protected readonly formatOptions: readonly DropdownOption[] = [
    { value: 'text', label: $localize`:A WebSocket message written as plain text:Text` },
    { value: 'json', label: $localize`:A WebSocket message written as JSON:JSON` },
    {
      value: 'binary',
      label: $localize`:A binary WebSocket message, written as base64:Binary (Base64)`,
    },
  ];

  /**
   * Gets the message being written.
   */
  protected readonly draft: Signal<SocketDraft> = computed((): SocketDraft =>
    this.sockets.draftOf(this.request().id),
  );

  /**
   * Gets whether the socket is open, so a message can be sent.
   */
  protected readonly open: Signal<boolean> = computed(
    (): boolean => this.sockets.stateOf(this.request().id)?.status === 'open',
  );

  /**
   * Gets the request's saved messages.
   */
  protected readonly saved: Signal<readonly ApiSavedMessage[]> = computed(
    (): readonly ApiSavedMessage[] => this.request().messages ?? [],
  );

  /**
   * Changes the message being written.
   * @param changes What to change.
   */
  protected write(changes: Partial<SocketDraft>): void {
    this.sockets.setDraft(this.request().id, { ...this.draft(), ...changes });
    this.problem.set(null);
  }

  /**
   * Sends the message being written.
   */
  protected async send(): Promise<void> {
    const draft: SocketDraft = this.draft();
    this.problem.set(await this.sockets.send(this.request().id, draft.format, draft.text));
  }

  /**
   * Sends a saved message.
   * @param message The message.
   */
  protected async sendSaved(message: ApiSavedMessage): Promise<void> {
    this.problem.set(await this.sockets.send(this.request().id, message.format, message.text));
  }

  /**
   * Saves the message being written on the request.
   */
  protected save(): void {
    const draft: SocketDraft = this.draft();
    const count: number = this.saved().length + 1;
    this.writeSaved([
      ...this.saved(),
      {
        id: messageId(),
        name: $localize`:Name a saved WebSocket message starts with; the placeholder is its number:Message ${count}:count:`,
        format: draft.format,
        text: draft.text,
      },
    ]);
  }

  /**
   * Loads a saved message into the editor.
   * @param message The message.
   */
  protected load(message: ApiSavedMessage): void {
    this.write({ format: message.format, text: message.text });
  }

  /**
   * Renames a saved message.
   * @param id The message's id.
   * @param name The new name.
   */
  protected rename(id: string, name: string): void {
    this.writeSaved(
      this.saved().map((message: ApiSavedMessage): ApiSavedMessage =>
        message.id === id ? { ...message, name } : message,
      ),
    );
  }

  /**
   * Deletes a saved message.
   * @param id The message's id.
   */
  protected remove(id: string): void {
    this.writeSaved(this.saved().filter((message: ApiSavedMessage): boolean => message.id !== id));
  }

  /**
   * Names how a saved message is written, for its row.
   * @param format How it is written.
   * @returns Returns the label.
   */
  protected formatLabel(format: ApiMessageFormat): string {
    return (
      this.formatOptions.find((option: DropdownOption): boolean => option.value === format)
        ?.label ?? format
    );
  }

  /**
   * Picks the language a message is edited as.
   * @param format How it is written.
   * @returns Returns the Monaco language.
   */
  protected language(format: ApiMessageFormat): string {
    return format === 'json' ? 'json' : 'plaintext';
  }

  /**
   * Writes the saved messages to the request.
   * @param messages The messages.
   */
  private writeSaved(messages: readonly ApiSavedMessage[]): void {
    this.workspace.updateRequest(this.request().id, { messages });
  }
}
