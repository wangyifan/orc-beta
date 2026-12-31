# Commit messages

The first line is `<type>(<scope>)!: <text>`, such as `feat(web): stop the turn with Escape`. The scope and the `!` are optional. The type decides the next version, so a hook and a GitHub Action check the form. Nobody checks the choice:

| Type | Choose it for | Version |
|---|---|---|
| `feat` | Something new that a user of orc can notice | 0.1.0 to 0.2.0 |
| `fix`, `perf` | A repaired error or more speed that a user could notice. Also a change of `README.md`, `docs/` or `examples/` that a reader notices: `fix(readme)`, `fix(docs)` | 0.1.0 to 0.1.1 |
| `docs`, `test`, `refactor`, `build`, `ci`, `chore` | A change that a user or reader does not notice. `docs` is for `.claude/`, `CLAUDE.md` and comments in the code | no release |
| `feat!`, `fix!` | A user must change something after the update, for example the config | 0.1.0 to 0.2.0 |

Make one commit for each change, with one type. Each `feat`, `fix` and `perf` is a line in the release notes, so its text must make sense to a user of orc.
For the rest, read `docs/development.md`.
