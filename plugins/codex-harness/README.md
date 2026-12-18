# Codex agent harness

Runs OpenAI Codex as an app-server in its own process, over Studio's agent protocol.

## Requirements

- **Studio with agent protocol 1.18 or later** (from 0.10.0). Agent mode needs the card for
  **Run outside the sandbox**. An older Studio can still run Codex in chat mode; in agent mode the turn
  stops with a message asking you to update Studio.

## How your permissions apply to Codex

One rule holds for every posture: **nothing runs or writes outside Codex's sandbox unless Run outside the
sandbox allows it.**

The bundled Codex (0.162.1) has one behaviour the rule has to work around. Once you approve a command or a
file change, if the sandbox then stops it, Codex tries it again with no sandbox and doesn't ask a second
time. So any approval may let the action leave the sandbox, and every command and file change Codex asks
about needs Run outside the sandbox:

- **Ask** (or Prompt All): you see the unsandboxed card, not the shell or edit card.
- **Allowed** (outside Prompt All): the shell's or file tools' own level decides.
- **Denied**: the action is declined.
- **Allow All with Run outside the sandbox Denied:** if no tool is Denied, Codex runs with its own approvals
  off. It then can't leave the sandbox, so commands and edits still run inside it. If a tool is Denied,
  everything Codex asks about is declined, and only its known-safe reads run.

Other limits:

- **Network:** Codex's network is one switch, not a list of hosts. It is on while your own allowed list is
  empty and off once you list hosts. It can't ask about one host at a time.
- **File changes:** a change outside the write area, on your denied write paths, or in a `.git`,
  `.agents`, `.codex` or `.aws` folder is declined. This holds whatever you answer.
- **Excluded commands:** these run outside the sandbox only when Codex asks to run them there. The
  command must be exactly one excluded command made of plain words. Anything a shell could expand or join
  into a second command doesn't count. An excluded command such as `npx ng build` runs your project's own
  code outside the sandbox (its build scripts, its `node_modules`), and the agent can change that code
  while sandboxed. The same is true with Claude: excluding a command trusts whatever it runs.
- **Allow All with Run outside the sandbox Denied and any tool Denied:** Codex keeps asking, so that the
  Denied tool can be enforced. Every command and file change it asks about is then declined, and only its
  known-safe reads run.

## Your own Codex rules

Codex reads rules from `~/.codex/rules` (or `$CODEX_HOME/rules`) and from a project's `.codex/rules`.
A command one of your rules allows runs **without asking**. If every part of it is allowed by a rule,
Codex runs it **outside the sandbox**. Studio can't see or stop this, because the rules are your own
Codex configuration.

While any rule file exists, Studio's audit log doesn't record a command that never asked as having run
inside the sandbox. The check looks only in `$CODEX_HOME/rules` and the workspace's `.codex/rules`.
Codex may also load rules from a parent folder or a system location (unconfirmed), which the check
doesn't see. Remove allow rules you don't want to apply to agents in Studio.
