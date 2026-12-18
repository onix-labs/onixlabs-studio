/**
 * Holds hand-written markdown that leans on the corners of the format the editor has to carry through
 * an open and save: each entry is named for what it exercises, and the name keys its golden diff.
 * Kept as strings rather than files so the repository's formatter never "tidies" what is deliberately
 * untidy (and so CRLF survives a checkout).
 */
export const markdownTortureSet: ReadonlyMap<string, string> = new Map<string, string>([
  ['front-matter', '---\ntitle: Release notes\ntags: [a, b]\n---\n\n# Heading\n\nBody text.\n'],
  ['crlf-line-endings', '# Title\r\n\r\nFirst paragraph\r\nstill first.\r\n\r\n- one\r\n- two\r\n'],
  [
    'latex-fences',
    '$$\nE = mc^2\n$$\n\n```latex\n\\frac{a}{b}\n```\n\n```LaTeX\n\\sum_{i=0}^n i\n```\n\nInline $x^2$ maths.\n',
  ],
  [
    'reference-links',
    'See [the docs][docs] and [Example] and ![logo][img].\n\n[docs]: https://example.com/docs "Docs"\n[example]: https://example.com\n[img]: ./logo.png\n',
  ],
  ['setext-headings', 'Title\n=====\n\nSubtitle\n--------\n\nBody.\n'],
  [
    'nested-quote-list-fence',
    '> Quote\n>\n> - item one\n>   - nested item\n>\n>     ```ts\n>     const x = 1;\n>     ```\n>\n> > deeper quote\n',
  ],
  [
    'list-markers-and-spacing',
    '- dash\n- list\n\n+ plus\n+ list\n\n1) paren\n2) list\n\n3. starts\n4. at three\n\n- loose\n\n- list\n',
  ],
  [
    'html-blocks',
    '<div align="center">\n  <img src="logo.png" width="120" alt="Logo">\n</div>\n\n<!-- a comment -->\n\n<details>\n<summary>More</summary>\n\nHidden **markdown**.\n\n</details>\n\nInline <kbd>Ctrl</kbd> and <br> break.\n',
  ],
  [
    'entities',
    'Copyright &copy; 2026 &amp; &lt;tags&gt; &nbsp;spaced &#x1F600; &#169; &quot;quoted&quot;.\n',
  ],
  [
    'tables-with-pipes-and-escapes',
    '| Left | Centre | Right |\n| :--- | :----: | ----: |\n| a \\| b | `c \\| d` | **e** |\n| [link](x) | *f* | g\\\\h |\n',
  ],
  [
    'escapes-and-specials',
    '\\# not a heading\n\n1\\. not a list\n\n\\*not emphasis\\* and \\_nor this\\_ and \\`no code\\`\n\nA backslash at the end\\\nmakes a break.\n\nTrailing two spaces  \nalso break.\n',
  ],
  [
    'emphasis-variants',
    '*star* _underscore_ **strong** __strong__ ***both*** ~~gone~~ ~single~ snake_case_word 2*3*4\n',
  ],
  [
    'code-variants',
    '    indented code\n    second line\n\n~~~python\ntilde fence\n~~~\n\n````md\n```\nnested fence\n```\n````\n\n`` a ` b ``\n',
  ],
  ['task-lists', '- [ ] open\n- [x] done\n  - [ ] nested open\n- plain\n\n1. [ ] ordered task\n'],
  [
    'alerts-and-footnotes',
    '> [!NOTE]\n> Useful.\n\n> [!WARNING]\n> Careful.\n\nText with a footnote.[^1]\n\n[^1]: The footnote.\n',
  ],
  [
    'autolinks-and-images',
    'Visit <https://example.com> or https://bare.example.com or <me@example.com>.\n\n![alt *text*](a%20b.png "Title")\n',
  ],
  ['empty-document', ''],
  ['whitespace-only', '\n\n   \n'],
  ['unicode', '# Ünïcödé — “quotes” ‘single’\n\nEmoji 👩‍👩‍👧 :smile: and RTL עברית and combining é.\n'],
  ['thematic-break-variants', 'a\n\n***\n\nb\n\n___\n\nc\n\n- - -\n\nd\n'],
  ['hard-wrapped-paragraph', 'This paragraph is\nwrapped by hand\nacross three lines.\n'],
  ['no-trailing-newline', '# Heading\n\nLast line without newline'],
  [
    'subscript-and-superscript',
    'H<sub>2</sub>O and x<sup>2</sup>.\n\n# E = mc<sup>2</sup> and a<sub>i</sub>\n\nx<sup>a<sub>b</sub></sup>, a<sub>b *c*</sub>, *<sub>d</sub>*, <sub>*e*</sub> and a<sub> f </sub>g\n\n| a<sub>b</sub> | <sup>c</sup>d |\n| - | - |\n| 1 | 2 |\n\n- [ ] al<sub>café </sub>\n',
  ],
]);
