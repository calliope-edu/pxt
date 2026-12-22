#!/usr/bin/env node
/**
 * Serves the Calliope editor (target pxt-calliope) with the pxt of this workspace.
 *
 *   node scripts/serve-calliope.js --target <path to pxt-calliope> [--port 3232] [--build]
 *   node scripts/serve-calliope.js --stop
 *
 * The target runs from a disposable git worktree in the temp directory. Its node_modules is a real
 * directory whose entries link one by one to the packages installed in the given checkout; only
 * pxt-core links to this workspace. The checkout itself is never written to, apart from git's own
 * record of the worktree, which --stop removes again.
 */
"use strict";

const child_process = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");

const isWin32 = process.platform === "win32";
const DEFAULT_PORT = 3232;
const START_TIMEOUT_MS = 15 * 60 * 1000;

// The real path, not a link to it: node resolves modules from real paths, so a server started
// through a link would mix two locations.
const pxtRoot = fs.realpathSync.native(path.join(__dirname, ".."));

// The last steps of `gulp --no-webapps` and those the server cannot do without. An interrupted
// build leaves some of them out.
const REQUIRED_BUILD_FILES = [
    "built/pxt.js",
    "built/pxtsim.d.ts",
    "built/web/main.js",
    "built/web/pxtasseteditor.js",
    "built/web/pxtapp.js",
    "built/web/pxtworker.js",
    "built/web/pxtembed.js",
    "built/web/worker.js",
    "built/web/semantic.js",
    "built/web/icons.css",
    "built/web/vs/editor/editor.main.js",
    "webapp/public/vs/loader.js",
    "webapp/public/vs/editor/editor.main.css",
    "webapp/public/blockly/media"
];

const USAGE = `Serves the Calliope editor with the pxt of this workspace.

  node scripts/serve-calliope.js --target <path to pxt-calliope> [--port <port>] [--build]
  node scripts/serve-calliope.js --stop

  --target  checkout of pxt-calliope with its packages installed; it stays unchanged
  --port    port of the editor, default ${DEFAULT_PORT}; the port after it is used for the web socket
  --build   install and build pxt even if node_modules and built exist
  --stop    stop the server of this workspace and remove its worktree`;

/** An error whose message tells the user what to do next; printed without a stack. */
class UserError extends Error { }

const log = (msg) => console.log(`[serve-calliope] ${msg}`);
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function parseArgs(argv) {
    const args = { port: DEFAULT_PORT };
    for (let i = 0; i < argv.length; i++) {
        const [name, inline] = argv[i].split(/=(.*)/s);
        const value = () => {
            const v = inline !== undefined ? inline : argv[++i];
            if (!v || v.startsWith("--")) throw new UserError(`${name} needs a value.\n\n${USAGE}`);
            return v;
        };
        switch (name) {
            case "--target": args.target = value(); break;
            case "--port": args.port = Number(value()); break;
            case "--build": args.build = true; break;
            case "--stop": args.stop = true; break;
            case "--help": case "-h": args.help = true; break;
            default: throw new UserError(`Unknown argument ${argv[i]}.\n\n${USAGE}`);
        }
    }
    if (!Number.isInteger(args.port) || args.port < 1 || args.port > 65534)
        throw new UserError("--port needs a number between 1 and 65534.");
    return args;
}

