// What an ACP agent reports during a prompt turn, translated into Studio's transcript events.
//
// An agent streams a turn as `session/update` notifications: message and reasoning chunks, tool calls
// and their updates, its plan, and what it has used of its context. Studio's transcript already renders
// text, thinking and tool rows, so each update becomes one of those; nothing here invents an event
// kind of its own. A plan has no row of its own in Studio, so it is shown as the plan tool's row
// (`TodoWrite`, "Updating the plan") with its steps as the row's output.

/**
 * Reads a record out of an unknown value.
 * @param value The value.
 * @returns Returns the record, empty when the value is not one.
 */
export function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Reads a string field, or a fallback.
 * @param value The record.
 * @param key The field.
 * @param fallback What to return when the field is not a string.
 * @returns Returns the string.
 */
export function text(value: Record<string, unknown>, key: string, fallback: string = ''): string {
  const field: unknown = value[key];
  return typeof field === 'string' ? field : fallback;
}

/**
 * Reads an array field as records.
 * @param value The record.
 * @param key The field.
 * @returns Returns the records, empty when the field is not an array.
 */
export function records(value: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const field: unknown = value[key];
  return Array.isArray(field) ? field.map(record) : [];
}

/**
 * The longest raw input or output a tool row carries, so one enormous result cannot flood the
 * transcript; the cut is marked.
 */
const MAX_RAW_LENGTH: number = 20_000;

/**
 * Studio's tool name for each ACP tool kind, chosen so the transcript describes the call in its own
 * words ("Running a command", "Editing a file"). A kind with no counterpart keeps the agent's title.
 */
const TOOL_NAMES: Readonly<Record<string, string>> = {
  read: 'Read',
  edit: 'Edit',
  delete: 'Edit',
  move: 'Edit',
  search: 'Grep',
  execute: 'Bash',
  fetch: 'WebFetch',
};

/**
 * The name Studio's transcript describes a plan under.
 */
export const PLAN_TOOL: string = 'TodoWrite';

/**
 * Pretty-prints a raw value for a tool row's expandable detail, clamped.
 * @param value The value.
 * @returns Returns the text, or undefined when there is nothing to show.
 */
function raw(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const shown: string = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return shown.length > MAX_RAW_LENGTH
    ? `${shown.slice(0, MAX_RAW_LENGTH)}\n… (cut at ${MAX_RAW_LENGTH} characters)`
    : shown;
}

/**
 * Reads the text of a content block: a text block's text, a resource link's name, an embedded text
 * resource's text. Images and audio have no text, and are named instead.
 * @param block The content block.
 * @returns Returns the text.
 */
export function blockText(block: Record<string, unknown>): string {
  switch (block['type']) {
    case 'text':
      return text(block, 'text');
    case 'resource_link':
      return `[${text(block, 'name', text(block, 'uri'))}](${text(block, 'uri')})`;
    case 'resource':
      return text(record(block['resource']), 'text');
    case 'image':
      return '[image]';
    case 'audio':
      return '[audio]';
    default:
      return '';
  }
}

/**
 * Reads the text a tool call's content carries: its content blocks, and a line naming each diff.
 * @param content The tool call's content.
 * @returns Returns the text.
 */
function contentText(content: readonly Record<string, unknown>[]): string {
  return content
    .map((item: Record<string, unknown>): string => {
      switch (item['type']) {
        case 'content':
          return blockText(record(item['content']));
        case 'diff':
          return `Changed ${text(item, 'path')}`;
        default:
          return '';
      }
    })
    .filter((line: string): boolean => line.length > 0)
    .join('\n');
}

/**
 * Writes a plan's steps as a checklist.
 * @param entries The plan's entries.
 * @returns Returns the checklist.
 */
export function checklist(entries: readonly Record<string, unknown>[]): string {
  return entries
    .map((entry: Record<string, unknown>): string => {
      const status: string = text(entry, 'status');
      const mark: string = status === 'completed' ? 'x' : status === 'in_progress' ? '~' : ' ';
      return `[${mark}] ${text(entry, 'content')}`;
    })
    .join('\n');
}

/**
 * What a tool row needs remembered between the call and its updates.
 */
interface OpenCall {
  /**
   * Gets whether the row has been closed.
   */
  ended: boolean;
}

/**
 * The context an agent reported it had used, for the usage event at the end of the turn.
 */
export interface ContextUsage {
  /**
   * Gets the tokens in the context.
   */
  readonly used: number;

  /**
   * Gets the context window's size.
   */
  readonly size: number;

  /**
   * Gets the session's cost so far in US dollars, or null when not reported in dollars.
   */
  readonly costUsd: number | null;
}

/**
 * One of the slash commands an agent offers, as Studio's `commands` event carries it.
 */
export interface SlashCommand {
  /**
   * Gets the command's name, without its slash.
   */
  readonly name: string;

  /**
   * Gets what it does.
   */
  readonly description: string;

  /**
   * Gets a hint for its argument, empty when it takes none.
   */
  readonly argumentHint: string;
}

/**
 * Translates one session's updates into Studio's events, for the turn in flight.
 */
export class UpdateTranslator {
  /**
   * The tool rows started this turn, by tool call id.
   */
  private readonly calls: Map<string, OpenCall> = new Map<string, OpenCall>();

