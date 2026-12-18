# The `.studio` folder

Studio keeps a workspace's settings in a `.studio` folder at the workspace's root. Some files are the
team's and are committed with the repository; others are one person's and stay out of it. Don't ignore
the whole folder in `.gitignore`: ignore only the per-person files.

| File                          | Whose        | Committed | What it holds                                                        |
| ----------------------------- | ------------ | --------- | -------------------------------------------------------------------- |
| `.studio/workspace.json`      | The team's   | Yes       | Run configurations, what agents may do, and what they skip           |
| `.studio/workspace.user.json` | One person's | No        | Which run configuration, target and build were last chosen           |
| `.studio/board.json`          | The team's   | Yes       | The agent work board's columns, and how many agents may work at once |
| `.studio/worktrees/`          | One person's | No        | The worktrees Studio makes, each excluded in its own clone           |

Studio adds `.studio/*.user.json` to the root `.gitignore` the first time it saves the per-person file
(Settings can turn that off). What the agents' board tools record about the work (who claimed which
issue, notes, needs you) is kept in Studio's own data folder, not in the repository. Once the
repository's host says a claimed issue is closed or its work merged, its card moves to Merged or Closed
by itself, and Studio forgets it a week later.

## `workspace.json`

Written by Studio as you add and change run configurations, and the commands and files agents are told
to leave alone. It can be edited by hand, and Studio reads it again when it changes on disk. A field
Studio can't read is dropped rather than failing the whole file.

### Agent permissions

The workspace's Security & Permissions panel (View › Panels) writes what agents may do in this
workspace under `permissions`:

```json
{
  "permissions": {
    "levels": { "shell": "allow", "fileEdits": "ask" },
    "allowedHosts": ["api.example.com"],
    "deniedHosts": ["uploads.example.com"],
    "allowedWritePaths": ["/opt/shared-cache"],
    "deniedWritePaths": [".env", "src/generated"]
  }
}
```

- **`levels`**: a level (`allow`, `ask` or `deny`) for any of `fileEdits`, `deleteFiles`, `shell`,
  `unsandboxed`, `webFetch`, `localNetwork`, `dockerSocket`, `certificateChecks`, `webSearch` and
  `codeHostWrites`. A permission left out uses the level in Settings.
- **`allowedHosts`** / **`deniedHosts`**: hosts sandboxed commands reach without asking, or never.
- **`allowedWritePaths`**: folders outside the workspace agents may also write to, as full paths.
- **`deniedWritePaths`**: paths agents may never write to: a full path, a path in the workspace, or a
  name matched anywhere (`.env`).

The file comes with the repository, so anyone who can commit to it can write it. Studio therefore never
lets it widen anything by itself:

- What makes agents **stricter** (a level stricter than the one in Settings, a denied host or path)
  applies at once.
- What lets agents **do more** (a level less strict than the one in Settings, an allowed host or path)
  is ignored until you set it in the panel or choose **Use Here** beside it. That choice is kept in
  Studio's own data folder for this folder on this computer, never in the repository, and only for the
  exact value: a different level, host or path asks again. Nothing widens in a folder you haven't
  trusted.

Commands excluded from the sandbox stay in `excludedCommands`, as before.

## `board.json`

The agent work board (View › Panels › Board) sorts every issue into one of Studio's stages, which are
fixed:

| Stage          | Means                                                                      |
| -------------- | -------------------------------------------------------------------------- |
| `open`         | Nobody has started it                                                      |
| `in-progress`  | An agent is working on it                                                  |
| `testing`      | Its agent is testing the work                                              |
| `done`         | A part of an issue its agent finished, waiting on the issue's pull request |
| `pull-request` | A pull request is open for it                                              |
| `review`       | The pull request is being reviewed                                         |
| `merged`       | Its pull request merged                                                    |
| `closed`       | The issue closed                                                           |

Without a `board.json`, the board has one column per stage. A team that wants fewer, or wants its own
names, lists its columns and the stages each holds:

```json
{
  "version": 1,
  "columns": [
    { "name": "To do", "stages": ["open"] },
    { "name": "Doing", "stages": ["in-progress", "testing"] },
    { "name": "In review", "stages": ["pull-request", "review"] },
    { "name": "Done", "stages": ["merged", "closed"] }
  ],
  "maxAgents": 4
}
```

Every setting is optional.

- **`version`**: `1`, the only version so far.
- **`columns`**: the board's columns, left to right. Each has a `name` (one line, up to 40
  characters, different from every other column's) and its `stages` (at least one). Every stage must be
  in exactly one column, so no card has nowhere to go and none shows twice. The one exception is
  `done`, which is newer than most files: left out, it joins the column holding `pull-request`, just
  before it, since a finished part waits on its issue's pull request. Leave `columns` out to keep a
  column per stage.
- **`maxAgents`**: how many agents may work this repository's issues at once, from 1 to 50. The board's
  toolbar shows it ("3 of 4 agents working"), and agents are told it when they read the board, so the
  agent in charge keeps the agents it starts within it. Leave it out for no limit.

### When the file has a problem

The file comes with the repository, so Studio checks it before using any of it. If anything is wrong,
the board shows a warning naming the problem (for example `The stage "merged" is in no column.`) and
carries on with a column per stage and no limit until the file is fixed. Nothing else is held up.

Studio refuses a file that:

- isn't valid JSON, or doesn't hold an object;
- has a setting or column field it doesn't know (a misspelt `colums` is reported, not ignored);
- breaks any rule above;
- is larger than 64 KB;
- is a link or a folder rather than a plain file.

Studio reads the file again whenever it changes on disk, so an edit, a pull or a branch switch shows
on the board at once. A git worktree has its own copy, from its own branch.