function git(cwd, ...args) {
    const res = child_process.spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
    if (res.error) throw new UserError(`Could not run git: ${res.error.message}`);
    if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}:\n${res.stderr.trim()}`);
    return res.stdout.trim();
}

/********************************************************
                    State of this workspace
*********************************************************/

// Kept in the git directory of this workspace: never in `git status`, and out of reach of
// `gulp clean`, which deletes built and temp.
let gitDir;
const stateFile = () => path.join(gitDir, "serve-calliope.json");
const logFile = () => path.join(gitDir, "serve-calliope.log");

function readState() {
    return fs.existsSync(stateFile()) ? JSON.parse(fs.readFileSync(stateFile(), "utf8")) : undefined;
}

function writeState(state) {
    fs.writeFileSync(stateFile(), JSON.stringify(state, null, 4));
}

/** Whether the recorded process still is our server; the system may have given its id to another. */
function isServerRunning(state) {
    if (!state.pid) return false;
    try {
        process.kill(state.pid, 0);
    } catch (e) {
        return false;
    }
    const res = isWin32
        ? child_process.spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
            `(Get-CimInstance Win32_Process -Filter 'ProcessId=${state.pid}').CommandLine`], { encoding: "utf8", windowsHide: true })
        : child_process.spawnSync("ps", ["-ww", "-o", "args=", "-p", String(state.pid)], { encoding: "utf8" });
    if (res.error || res.status !== 0)
        throw new Error(`Could not look up process ${state.pid}: ${res.error ? res.error.message : res.stderr}`);
    return res.stdout.includes(state.worktree);
}

/********************************************************
                    Stopping
*********************************************************/

async function killServer(state) {
    // With its children: during the target build the server runs tsc in processes of their own.
    if (isWin32) child_process.spawnSync("taskkill", ["/PID", String(state.pid), "/T", "/F"], { windowsHide: true });
    else process.kill(-state.pid, "SIGTERM");

    for (let i = 0; i < 50; i++) {
        if (!isServerRunning(state)) return;
        await delay(200);
    }
    throw new UserError(`Could not stop the server, process ${state.pid}. End it by hand, then run --stop again.`);
}

/** Removes every link below dir without following any, so that deleting dir spares their targets. */
function removeLinks(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        // lstat rather than the entry: junctions count as symbolic links here on every node version
        const stats = fs.lstatSync(p);
        if (stats.isSymbolicLink()) fs.unlinkSync(p);
        else if (stats.isDirectory()) removeLinks(p);
    }
}

function removeWorktree(state) {
    if (fs.existsSync(state.worktree)) {
        removeLinks(state.worktree);
        // Files may stay locked for a moment after the server ended.
        fs.rmSync(state.worktree, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
    // Only this worktree's record; `git worktree prune` would touch those of others.
    if (fs.existsSync(state.target) && isRegistered(state))
        git(state.target, "worktree", "remove", "--force", state.worktree);
}

function isRegistered(state) {
    const normalize = (p) => isWin32 ? path.resolve(p).toLowerCase() : path.resolve(p);
    return git(state.target, "worktree", "list", "--porcelain").split(/\r?\n/)
        .filter(line => line.startsWith("worktree "))
        .some(line => normalize(line.slice("worktree ".length)) === normalize(state.worktree));
}

async function cleanUp(state) {
    if (isServerRunning(state)) await killServer(state);
    removeWorktree(state);
    fs.rmSync(stateFile(), { force: true });
}

async function stop() {
    const state = readState();
    if (!state) {
        log("Nothing to stop: no editor was started from this workspace.");
        return;
    }
    await cleanUp(state);
    log(`Stopped the editor on port ${state.port} and removed ${state.worktree}`);
}

/********************************************************
                    Checks before starting
*********************************************************/

function checkTarget(target) {
    if (!target) throw new UserError(`--target is missing: pass the path of a pxt-calliope checkout.\n\n${USAGE}`);
    if (!fs.existsSync(target))
        throw new UserError(`The target ${path.resolve(target)} does not exist. Pass the path of a pxt-calliope checkout.`);

    const dir = fs.realpathSync.native(target);
    const config = path.join(dir, "pxtarget.json");
    if (!fs.existsSync(config) || JSON.parse(fs.readFileSync(config, "utf8")).id !== "calliopemini")
        throw new UserError(`${dir} is not a checkout of pxt-calliope (no pxtarget.json with the id calliopemini). Pass the path of one.`);

    for (const name of ["pxt-common-packages", "typescript", "semantic-ui-less"]) {
        if (!fs.existsSync(path.join(dir, "node_modules", name, "package.json")))
            throw new UserError(`${name} is not installed in ${dir}. Run "npm install" there, or pass a checkout whose packages are installed.`);
    }
    return dir;
}

/** Listening alone does not tell: Windows allows it beside a server on another local address. */
async function isPortFree(port) {
    for (const host of ["127.0.0.1", "::1"]) {
        const taken = await new Promise(resolve => {
            const socket = net.connect({ port, host, timeout: 1000 });
            const done = (result) => { socket.destroy(); resolve(result); };
            socket.once("connect", () => done(true));
            socket.once("error", () => done(false));
            socket.once("timeout", () => done(false));
        });
        if (taken) return false;
    }
    return new Promise(resolve => {
        const server = net.createServer();
        server.once("error", () => resolve(false));
        server.listen(port, "localhost", () => server.close(() => resolve(true)));
    });
}

async function checkPorts(port) {
    for (const p of [port, port + 1]) {
        if (!await isPortFree(p))
            throw new UserError(`Port ${p} is in use. Pass another one with --port; the port after it has to be free too.`);
    }
}

/********************************************************
                    pxt of this workspace
*********************************************************/

function run(command) {
    log(`Running "${command}" in ${pxtRoot}`);
    const res = child_process.spawnSync(command, { cwd: pxtRoot, stdio: "inherit", shell: true });
    if (res.status !== 0) throw new UserError(`"${command}" failed, see its output above. Fix that, then run this again.`);
}

function preparePxt(forceBuild) {
    // Written by npm and pnpm at the end of an install, so an interrupted one is repeated.
    const installed = ["node_modules/.package-lock.json", "node_modules/.modules.yaml"]
        .some(f => fs.existsSync(path.join(pxtRoot, f)));
    // Without scripts: `prepare` would also install the packages of skillmap, multiplayer and the
    // other sub-webapps, which --no-webapps does not build.
    if (forceBuild || !installed) run("npm install --ignore-scripts --no-package-lock");
    if (forceBuild || !fs.existsSync(path.join(pxtRoot, "built"))) run("npx gulp --no-webapps");

    const missing = REQUIRED_BUILD_FILES.filter(f => !fs.existsSync(path.join(pxtRoot, f)));
    if (missing.length)
        throw new UserError(`The build of pxt in ${pxtRoot} is incomplete, missing:\n  ${missing.join("\n  ")}\nRun this again with --build.`);
}

/********************************************************
                    Worktree of the target
*********************************************************/

function link(target, linkPath) {
    // Junctions need no special rights on Windows; elsewhere the type is ignored.
    fs.symlinkSync(target, linkPath, "junction");
}

/**
 * Links the packages in sourceDir into destDir one by one, leaving alone what destDir has already.
 * Scopes (@types) become real directories, as pnpm spreads their packages over several places.
 */
function linkPackages(sourceDir, destDir, except) {
    if (!fs.existsSync(sourceDir)) return;
    fs.mkdirSync(destDir, { recursive: true });
    for (const name of fs.readdirSync(sourceDir)) {
        if (name.startsWith(".") || except.includes(name)) continue;
        const source = path.join(sourceDir, name);
        const dest = path.join(destDir, name);
        if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) continue;
        if (name.startsWith("@")) linkPackages(source, dest, []);
        else if (!fs.existsSync(dest)) link(fs.realpathSync.native(source), dest);
    }
}

function linkNodeModules(target, worktree) {
    const source = path.join(target, "node_modules");
    const dest = path.join(worktree, "node_modules");
    const special = ["pxt-core", "pxt-common-packages"];

    linkPackages(source, dest, special);
    // A pnpm install keeps indirect dependencies here only.
    linkPackages(path.join(source, ".pnpm", "node_modules"), dest, special);
    link(pxtRoot, path.join(dest, "pxt-core"));

    // A copy, not a link: the target's build may write into this package, and it has a pxt-core of
    // its own, which has to be the one of this workspace too.
    const common = fs.realpathSync.native(path.join(source, "pxt-common-packages"));
    const commonDest = path.join(dest, "pxt-common-packages");
    fs.cpSync(common, commonDest, {
        recursive: true,
        filter: (src) => src !== path.join(common, "node_modules")
    });
    const commonModules = path.join(commonDest, "node_modules");
    linkPackages(path.join(common, "node_modules"), commonModules, special);
    fs.mkdirSync(commonModules, { recursive: true });
    link(pxtRoot, path.join(commonModules, "pxt-core"));
}

function createWorktree(target, worktree) {
    log(`Creating a worktree of ${target} in ${worktree}`);
    if (git(target, "status", "--porcelain", "--untracked-files=no"))
        log("Note: the target has uncommitted changes; the editor uses its last commit without them.");
    git(target, "-c", "core.longpaths=true", "worktree", "add", "--detach", worktree, "HEAD");
    linkNodeModules(target, worktree);
}

/********************************************************
                    Server
*********************************************************/

function startServer(state) {
    const out = fs.openSync(logFile(), "w");
    const server = child_process.spawn(process.execPath, [
        path.join(state.worktree, "node_modules", "pxt-core", "built", "pxt.js"),
        "serve", "--noBrowser", "--noSerial", "--port", String(state.port), "--wsport", String(state.port + 1)
    ], {
        cwd: state.worktree,
        detached: true,
        stdio: ["ignore", out, out],
        windowsHide: true,
        // Bundled packages with C++ come from the compile service instead of a local docker build.
        env: { ...process.env, PXT_NODOCKER: "1" }
    });
    fs.closeSync(out);
    server.unref();
    return server;
}

/**
 * Waits until the editor answers and returns its address, with the token the server printed.
 *
 * "error TS6053: File '.../built/lib.dom.d.ts' not found" and the TS2318 errors after it in the log
 * are no failure. The server scans the target's simulator for shims with the TypeScript 2.6 bundled
 * in built/pxt.js, which looks for the "lib" files of sim/tsconfig.json beside itself. No build puts
 * them there and the scan does without; those of node_modules/typescript are too new for it to parse.
 */
async function waitForServer(server, port) {
    let failure;
    server.once("error", e => failure = `could not be started: ${e.message}`);
    server.once("exit", code => failure = `ended with code ${code}`);

    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
        await delay(500);
        const output = fs.readFileSync(logFile(), "utf8");
        // The server goes on without a usable target when its build fails.
        const buildFailed = /^\*\*\* Build failed: .*/m.exec(output);
        if (failure || buildFailed) {
            throw new UserError(`The server ${failure || "could not build the target"}. The end of its log, ${logFile()}:\n\n`
                + output.trimEnd().split(/\r?\n/).slice(-25).join("\n"));
        }
        const url = /^https?:\/\/\S+#local_token=\S+&wsport=\d+/m.exec(output);
        if (url && await answers(`http://localhost:${port}/`)) return url[0];
    }
    throw new UserError(`The editor did not answer within ${START_TIMEOUT_MS / 60000} minutes, see ${logFile()}`);
}

