# Localisation

Studio's interface can be shown in English, French, Spanish, German, Simplified Chinese, Arabic,
Traditional Chinese, Japanese, Hebrew, Brazilian Portuguese and Korean.
This page says how the translation machinery works, how to mark text for translation, and what is
still to do. It started as a spike, so most of the interface is not marked yet and reads in English in
every language.

## English until the whole interface is translated

A released (packaged) build shows the interface in English, whatever the Language setting was saved as
and whatever the system prefers, and Settings doesn't show the Language setting. A half-translated
interface, part French and part English, reads worse than one in English throughout.

A development build is unaffected: the setting is there, and every language, including the pseudo
language, can be chosen. That's how the translations are seen while the interface is being marked.

`INTERFACE_TRANSLATED` in `src/shared/angular/services/locale/language-choice.ts` is the switch. Set it
to `true` once every language Studio offers covers the whole interface, and the setting comes back for
everyone, with whatever they had chosen before.

## How it works

Studio uses Angular's own translation support (`@angular/localize`), with the translations loaded
when Studio starts rather than baked into a separate build per language.

- **The language setting.** Settings › Application › Language. Match the System (the default) takes
  the first of the system's preferred languages that Studio speaks, and English when it speaks none.
  The setting is mirrored to the main process with the other startup settings, so the next window
  knows it before any of Studio's code has loaded. Chinese is matched by script, not region
  (`spokenLanguageOf`): `zh-CN`, `zh-SG` and a bare `zh` are Simplified Chinese, while `zh-TW`,
  `zh-HK`, `zh-MO` and any `zh-Hant-*` are Traditional Chinese (`zh-Hant`), with Taiwan's terms
  for all three regions. Hebrew is matched by its legacy code `iw` too, which some systems still
  report. Portuguese from any region (`pt`, `pt-PT`, `pt-AO`) is Brazilian Portuguese, the only
  Portuguese Studio has: European and African Portuguese differ from it in words and spelling, not
  script, so it reads more easily than the next preference would.
- **Loading.** `src/shared/app/main.ts` loads the language (`locale/load-language.ts`) and only then
  imports the rest of Studio (`start-studio.ts`). The order matters: text in plain TypeScript, such as
  the settings registry and the menus, is translated as its module is first read.
- **Changing language restarts Studio.** For the same reason, a new language can't be swapped in
  while Studio runs. The setting raises the usual "restart required" banner.
- **Missing translations read in English.** A language file only holds what has been translated, and
  the loader fills the gaps from the English source. So marking text is safe before anyone has
  translated it.
- **Dates and numbers** follow the language, in the system's region where it prefers a variant of
  that language (French in Canada formats as Canadians do). `interfaceLocale()` gives the locale
  to pass to `Intl`. `formatTimeAgo()` phrases "5 min ago" in any language. Arabic is written with
  Western digits (`ar-u-nu-latn`) unless the system's preference names a numbering system, because
  most of Studio's numbers sit beside code: line numbers, versions, ports.

## Marking text

In templates, add `i18n` to an element and `i18n-<attribute>` to an attribute, with a note for the
translator saying what the text is:

```html
<p class="hint" i18n="Shown when the recent items list is empty">No recent items</p>
<app-button label="Clear" i18n-label="Clears the recent items list" />
```

In TypeScript, use `$localize` with the note between colons:

```ts
label: $localize`:Welcome screen tab:Get Started`,
```

Rules that keep translations possible:

- **Never build a sentence out of pieces.** `'Started ' + time` or `count === 1 ? '' : 's'` can't be
  translated: other languages reorder words and have different plural rules. Mark the whole
  sentence, with the changing parts as placeholders: `` $localize`Started ${time}:time:` ``.
- **Plurals** use Angular's plural syntax in templates:
  `{count(), plural, =1 {1 update} other {{{ count() }} updates}}`.
- **No colons in a translator's note.** The note ends at the first colon, and the rest becomes part of
  the message. Write `14.32`, not `14:32`, in an example.
- **A binding can't be marked.** For `[tooltip]="busy ? 'Working' : ''"`, move the text into the
  component as a `$localize` field and bind to that.
- **Short words need context.** "View" as a menu and "View" as a button may be different words in
  French. Give each its own note, or a meaning (`:app-menu|An entry in the application menu:View`),
  which makes it a separate message.
- Leave product names, file formats and code in English: ONIXLabs Studio, Markdown, Docker, Git.

## Updating the translation files

```bash
node scripts/i18n.mjs
```

The script reads every marked message out of the code into `src/shared/app/locale/messages.json`
(generated, never edited), drops translations of messages the code no longer has, regenerates the
test language, and reports how much of each language is translated. It runs a build, so on a Mac it
has to run outside the agent sandbox.

Translators edit `messages.<language>.json` (`fr`, `es`, `de`, `zh-Hans`, `ar`, `zh-Hant`, `ja`,
`he`, `pt-BR`, `ko`), adding an entry for each message id in `messages.json`.
`translations.spec.ts` fails if a translation loses a placeholder, misses or refers to a message that
no longer exists, leaves a brace open, or uses a plural category its language doesn't have. Plurals
follow each language's own categories: Chinese, Japanese and Korean need only `other`, Arabic has
`zero`, `one`, `two`, `few`, `many` and `other`, and Hebrew `one`, `two` and `other`.

