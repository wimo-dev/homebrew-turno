# homebrew-turno

Homebrew tap for [turno](https://github.com/wimo-dev/turno): one MCP gateway and
per-folder accounts for Claude Code, Codex, Copilot CLI and Cursor CLI.

```sh
brew tap wimo-dev/turno
brew trust wimo-dev/turno   # Homebrew 7 asks before loading third-party taps
brew install turno
```

The turno formula installs the `turno-cli` package from npm and needs Node, which Homebrew installs
for you. It runs `npm ci` against the `npm-shrinkwrap.json` the package ships, so you get
exactly the dependency tree that turno's CI tested, and no install scripts run. Upgrade with
`brew upgrade turno` (or `turno upgrade`, which runs it).

## turno-browser on its own

```sh
brew install turno-browser
```

The turno-browser formula is for using `turno-browser` and `turno-browser-mcp` on their own.
turno does not load a turno-browser that Homebrew installed: it looks next to itself, in pnpm's
global groups and in `npm root --global`, and the formula's copy is in none of them. To use
turno-browser through turno (`turno browser ...`), install it with npm instead, as turno's own
message says: `npm install --global turno-browser`.

For browser identities and the MCP server, use `turno-browser init`. If you need a browser, run
`turno-browser install-browser` first. Upgrade with `brew upgrade turno-browser`.

## Checks and updates

The `formula` workflow audits each formula (`brew audit --strict --online`), builds it from
source and runs its test on macOS and Linux for every pull request.

The update workflow checks npm latest for both packages and opens a separate pull request
for each new version. Enable “Allow GitHub Actions to create and approve pull requests”
in the tap's Actions settings. The workflow only creates and closes pull requests and
dispatches the formula checks on their branches. It does not approve or merge them.

- A pull request opened with the repository token starts no `pull_request` runs, so the
  workflow dispatches the `formula` workflow on the bump branch, once for each bump commit.
- Closing a bump pull request without merging declines that version: later runs do not open
  it again. The next version gets its own pull request.
- Each run that proposes a version closes the older open bump pull
  requests of the same formula with a comment that names the new one, and deletes their
  branches.
- Each run builds the bump branch again on the current main and force-pushes that branch
  only, so a branch left from an older main never carries an old formula. The same main and
  version give the same commit, so a run with nothing new leaves the branch as it is.
- Versions are compared as numbers. When npm latest is not newer than the formula (for
  example, moved back to an older release), the run proposes nothing and says so in one line.
  A prerelease or malformed version fails the run.

Two guarantees, each pinned by a named test in `scripts/bump.test.mjs`, which the update
workflow runs before it proposes anything:

- The bump only ever edits the `url` and `sha256` lines of the formula it bumps, in the script
  and on the pushed branch. Tests: “guarantee: the bump edits only the url and sha256 lines of
  each formula” and “guarantee: a new <formula> version pushes a branch whose only change is
  the formula's url and sha256, …”.
- A failed SHA-512 check of the downloaded archive against the registry's `dist.integrity`
  opens no pull request and pushes no branch: `scripts/bump.mjs` fails before it writes the
  formula, and the step stops there. Test: “guarantee: a failed sha512 check opens no pull
  request and pushes no branch”, which runs the workflow step on a clone with a local origin.
