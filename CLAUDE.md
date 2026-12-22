# CLAUDE.md

## Demos

- Demo pages use the shared Calliope demo design from calliope-campus's `.obeya/` (`theme.css`, `fonts/`, `calliope-mark.svg`; in calliope-dev at `editors/calliope-campus/.obeya/`) instead of designing their own.

## Running the Calliope editor

pxt alone is no Calliope editor; it needs the target pxt-calliope. This serves it with the pxt of this workspace:

```
node scripts/serve-calliope.js --target <path to pxt-calliope> --port <port>
```

- The target is a checkout of pxt-calliope with its packages installed (`npm install`). Its last commit is served from a temporary worktree; the checkout stays unchanged.
- In a fresh workspace the script first installs and builds pxt. The first start takes 3 to 6 minutes, later ones about 1, so run it in the background. It ends once the editor answers and prints the address; open all of it, including `#local_token=…&wsport=…`. The server goes on running.
- Each workspace runs one editor. Several workspaces run side by side on different ports; the port after `--port` has to be free too.
- `error TS6053: File '…/built/lib.dom.d.ts' not found` and the `TS2318` errors after it in the server's log are harmless; the server goes on building for about a minute after them.

After a change, rebuild what it touches:

| Changed | Run | Then |
| --- | --- | --- |
| `webapp/src`, `react-common`, `pxtblocks`, `pxteditor`, `pxtservices` | `npx gulp webapp` | reload the page |
| `theme` and other styles | nothing, the server rebuilds them | reload the page |
| `cli` | `npx gulp cli` | restart: `--stop`, then start again |
| `pxtlib`, `pxtcompiler`, `pxtpy`, `pxtsim` (in the editor and the CLI) | `npx gulp --no-webapps` | restart |

When done, stop the server and remove the worktree:

```
node scripts/serve-calliope.js --stop
```

Do not delete the worktree by hand: its `node_modules` links to the target checkout and to this workspace.