## Adding a language

1. Add its code to `InterfaceLanguage` (`src/shared/api/startup-settings.ts`, and the list in
   `parseStartupSettings`), `SpokenLanguage`, and `TRANSLATED` in `spoken-language-of.ts`.
2. Add it to the Language setting's choices in `settings-registry.ts`, named in itself.
3. Add `messages.<code>.json`, and a case for it in both switches in `load-language.ts` (its
   translations, and Angular's locale data from `@angular/common/locales`).
4. Add it to `LANGUAGES` in `scripts/i18n.mjs` and to `translations.spec.ts`.
5. If its script needs fonts of its own, add a `:root:lang(…)` font stack in
   `styles/_direction.scss`. A right-to-left language needs nothing more (see below).

## The test language

Development builds offer **Pseudo (testing)** in the Language setting. Every marked message shows
accented, bracketed and a third longer, as German often is: `⟦Ñéŵ Ţéŕɱîñáļ····⟧`. Anything that
still reads as plain English hasn't been marked, and a bracket cut off by an ellipsis shows a place
where a translation won't fit.

## Right-to-left languages

**Studio's interface is not mirrored.** The layout stays left to right in Arabic and Hebrew, as it does in VS
Code and most IDEs: the document never takes `dir="rtl"`. Mirroring a whole interface that was built
left to right means flipping every panel, splitter, tab strip, icon and drag calculation, and each
one is a place a left-to-right language could break. Full mirroring could come later, as work of its
own.

Right-to-left text takes its own direction instead, paragraph by paragraph (`unicode-bidi:
plaintext`, CSS's `dir="auto"`), so an Arabic sentence reads, punctuates and aligns right to left:

- **The interface's prose** (`styles/_direction.scss`): `p` elements and the BEM elements Studio
  names `__description`, `__message`, `__hint`, `__note`, `__caption` and `__subtitle`, but not
  titles. Short labels (buttons, menu items, tabs, setting names) are left as they are. The rule only
  applies outside English, so English renders exactly as before. New prose needs no markup of its
  own: name it as above.
- **The user's text:** each paragraph of a Markdown document or an agent's reply follows its first
  letter, in any interface language, so an Arabic note reads right to left in English too.
- **Labels keep their words in order.** In a left-to-right line, an Arabic label with a Latin word in
  it (`ملف Markdown جديد`) would be laid out from the left and read backwards. The loader embeds each
  Arabic and Hebrew message right to left (`embedRightToLeft`, for the languages `isRightToLeft`
  names), which fixes the order without moving the label.

Text typed with an input method (Chinese, Japanese, Korean) uses Enter to pick a candidate: check
`isComposing(event)` before treating Enter, Escape or a shortcut as the user's. Korean has no
candidate to pick: the Enter that commits a Hangul syllable arrives during the composition and is
ignored, and Chromium follows it with a plain Enter, which still sends or submits.

## What the spike covers

Marked and translated: the application menu (and so the macOS menu bar), the Welcome screen's frame
and its Get Started and Tools tabs, the first five settings in Settings › Application, Interface Zoom
and Focus Ring in Settings › Application › Accessibility, and the time helpers (commit ages,
durations, task timings). The French, Spanish, German,
Simplified and Traditional Chinese, Arabic, Japanese, Hebrew, Brazilian Portuguese and Korean were
drafted by an AI and need review by native speakers.

## What is still to do

- **Mark the rest of the interface.** About 300 templates and a few thousand messages in TypeScript,
  feature by feature. `@angular-eslint/template/i18n` can then be turned on for each finished
  feature, so new text can't arrive unmarked.
- **Rewrite the sentences built from pieces.** About 73 hand-made plurals, plus text assembled in
  code. One example the spike shows: Settings adds "Automatic resolves to Full on this system." to a
  translated description, in English.
- **Fit longer text.** French and German labels are clipped on the Welcome screen's tabs and action
  buttons. The test language shows the same clipping everywhere else.
- **The main process.** Native dialogs, notifications and error messages written in the main process
  aren't covered. It needs the same loader, fed the language from the startup settings. The macOS
  application menu's built-in entries (Hide, Services, Quit) follow the system's language, not
  Studio's.
- **The code editor.** Monaco has its own text (the find box, its context menu), with its own way of
  loading translations before it starts.
- **Plugins.** Plugins run separately and are released separately. They need to be told the language,
  and to ship their own translations, with text from third-party plugins left in English.
- **Agents.** The instructions and tool descriptions Studio gives agents should stay in English, with
  the user's language passed along so agents reply in it.
- **Right-to-left text.** Prose that doesn't follow the naming above reads left to right even when
  it's Arabic or Hebrew, and lists in an Arabic or Hebrew Markdown document still indent from the
  left. Mirroring the layout is a separate decision (see above).
- **Search and sorting.** Lists should sort with `Intl.Collator` in the interface's locale, and
  filtering must match without word boundaries for Chinese.