async function answers(url) {
    try {
        return (await fetch(url, { signal: AbortSignal.timeout(30000) })).ok;
    } catch (e) {
        return false;
    }
}

function printAddress(state) {
    log("The Calliope editor is running. Open the whole address, including the part after #:");
    console.log(`\n${state.url}\n`);
    log(`Log: ${logFile()}`);
    log("Stop it and remove its worktree with: node scripts/serve-calliope.js --stop");
}

async function start(args) {
    const target = checkTarget(args.target);

    const previous = readState();
    if (previous && previous.url && isServerRunning(previous)) {
        if (args.build || previous.port !== args.port || previous.target !== target)
            throw new UserError(`An editor of this workspace is running already, on port ${previous.port} with the target ${previous.target}. Stop it first with --stop.`);
        printAddress(previous);
        return;
    }
    if (previous) {
        log("Removing what an earlier start left behind");
        await cleanUp(previous);
    }

    await checkPorts(args.port);
    preparePxt(args.build);

    const id = crypto.createHash("sha1").update(pxtRoot).digest("hex").slice(0, 8);
    const state = {
        target,
        port: args.port,
        worktree: path.join(fs.realpathSync.native(os.tmpdir()), `pxt-calliope-${id}`)
    };
    // Written before each step, so that --stop also cleans up after an interrupted start.
    writeState(state);
    try {
        createWorktree(target, state.worktree);
        log("Starting the server; it builds the target first, which takes a few minutes");
        const server = startServer(state);
        state.pid = server.pid;
        writeState(state);
        state.url = await waitForServer(server, args.port);
        writeState(state);
    } catch (e) {
        await cleanUp(state).catch(c => log(`Could not clean up, run --stop: ${c.message}`));
        throw e;
    }
    printAddress(state);
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log(USAGE);
        return;
    }
    gitDir = git(pxtRoot, "rev-parse", "--absolute-git-dir");
    if (args.stop) await stop();
    else await start(args);
}

main().then(() => process.exit(0), e => {
    console.error(`[serve-calliope] ${e instanceof UserError ? e.message : e.stack}`);
    process.exit(1);
});
