# trove

Vector search for Guardian articles

## Setup

### Outside devcontainer

1. Install `mise` if you don't have it
2. Run `mise install` to install toolchain from `.tool-versions`
3. Run `npm install` to install node dependencies

### Inside devcontainer

`mise` and the `.tool-versions` toolchain will be installed automatically when the container is created.

You need to run `./scripts/setup.sh`, it will:

- install the tools from `.tool-versions`.
- install the dependencies.
- start the local OpenSearch and AWS emulator.
- create the indices and mappings.
- seed the local indices.
- deploy the Trove stack to the local AWS emulator.

You need Janus credentials for the `capi` profile, for Bedrock and the shared local CAPI key. Pass `CAPI_KEY=<key>` to
use your own CAPI key instead. The local data persists across restarts, see
[scripts/local](scripts/local/README.md) for restarting, redeploying and starting again from nothing.

## Monorepo structure

We use npm workspaces to manage multiple packages within the repo, and we share Guardian standard tsconfig, eslint and prettier configs across all packages.

You can run commands across all packages from the project root, e.g.:

```sh
npm run format:fix
```

will re-format code across all packages to match Guardian prettier style.

### How to add a new package

- Add its directory to the root `package.json` workspaces list.
- Give it a `package.json` with `"private": true` (unless it will be published),
  `"type": "module"` and package-specific dependencies.
- Extend the root TypeScript configuration and include only the package's sources
  (see the example below).
- Add `"typecheck": "tsc --noEmit"` and a package-appropriate native Node test
  script. Optional local lint/format scripts can invoke the shared tools.
- **Do not duplicate ESLint/Prettier configuration or shared tooling dependencies.**
  Packages that require a different runtime or a bundler should override the
  relevant settings explicitly.

Example package `tsconfig.json`:

```json
{
	"extends": "../tsconfig.json",
	"include": ["src/**/*.ts"]
}
```

## VSCode setup: autolint & autoformat on save

`.vscode/extensions.json` should tell VSCode to prompt you to install our recommended extensions for linting & formatting.

`.vscode/settings.json.default` contains our recommended settings. As per [Guardian recommendations](https://github.com/guardian/recommendations/blob/a8ab16556e32d98784b17f9bc6ac72cd618eb814/VSCode.md#vscodesettingsjson), we do not force these settings on you by committing `settings.json`, but if you want smooth autolinting & autoformatting, we recommend you copy these to `.vscode/settings.json`.
