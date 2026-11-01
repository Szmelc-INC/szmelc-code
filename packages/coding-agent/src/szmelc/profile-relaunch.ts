// Switching profiles in a running session: after a clean exit, the process is replaced by one started for the new profile.
import { spawnSync } from "node:child_process";
import { isBunBinary } from "../config.ts";

/** After the next clean exit, start this CLI again with `--profile <name>` in the same terminal and directory. */
export function relaunchWithProfileOnExit(name: string): void {
	process.once("exit", (code) => {
		// Crashes and a lost terminal exit non-zero; only a clean quit hands the terminal over.
		if (code === 0) {
			relaunch(name);
		}
	});
}

function relaunch(name: string): void {
	// From source, execArgv carries the --import hook that loads the TypeScript workspace; a Bun binary is its own entry point.
	const args = [...process.execArgv, ...(isBunBinary ? [] : [process.argv[1]]), "--profile", name];
	if (process.platform !== "win32" && process.execve) {
		process.execve(process.execPath, [process.execPath, ...args], process.env);
	}
	// Without execve the parent waits for the new process and passes on its exit code.
	const result = spawnSync(process.execPath, args, { stdio: "inherit" });
	process.exitCode = result.status ?? 1;
}