  /**
   * Sends one of Studio's events.
   */
  private readonly emit: (event: Record<string, unknown>) => void;

  /**
   * Counts plans shown, so each gets its own row.
   */
  private plans: number = 0;

  /**
   * Gets the context the agent last reported using, or null when it has reported none.
   */
  public usage: ContextUsage | null = null;

  /**
   * Gets the commands the agent last offered, or null when it has offered none.
   */
  public commands: readonly SlashCommand[] | null = null;

  /**
   * Initializes a new instance of the {@link UpdateTranslator} class.
   * @param emit Sends one of Studio's events.
   */
  public constructor(emit: (event: Record<string, unknown>) => void) {
    this.emit = emit;
  }

  /**
   * Translates one update.
   * @param requestId The turn the update belongs to.
   * @param update The update, as `session/update` carries it.
   */
  public translate(requestId: string, update: Record<string, unknown>): void {
    switch (update['sessionUpdate']) {
      case 'agent_message_chunk': {
        const delta: string = blockText(record(update['content']));
        if (delta.length > 0) {
          this.emit({ requestId, kind: 'text', delta });
        }
        break;
      }
      case 'agent_thought_chunk': {
        const delta: string = blockText(record(update['content']));
        if (delta.length > 0) {
          this.emit({ requestId, kind: 'thinking', delta });
        }
        break;
      }
      case 'tool_call':
      case 'tool_call_update':
        this.toolCall(requestId, update);
        break;
      case 'plan':
        this.plan(requestId, records(update, 'entries'));
        break;
      case 'plan_update': {
        const plan: Record<string, unknown> = record(update['plan']);
        this.plan(
          requestId,
          plan['type'] === 'markdown' ? text(plan, 'content') : records(plan, 'entries'),
        );
        break;
      }
      case 'usage_update': {
        const cost: Record<string, unknown> = record(update['cost']);
        this.usage = {
          used: typeof update['used'] === 'number' ? update['used'] : 0,
          size: typeof update['size'] === 'number' ? update['size'] : 0,
          costUsd:
            text(cost, 'currency').toUpperCase() === 'USD' && typeof cost['amount'] === 'number'
              ? cost['amount']
              : null,
        };
        break;
      }
      case 'available_commands_update':
        this.commands = records(update, 'availableCommands').map(
          (command: Record<string, unknown>): SlashCommand => ({
            name: text(command, 'name'),
            description: text(command, 'description'),
            argumentHint: text(record(command['input']), 'hint'),
          }),
        );
        break;
      default:
        // The user's own message replayed, a mode change, session information: nothing the
        // transcript shows.
        break;
    }
  }

  /**
   * Closes every tool row still open, as not finished: the turn ended without the agent saying how
   * they ended, which happens when a turn is cancelled.
   * @param requestId The turn.
   */
  public closeOpenCalls(requestId: string): void {
    for (const [toolId, call] of this.calls) {
      if (!call.ended) {
        call.ended = true;
        this.emit({ requestId, kind: 'tool-end', toolId, ok: false, detail: 'Stopped' });
      }
    }
    this.calls.clear();
  }

  /**
   * Starts or updates a tool row.
   * @param requestId The turn.
   * @param update A `tool_call` or `tool_call_update`.
   */
  private toolCall(requestId: string, update: Record<string, unknown>): void {
    const toolId: string = text(update, 'toolCallId');
    if (toolId.length === 0) {
      return;
    }
    let call: OpenCall | undefined = this.calls.get(toolId);
    if (call === undefined) {
      const title: string = text(update, 'title');
      const kind: string = text(update, 'kind', 'other');
      call = { ended: false };
      this.calls.set(toolId, call);
      this.emit({
        requestId,
        kind: 'tool-start',
        toolId,
        name: TOOL_NAMES[kind] ?? (title.length > 0 ? title : 'Tool'),
        detail: title,
        ...(raw(update['rawInput']) === undefined ? {} : { input: raw(update['rawInput']) }),
      });
    }
    const status: string = text(update, 'status');
    if (call.ended || (status !== 'completed' && status !== 'failed')) {
      return;
    }
    call.ended = true;
    const shown: string = contentText(records(update, 'content'));
    const output: string | undefined =
      raw(update['rawOutput']) ?? (shown.length > 0 ? shown : undefined);
    this.emit({
      requestId,
      kind: 'tool-end',
      toolId,
      ok: status === 'completed',
      detail: shown.split('\n')[0] ?? '',
      ...(output === undefined ? {} : { output }),
    });
  }

  /**
   * Shows a plan as a completed plan row.
   * @param requestId The turn.
   * @param plan The plan's entries, or its Markdown.
   */
  private plan(requestId: string, plan: readonly Record<string, unknown>[] | string): void {
    this.plans += 1;
    const toolId: string = `plan-${this.plans}`;
    const steps: string = typeof plan === 'string' ? plan : checklist(plan);
    const detail: string =
      typeof plan === 'string'
        ? 'Plan'
        : `${plan.filter((entry: Record<string, unknown>): boolean => entry['status'] === 'completed').length} of ${plan.length} steps done`;
    this.emit({ requestId, kind: 'tool-start', toolId, name: PLAN_TOOL, detail, input: steps });
    this.emit({ requestId, kind: 'tool-end', toolId, ok: true, detail, output: steps });
  }
}
