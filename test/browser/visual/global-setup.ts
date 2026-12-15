// Vitest's global setup for npm run test:visual: extracts the base commit's src/ into build/visual-base/
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../../..");
export const BASE_DIR = path.join(root, "build/visual-base");

export default function setup() {
  const base =
    process.env.VISUAL_BASE ||
    execFileSync("git", ["merge-base", "HEAD", "main"], {
      encoding: "utf8",
    }).trim();

  rmSync(BASE_DIR, { recursive: true, force: true });
  mkdirSync(BASE_DIR, { recursive: true });
  const archive = execFileSync("git", ["archive", base, "src"]);
  execFileSync("tar", ["-x", "-C", BASE_DIR], { input: archive });

  console.log(`Base commit: ${base}`);
}
