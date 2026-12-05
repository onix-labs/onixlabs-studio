# Contributing a grammar

A plugin can colour a language by contributing a **grammar** (plugin API 1.35.0, #765), beside the
language servers, debug adapters and decoders it can already contribute. A grammar fixes or improves
highlighting through the curated index, with no Studio release, and can bring a language Studio
doesn't know yet.

A grammar is **data, never code**. It's a [Monarch](https://microsoft.github.io/monaco-editor/monarch.html)
grammar written as JSON, with every regular expression written as a string. Studio validates it as it
reads it and refuses one that isn't sound, so nothing in it ever runs.

## The manifest

```jsonc
"apiVersion": "1.35.0",
"contributes": {
  "grammars": [
    { "language": "less", "extensions": [".less"], "grammar": "grammars/less.monarch.json" },
    { "language": "sass", "extensions": [".sass"], "grammar": "grammars/sass.monarch.json", "displayName": "Sass" }
  ]
}
```

| Field         | Required | Meaning                                                                                                                                                                                        |
| ------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `language`    | yes      | The Monaco language id it colours: lower-case, such as `less`, `go.mod` or `objective-c`. Not `plaintext`, which Studio reserves.                                                              |
| `grammar`     | yes      | The grammar file's path inside the installed payload. Relative, with no `..`.                                                                                                                  |
| `extensions`  | no       | File endings, lower-case with their dot, that open as this language. Leave it out to recolour a language Studio already opens. See "File endings" below for which endings a grammar may claim. |
| `displayName` | no       | The language's name, for a language Studio doesn't already name.                                                                                                                               |

### File endings

A grammar may claim an ending Studio doesn't open as anything yet, or one Studio already opens as the
grammar's own language. It can't take an ending Studio or the editor opens as another language, nor
`.markdown`, `.mdx`, `.jsonc` or `.json5`: a grammar-only plugin claiming `.ts` would take TypeScript
files away from their language server. The one exception is
`.sass`, which Studio opens as SCSS only for want of an indented-Sass grammar. When two grammars claim
the same ending, the higher-ranked one keeps it (see "Two plugins for one language" below). A refused
claim is logged, and the grammar still loads without it. The user's file associations win over all of
this.

A plugin colours each language once: two entries for the same `language` are refused. A plugin may
contribute nothing but grammars.

The grammar files travel in the plugin's payload like anything else it ships, so the plugin still needs
a `provision`. For an archive, `executablePath` must name a file that's in it; a grammar file will do. A
sideloaded plugin can keep its grammar files beside its `plugin.json`.

## The grammar file

The JSON form of a Monarch language definition, at most 512 KiB:

```json
{
  "defaultToken": "",
  "keywords": ["true", "false"],
  "tokenizer": {
    "root": [
      { "include": "@whitespace" },
      ["^\\[[^\\]]*\\]", "tag"],
      ["[a-z]+", { "cases": { "@keywords": "keyword", "@default": "identifier" } }],
      ["\"", { "token": "string.quote", "next": "@string" }]
    ],
    "string": [
      ["[^\"\\\\]+", "string"],
      ["\"", { "token": "string.quote", "next": "@pop" }]
    ],
    "whitespace": [["[;#].*$", "comment"]]
  }
}
```

What Studio checks, refusing the grammar and logging every reason at once when any fails:

- **Known fields only.** The grammar's own fields are Monarch's: `tokenizer`, `ignoreCase`, `unicode`,
  `includeLF`, `defaultToken`, `tokenPostfix`, `start` and `brackets`. Any other top-level field is an
  attribute, and must be a string (used in a pattern as `@name`) or a list of strings (tested in a case
  as `@name`). A rule is `[pattern, action]`, `[pattern, action, next]`, `{ "regex", "action" }` or
  `{ "include" }`; an action is a token name, a list of actions, `{ "cases" }`, or an object with
  `token` and any of `next`, `switchTo`, `goBack`, `bracket` and `nextEmbedded`. Nothing else. A state
  name is letters, digits, `_`, `.` and `-`, and doesn't start with a digit.
- **Every pattern compiles**, after its `@attribute` references are filled in, with the grammar's
  `ignoreCase` and `unicode` flags.
- **Every reference resolves.** Each `@attribute` exists and is the right kind, and each state an
  `include`, `next`, `switchTo` or `start` names exists. No state includes itself, directly or through
  others.
- **No rule that can loop.** A rule whose pattern can match without consuming anything (an empty
  pattern, `a*`, a lookahead, `$`, a `$S2` that can be empty), or whose token is `@rematch`, may only
  stay where it is or `@pop`, `@popall` or `@push`. It may not `switchTo` or go `next` to a named state:
  two such rules can send each other back and forth for ever. A `goBack` must step back less than the
  rule's pattern always matches, since Monarch judges progress by the match, not by the position.
- **Case patterns don't read the document as a regular expression.** A `~` or `!~` guard may not use
  `$#`, `$1`, `$S2` or `$@name`: Monarch fills those in from the line, unescaped. `$$` (a literal `$`)
  and a plain `$` anchor are fine.
- **A lint for patterns that can freeze the editor.** Monarch tokenizes on the interface's thread, so
  Studio refuses the pattern shapes known to backtrack catastrophically on a long line:
  - repeating a group that itself repeats without bound, with nothing fixed between the repetitions,
    and then asking for more: `(a+)+$`, `(\w+\s*)*;`. A fixed part only counts when the repeated parts
    can't match it, as the `.` in `(\w+\.)*`;
  - repeating alternatives that can begin with the same character: `(a|aa)+$`, `(\w|\d)+;`;
  - back-references (`\1`, `\k<name>`);
  - repeating a part whose length can vary with nothing fixed between the repetitions:
    `(?:aa?)*$`, `(?:a{1,3})*$`;
  - a quantified group repeated by a count over 10 (`(a+){30}`), or counted repetitions nested so
    that their counts multiply past 100;
  - unbounded repetitions in a row where the second can begin with what the first takes: `\w*\w*!`,
    including through groups (`(?:\w*)(?:\w*)!`) and `@attribute` references;
  - a group syntax the lint can't read (anything after `(?` other than `:`, a lookaround, a name or a
    modifier group such as `(?i:…)`).

  Characters the lint can't place, such as letters outside Latin, are taken to overlap everything,
  which only ever refuses more.

  A repetition that ends the pattern and needs at most one round is allowed, because Monarch keeps the
  first match and nothing after it can fail. This is a lint that blocks known shapes, **not a
  guarantee**: a pattern it passes can still be slow on some line. Real isolation, tokenizing in a
  worker, is later work. The lint refuses the identifier pattern Monaco's CSS, SCSS and Less grammars
  share, which backtracks exponentially on a line of `\aaaaaa` escapes; Studio replaces those three
  grammars with copies whose identifier can't, and which pass the lint.

