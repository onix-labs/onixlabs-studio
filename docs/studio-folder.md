# The `.studio` folder

Studio keeps a workspace's settings in a `.studio` folder at the workspace's root. Some files are the
team's and are committed with the repository; others are one person's and stay out of it. Don't ignore
the whole folder in `.gitignore`: ignore only the per-person files.

| File                          | Whose        | Committed | What it holds                                                          |
| ----------------------------- | ------------ | --------- | ---------------------------------------------------------------------- |
| `.studio/workspace.json`      | The team's   | Yes       | Run configurations, what agents may do, and what they skip             |
| `.studio/workspace.user.json` | One person's | No        | Which run configuration, target and build were last chosen             |
| `.studio/board.json`          | The team's   | Yes       | The agent work board's columns, its agent limit and its GitHub project |
| `.studio/worktrees/`          | One person's | No        | The worktrees Studio makes, each excluded in its own clone             |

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
    "deniedWritePaths": [".env", "src/generated"]
  }
}
```

- **`levels`**: a level (`allow`, `ask` or `deny`) for any of `fileEdits`, `deleteFiles`, `shell`,
  `unsandboxed`, `webFetch`, `localNetwork`, `dockerSocket`, `certificateChecks`, `webSearch` and
  `codeHostWrites`. A permission left out uses the level in Settings. The four whose Allowed reaches
  outside the sandbox (`unsandboxed`, `localNetwork`, `dockerSocket` and `certificateChecks`) can only
  be made stricter here: what then runs is decided by files in the repository itself (its scripts,
  `node_modules/.bin`, a container mounting `/`), so only Settings can loosen them. A looser level in
  the file is shown as ignored, with Remove.
- **`allowedHosts`** / **`deniedHosts`**: hosts sandboxed commands reach without asking, or never.
- **`allowedWritePaths`**: no longer used. A workspace can't let agents write anywhere extra: only
  Settings can. The panel shows any such entry as ignored, with Remove.
- **`deniedWritePaths`**: paths agents may never write to: a full path, a path in the workspace, or a
  name matched anywhere (`.env`).

The file comes with the repository, so anyone who can commit to it can write it, and so can an agent
working in the folder. Studio therefore never lets it widen anything by itself:

- What makes agents **stricter** (a level stricter than the one in Settings, a denied host or path)
  applies at once. It also applies to agents working in a folder or worktree inside the workspace.
- What lets agents **do more** (a level less strict than the one in Settings, or an allowed host)
  is ignored until you set it in the panel or choose **Use Here** beside it. That choice is kept in
  Studio's own data folder, never in the repository. It holds only:
  - for the exact value: a different level or host asks again;
  - while the value stays in the file: once it leaves, whoever removed it (you, a pull, a branch
    switch or an agent), Studio forgets the choice, and writing the value back asks again;
  - in this folder: the same place on disk, the same folder there and, for a Git checkout, the same
    repository. A different checkout made at the same path inherits nothing;
  - while the folder is trusted.
- A host pattern covering hosts anyone can set up never applies from this file, even with Use Here.
  This means a public suffix such as `*.co.uk`, or a cloud, hosting, storage or tunnelling domain such
  as `*.amazonaws.com`, `s3.amazonaws.com`, `*.vercel.app`, `*.githubusercontent.com` or
  `*.ngrok-free.app`. The panel shows it as "Set it in Settings": if you mean it, set it there.
- What the file narrows can't hold against an agent already working in the folder: that agent can
  edit the file, and later runs are narrowed only by what the file then says. It holds against what
  the repository brings.
- Paths are read as they resolve (`..` taken out). A path or host holding an invisible or
  direction-changing character is dropped.
- Studio reads `.studio` files only if each is a plain file of at most 1 MB in a plain `.studio`
  folder, neither a link. It won't save through a `.studio` that is a link. If the file can't be read
  for a moment, for example while it is being written, the last good read stands in for up to a
  minute, and nothing you chose is forgotten because of it.

Commands excluded from the sandbox stay in `excludedCommands`, as before. The repository's list there
is allowed only from Settings (AI › Security & Permissions), never from the workspace's panel: an
excluded command runs the repository's own tool outside the sandbox. A review counts only in the
folder it was made in.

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
- **`project`**: the GitHub project the board is kept in step with, so it can be watched from anywhere
  (see below). Leave it out to keep the board in Studio alone.

### Keeping the board on a GitHub project

The board's toolbar button (**Studio board** until a project is linked) creates a GitHub project for
the repository, with the board's columns as its Status values, or links one of the repository owner's
existing projects. Either writes the link into `board.json`, to be committed like the rest of it:

```json
{
  "version": 1,
  "project": {
    "owner": "onix-labs",
    "number": 7,
    "statuses": { "open": "Todo", "merged": "Done", "closed": "Done" }
  }
}
```

- **`owner`** and **`number`**: the project's address, `github.com/orgs/<owner>/projects/<number>`.
  Only a project of the account that owns the repository is kept in step: the link is committed, so a
  link to anyone else's project is refused rather than sent the repository's work.
- **`statuses`** (optional): the project column (Status value) each stage goes to, for a project whose
  columns are named differently. A stage left out goes to the column named like the board's own column
  holding it. Several stages may share one column.

**A committed link does nothing on its own.** Anyone who can push can change `board.json`, so Studio
sends nothing to a project until you agree to it on your own computer: creating or linking the project
from the board does that, and a link that arrived with the repository shows as a warning, with **Use
this project here** in the board's GitHub button. That choice is kept in Studio's own data folder, for
that folder, repository and project; a different project asks again. Studio also sends nothing from a
folder you haven't trusted, and if the project is public while the repository is private it says so and
waits for **Use this public project anyway**.

Once agreed, while the workspace is open, Studio keeps the cards its own agents are working: it puts
each where the board has it, a moment after an agent moves it, and gives it the fields **Agent**,
**Branch**, **Pull request**, **Note** and **Needs you** (adding them to the project if it lacks them).
Each open issue gets a card, placed in its column if it has none; parts of an issue share their issue's
card. Several people's Studios can keep one project: each keeps only its own agents' cards, and clears
only what it wrote itself. Once a minute Studio reads the project for moves made on GitHub:

- a card no agent of yours is working is left where it was put;
- a card one of your agents is working is moved back, with a note saying why. An agent is stopped by
  telling it, not by moving its card.

A card an agent lets go of without finishing stays in its last column, losing only the fields Studio
wrote. If agents on two computers work the same issue, the second Studio finds the first one's words on
the card, leaves it alone and says so, rather than the two overwriting each other. Studio remembers
which cards it keeps (in its own data folder), so work that finished while it was closed still reaches
its last column.

Agents' notes and **Needs you** text reach the project through this sync, as the user's own writes, even
when an agent's run is not allowed to write to GitHub itself: link a project only where that is wanted.

A big project is read less often: each read waits ten seconds per hundred cards after the one before,
so no project costs more than 360 pages an hour of GitHub's shared GraphQL allowance, and a small one is
read once a minute. If GitHub asks Studio to slow down, it waits as long as GitHub says (five minutes
when it doesn't say).

GitHub Projects needs the `project` permission on your GitHub sign-in. If it is missing, the board says
so: for the GitHub CLI's login, run `gh auth refresh -s project`; for a token, give it the `project`
scope.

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
