import type { BootedCrepe } from './booted-crepe';
import { bootStudioCrepe } from './boot-studio-crepe';

/**
 * Opens the markdown in a freshly booted editor and returns what the editor saves it as — the round
 * trip a file takes when it is opened and saved unedited.
 * @param markdown The markdown source.
 * @returns Returns the editor's serialisation of it.
 */
export async function serializeThroughEditor(markdown: string): Promise<string> {
  const editor: BootedCrepe = await bootStudioCrepe(markdown);
  try {
    return editor.crepe.getMarkdown();
  } finally {
    await editor.dispose();
  }
}
