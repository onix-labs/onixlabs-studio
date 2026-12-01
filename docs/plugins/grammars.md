# Contributing a grammar

A plugin can colour a language by contributing a **grammar** (plugin API 1.34.0, #765), beside the
language servers, debug adapters and decoders it can already contribute. A grammar fixes or improves
highlighting through the curated index, with no Studio release, and can bring a language Studio
doesn't know yet.

A grammar is **data, never code**. It's a [Monarch](https://microsoft.github.io/monaco-editor/monarch.html)
grammar written as JSON, with every regular expression written as a string. Studio validates it as it
reads it and refuses one that isn't sound, so nothing in it ever runs.

## The manifest

```jsonc
"apiVersion": "1.34.0",
"contributes": {
  "grammars": [
    { "language": "less", "extensions": [".less"], "grammar": "grammars/less.monarch.json" },
    { "language": "sass", "extensions": [".sass"], "grammar": "grammars/sass.monarch.json", "displayName": "Sass" }
  ]
}
```

| Field         | Required | Meaning                                                                                                                                                                                                            |
| ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `language`    | yes      | The Monaco language id it colours: lower-case, such as `less`, `go.mod` or `objective-c`.                                                                                                                          |
| `grammar`     | yes      | The grammar file's path inside the installed payload. Relative, with no `..`.                                                                                                                                      |
| `extensions`  | no       | File endings, lower-case with their dot, that open as this language. They win over Studio's own table; the user's file associations still win over both. Leave it out to recolour a language Studio already opens. |
| `displayName` | no       | The language's name, for a language Studio doesn't already name.                                                                                                                                                   |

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
  "tokenPostfix": ".ini",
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
  `token` and any of `next`, `switchTo`, `goBack`, `bracket`, `nextEmbedded` and `log`. Nothing else.
- **Every pattern compiles**, after its `@attribute` references are filled in, with the grammar's
  `ignoreCase` and `unicode` flags.
- **Every reference resolves.** Each `@attribute` exists and is the right kind, and each state an
  `include`, `next`, `switchTo` or `start` names exists.
- **Nothing that can freeze the editor.** Monarch tokenizes on the interface's thread, so a pattern
  that repeats a group which itself repeats without bound, with nothing fixed to separate the
  repetitions, and then asks for more (`(a+)+$`, `(\w+\s*)*;`) is refused. Put a fixed character in
  the group (`(\w+\.)*`) or let the nesting end the pattern.
- **Bounded sizes**: at most 256 states, 8,192 rules, 16,384 characters in a pattern and 10,000 entries
  in an attribute list.

A refused grammar costs its language and nothing else: the plugin's other grammars still load, and the
language keeps the grammar it had.

### Token names

Emit Monaco's standard token names — `keyword`, `comment`, `string`, `number`, `tag`,
`attribute.name`, `attribute.value`, `variable`, `type`, `delimiter` and so on — so Studio's themes
colour your grammar as they colour the built-in ones. A name the themes don't know is drawn in the
default text colour.

## How Studio uses it

- An installed grammar **replaces** Monaco's built-in grammar, and Studio's own, for its language.
  Uninstalling the plugin hands the language back: Studio's own grammar at once; Monaco's built-in one
  at once if that window hadn't used it yet, and otherwise in windows opened afterwards (or after a
  restart), since Monaco can't load a built-in grammar twice.
- **Every editor follows it**: code tabs, diffs, markdown code fences and their previews, in the main
  window and in modal and popped-out windows.
- **Two plugins for one language**: a sideloaded plugin wins over one from the curated index, and
  between two from the same place the plugin whose id sorts first wins. The other is logged and ignored.
- Grammars are read when Studio starts and again whenever a plugin is installed or removed, so no
  restart is needed. A file that was already open keeps the language it opened as; reopen it to pick up
  a language a new grammar's `extensions` brought.

A grammar brings no language configuration — comment toggling, bracket pairs, auto-closing — for a new
language yet. That's later work.
