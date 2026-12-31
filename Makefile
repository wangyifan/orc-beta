.PHONY: build test typecheck unit clean hooks pty-helper

node_modules: package.json package-lock.json
	npm ci
	touch node_modules

# The package of node-pty 1.1.0 lacks this mode, and then no terminal starts on macOS. This is a step of its own,
# because make skips the rule above if somebody has run "npm ci" by hand.
pty-helper: node_modules
	@if [ "$$(uname)" = Darwin ]; then chmod +x node_modules/node-pty/prebuilds/darwin-*/spawn-helper; fi

build: node_modules pty-helper
	npx tsc -p tsconfig.build.json
	npx tsc -p tsconfig.browser.json
	chmod +x dist/cli.js

# Offline: the tests fake tmux and use temporary config directories.
# `make -j2 test` runs both parts at the same time.
test: typecheck unit

typecheck: node_modules
	npx tsc
	npx tsc -p tsconfig.browser.json --noEmit

unit: node_modules pty-helper
	node --test 'test/**/*.test.ts'

# Only for this clone of orc: checks the message of each commit, and looks for secrets before each commit and push.
hooks:
	scripts/hooks.sh

clean:
	rm -rf dist
