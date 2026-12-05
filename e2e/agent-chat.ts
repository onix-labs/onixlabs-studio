import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect } from './fixtures';
import { modalWindow } from './helpers';
import { adoptFakeHarnessConnection } from './seeded-installs';

/**
 * Shared helpers for the agent conversation's end-to-end tests: opening an agent on the fake live
 * harness, sending a prompt, finding the transcript and the agent's latest reply. The agent suite and
 * the bubble visuals suite (#1609) build on these.
 */

/**
 * Opens an agent tab on the fake harness's connection, past the welcome screen. The suite must seed the
 * harness with `seedFakeHarness`.
 * @param app The launched application.
 * @param page The main window.
 * @param welcome The welcome screen to open it from, when not the first one.
 * @returns Returns the agent's conversation surface.
 */
export async function openAgent(
  app: ElectronApplication,
  page: Page,
  welcome?: Page,
): Promise<Locator> {
  const screen: Page = welcome ?? (await modalWindow(app));
  if (welcome === undefined) {
    await adoptFakeHarnessConnection(screen);
  }
  await screen.getByText('New Agent').click();
  const chat: Locator = page.locator('app-agent-chat');
  await expect(chat).toBeVisible();
  await expect(chat.getByRole('textbox', { name: 'Message the agent' })).toBeVisible();
  return chat;
}

/**
 * Sends a prompt the way a user does.
 * @param chat The conversation surface.
 * @param prompt The prompt.
 */
export async function send(chat: Locator, prompt: string): Promise<void> {
  await chat.getByRole('textbox', { name: 'Message the agent' }).fill(prompt);
  await chat.getByRole('button', { name: 'Send', exact: true }).click();
}

/**
 * Finds the transcript.
 * @param chat The conversation surface.
 * @returns Returns the log of the conversation.
 */
export function transcript(chat: Locator): Locator {
  return chat.getByRole('log', { name: 'Conversation' });
}

/**
 * Finds what the agent last said, which the user's own message in the same log must not be mistaken for.
 * @param chat The conversation surface.
 * @returns Returns the agent's latest message.
 */
export function agentText(chat: Locator): Locator {
  return chat.locator('.agent__row app-markdown-renderer').last();
}

/**
 * Finds the bubble of the user's latest request.
 * @param chat The conversation surface.
 * @returns Returns the request's bubble.
 */
export function requestBubble(chat: Locator): Locator {
  return chat.locator('.agent__message--user .agent__bubble').last();
}

/**
 * Finds the bubble of the agent's latest reply.
 * @param chat The conversation surface.
 * @returns Returns the reply's bubble.
 */
export function replyBubble(chat: Locator): Locator {
  return chat.locator('.agent__row .agent__response .agent__bubble').last();
}
