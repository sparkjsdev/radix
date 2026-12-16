// Vitest's global setup for npm run test:visual: extracts the base commit's src/ into build/visual-base/
import path from "node:path";
import { extractBase, resolveBase } from "../../../scripts/base-commit.ts";

const root = path.resolve(import.meta.dirname, "../../..");
export const BASE_DIR = path.join(root, "build/visual-base");

export default function setup() {
  const base = resolveBase(process.env.VISUAL_BASE || undefined);
  extractBase(base, BASE_DIR);
  console.log(`Base commit: ${base}`);
}
