// Lints the file Claude just edited. Exit code 2 shows the errors to Claude.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

const edited = JSON.parse(readFileSync(0, "utf8")).tool_input?.file_path ?? "";
if (!/\.tsx?$/.test(edited) || !existsSync(edited)) process.exit(0);
const file = realpathSync.native(edited);

// ESLint runs code from the folder it lints, so only trust this project and its git worktrees.
const project = join(import.meta.dirname, "../..");
const git = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: project, encoding: "utf8" });
const worktrees = (git.stdout ?? "").split("\n").filter((line) => line.startsWith("worktree ")).map((line) => line.slice(9));
const root = [project, ...worktrees]
  .filter(existsSync)
  .map((dir) => realpathSync.native(dir))
  .filter((dir) => {
    const path = relative(dir, file);
    return !path.startsWith("..") && !isAbsolute(path);
  })
  .sort((a, b) => b.length - a.length)[0]; // A worktree inside the project uses its own config.
if (!root) process.exit(0);
const eslint = join(root, "node_modules/eslint/bin/eslint.js");
if (!existsSync(eslint)) process.exit(0);

const run = spawnSync(process.execPath, [eslint, file], { cwd: root, encoding: "utf8" });
if (run.status !== 0) {
  console.error(run.stdout || run.stderr);
  process.exit(2);
}
