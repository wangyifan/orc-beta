# Contributing

orc is a beta, and each report helps.

## Report a problem or an idea

[Open an issue](https://github.com/wangyifan/orc-beta/issues/new/choose). The form says what is needed. Everybody can read it, so remove private names, paths and code first.

**A security problem does not go into an issue.** [SECURITY.md](SECURITY.md) has the private way.

## Propose a change

Open an issue before a large change, so that you do not work for nothing. A small repair can come as a pull request at once.

**A pull request is not merged with the button.** This repo gets one commit for each version, from another repo where orc is developed. The next version would overwrite a change that is only here. So this happens with a pull request:

1. The maintainer reviews it here.
2. The maintainer takes the change over into the other repo. The commit of the next version names you with `Co-authored-by`, with the name and the email address of your commit. Use the [noreply address of GitHub](https://docs.github.com/en/account-and-profile/reference/email-addresses-reference#your-noreply-email-address) if yours is private.
3. When the version is out, the maintainer closes the pull request with its number.

Your change then has the [license of orc](LICENSE), MIT.

## Build and test

You need what is in [Install details](README.md#install-details). The tests need no login, and do not touch an orc that runs.

```bash
make -j3 --output-sync test build
```

The `make` of macOS does not know `--output-sync`: run `make test build` there.

[Development](docs/development.md) has a map of the code. Update the page in `docs/` together with the behavior.

## Commit messages

The first line is `<type>(<scope>): <text>`, for example `fix(web): keep the text after a reload`. Use `feat` for something new, `fix` for a repair, and `docs`, `test`, `refactor` or `chore` for what a user does not notice. Make one commit for each change. [All types](docs/development.md#commit-messages)
