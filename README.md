# homebrew-turno

Homebrew tap for [turno](https://github.com/wimo-dev/turno): one MCP gateway and
per-folder accounts for Claude Code, Codex, Copilot CLI and Cursor CLI.

```sh
brew tap wimo-dev/turno
brew trust wimo-dev/turno   # Homebrew 7 asks before loading third-party taps
brew install turno
brew install turno-browser
```

Install either formula or both. For browser identities and the MCP server, use
`turno-browser init`. If you need a browser, run `turno-browser install-browser` first.
Upgrade with `brew upgrade turno-browser`.

The turno formula installs the `turno-cli` package from npm and needs Node, which Homebrew installs
for you. It runs `npm ci` against the `npm-shrinkwrap.json` the package ships, so you get
exactly the dependency tree that turno's CI tested, and no install scripts run. Upgrade with
`brew upgrade turno` (or `turno upgrade`, which runs it).

The `formula` workflow audits each formula (`brew audit --strict --online`), builds it from
source and runs its test on macOS and Linux for every pull request.

The update workflow checks npm latest for both packages and opens a separate pull request
for each new version. Enable “Allow GitHub Actions to create and approve pull requests”
in the tap's Actions settings. The workflow only creates pull requests and dispatches
the formula checks on their branches. It does not approve or merge them.