- **A line limit.** A plugin grammar's patterns run on lines of up to **5,000 characters**; a longer
  line is drawn as plain text, and the line after it carries on in the state the long line began in.
  A pattern the lint passes can still scan to the end of the line from every position, which grows
  with the square of the line's length: about 20 ms on a 5,000-character line, but about a third of a
  second on one of 20,000, the limit Monaco keeps for its own grammars. Studio does this by starting
  each of your states with one rule of its own, `["^.{5000}.*", ""]`, so you'll see it if you inspect
  the registered grammar. It doesn't count towards the rule limit below.

- **Bounded sizes**: at most 256 states, 8,192 rules counted with every `include` expanded (an include
  copies the included state's rules), 16,384 characters in a pattern once its references are filled in,
  and 10,000 entries in an attribute list. The file must be an ordinary file inside the payload: a link
  that leads out of it, a directory or a device is refused.

A refused grammar costs its language and nothing else: the plugin's other grammars still load, and the
language keeps the grammar it had.

### Token names

Emit Monaco's standard token names — `keyword`, `comment`, `string`, `number`, `tag`,
`attribute.name`, `attribute.value`, `variable`, `type`, `delimiter` and so on — so Studio's themes
colour your grammar as they colour the built-in ones. A name the themes don't know is drawn in the
default text colour.

Studio sets the grammar's `tokenPostfix` to `.` and its language (`.sass` for `sass`), whatever the
file says. The postfix is how a user's colours for one language (Settings › Code › Appearance) reach that language's tokens and no other's: a grammar copied from SCSS's, still saying
`.scss`, would otherwise share SCSS's colours, and one saying `""` could have none of its own. The
themes match token names by how they start, so this changes no theme colour. Leave `tokenPostfix` out.

## How Studio uses it

- An installed grammar from the **curated index** may replace Monaco's built-in grammar, and Studio's
  own, for its language. A **sideloaded** plugin's grammar, which nobody reviewed, may only bring a
  language Studio doesn't have; one for a language Studio has is refused and logged.
  Uninstalling the plugin hands the language back: Studio's own grammar at once; Monaco's built-in one
  in windows opened afterwards, or after a restart, since registering the plugin grammar replaces the
  built-in grammar's loader in that window.
- **Every editor follows it**: code tabs, diffs, markdown code fences and their previews, in the main
  window and in modal and popped-out windows.
- **Two plugins for one language**: a sideloaded plugin wins over one from the curated index, and
  between two from the same place the plugin whose id sorts first wins. The other is logged and ignored.
- Grammars are read when Studio starts and again whenever a plugin is installed or removed, so no
  restart is needed. A file that was already open keeps the language it opened as; reopen it to pick up
  a language a new grammar's `extensions` brought.

A grammar brings no language configuration — comment toggling, bracket pairs, auto-closing — for a new
language yet. That's later work.
