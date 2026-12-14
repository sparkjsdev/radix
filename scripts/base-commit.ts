// The base commit a change is compared with, and its src/ extracted for the comparison
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

export function resolveBase(commit?: string) {
  const base = commit ?? git("merge-base", "HEAD", "main");
  return git("rev-parse", "--verify", `${base}^{commit}`);
}

export function extractBase(commit: string, dir: string) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const archive = path.join(dir, "src.tar");
  git("archive", "--output", archive, commit, "src");
  execFileSync("tar", ["-x", "-f", archive, "-C", dir]);
  rmSync(archive);
}
