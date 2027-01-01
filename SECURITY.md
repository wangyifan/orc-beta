# Security

**Do not open a public issue for a security problem.** [Report it in private](https://github.com/wangyifan/orc-beta/security/advisories/new): on GitHub, this is "Security", then "Report a vulnerability". Only you and the maintainer can read it. You need an account on GitHub.

Say what an attacker needs, what they can do then, and the steps. Leave out your own `~/.orc/web-token`.

Only the newest version gets a repair. `orc --version` shows yours, and [Update orc](docs/runbook.md#update-orc) says how to get the newest one.

## What is known

- **orc is not a sandbox.** An agent runs as your user, with the permission rules of Claude Code. The limits between domains (the areas of work, each with its lead) and roles stop mistakes, not an agent that wants to get around them.
- **A new installation has no login.** Each program and each user of the computer can open the page. [Login](docs/web-ui.md#login) says when you need one.

A way for another computer, another website or another user to control the agents in spite of a login is a security problem. So is a way for a website to use a page without a login.
