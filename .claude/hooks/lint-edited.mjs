// Lints the file Claude just edited. Exit code 2 shows the errors to Claude.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const file = JSON.parse(readFileSync(0, "utf8")).tool_input?.file_path ?? "";
if (!/\.tsx?$/.test(file)) process.exit(0);

// Walk up from the file so an edit in a git worktree uses that worktree's config.
let root = dirname(file);
while (!existsSync(join(root, "eslint.config.js"))) {
  if (root === dirname(root)) process.exit(0);
  root = dirname(root);
}
const eslint = join(root, "node_modules/eslint/bin/eslint.js");
if (!existsSync(eslint)) process.exit(0);

const run = spawnSync(process.execPath, [eslint, file], { cwd: root, encoding: "utf8" });
if (run.status !== 0) {
  console.error(run.stdout || run.stderr);
  process.exit(2);
}
