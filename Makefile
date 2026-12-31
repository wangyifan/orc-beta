.PHONY: build test typecheck unit clean hooks pty-helper
.PHONY: help status logs web-token restart-web restart-daemon restart-services restart-leads restart-lead restart beta-update

node_modules: package.json package-lock.json
	npm ci
	touch node_modules

# The package of node-pty 1.1.0 lacks this mode, and then no terminal starts on macOS. This is a step of its own,
# because make skips the rule above if somebody has run "npm ci" by hand.
pty-helper: node_modules
	@if [ "$$(uname)" = Darwin ]; then chmod +x node_modules/node-pty/prebuilds/darwin-*/spawn-helper; fi

build: node_modules pty-helper
	node_modules/.bin/tsc -p tsconfig.build.json
	node_modules/.bin/tsc -p tsconfig.browser.json
	chmod +x dist/cli.js

# Offline: the tests fake tmux and use temporary config directories.
# `make -j2 test` runs both parts at the same time.
test: typecheck unit

typecheck: node_modules
	node_modules/.bin/tsc
	node_modules/.bin/tsc -p tsconfig.browser.json --noEmit

# node runs one test file less than there are processors, so with 2 processors only one at a time. 4 use both.
# Each test file is a process of its own. The cache keeps the compiled modules for the next ones, and for the next run. node
# compares it with the source, so it never hides a change. The path is absolute, because some tests give it to a child.
unit: node_modules pty-helper
	NODE_COMPILE_CACHE="$(CURDIR)/node_modules/.cache/node" \
	  node --test --test-concurrency=$$(node -p 'Math.max(4, os.availableParallelism() - 1)') 'test/**/*.test.ts'

# Only for this clone of orc: checks the message of each commit, and looks for secrets before each commit and push.
hooks:
	scripts/hooks.sh

clean:
	rm -rf dist

# The maintenance for the user, see `make help`. An agent of orc can only run the first three.
# MAKE_COMMAND and not MAKE: with that word in a recipe, `make -n beta-update` would run the update.
help status logs web-token restart-web restart-daemon restart-services restart-leads restart-lead restart beta-update:
	@MAKE='$(MAKE_COMMAND)' scripts/maintain.sh $@
