// Builds the static site (scripts/build-site.ts) and publishes it to GitHub
// Pages: copies build/site/ to the root of the gh-pages branch, commits and
// pushes it. The branch is checked out in a temporary worktree, so the working
// tree here is left alone; when gh-pages does not exist yet it is created as an
// orphan branch.
//
//   npm run publish:site [-- options]
//   --no-push      build and commit only
//   --data <url>   passed to the site build
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const ROOT = resolve(import.meta.dirname, "..");
const SITE = join(ROOT, "build", "site");
const BRANCH = "gh-pages";
const REMOTE = "origin";
const { values } = parseArgs({
  options: {
    "no-push": { type: "boolean", default: false },
    data: { type: "string" },
  },
});
const PUSH = !values["no-push"];
const siteArgs = values.data ? ["--data", values.data] : [];

const git = (args: string[], cwd = ROOT) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
const succeeds = (args: string[]) => {
  try {
    execFileSync("git", args, { cwd: ROOT, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

execFileSync(
  process.execPath,
  [join(ROOT, "scripts", "build-site.ts"), ...siteArgs],
  { cwd: ROOT, stdio: "inherit" },
);

const source = git(["rev-parse", "--short", "HEAD"]);
const dirty = git(["status", "--porcelain"]) !== "";

succeeds(["fetch", REMOTE, BRANCH]);
const remoteExists = succeeds([
  "rev-parse",
  "--verify",
  "--quiet",
  `refs/remotes/${REMOTE}/${BRANCH}`,
]);
const localExists = succeeds([
  "rev-parse",
  "--verify",
  "--quiet",
  `refs/heads/${BRANCH}`,
]);

const dir = mkdtempSync(join(tmpdir(), "radix-gh-pages-"));
try {
  if (localExists) {
    git(["worktree", "add", dir, BRANCH]);
    if (remoteExists) git(["merge", "--ff-only", `${REMOTE}/${BRANCH}`], dir);
  } else if (remoteExists) {
    git(["worktree", "add", "-b", BRANCH, dir, `${REMOTE}/${BRANCH}`]);
  } else {
    git(["worktree", "add", "--detach", dir]);
    git(["switch", "--orphan", BRANCH], dir);
  }

  // Replace everything on the branch with the current site
  for (const name of readdirSync(dir)) {
    if (name !== ".git")
      rmSync(join(dir, name), { recursive: true, force: true });
  }
  cpSync(SITE, dir, {
    recursive: true,
    filter: (src) => !src.endsWith(".DS_Store"),
  });
  // Serve the files as they are, without Jekyll
  writeFileSync(join(dir, ".nojekyll"), "");

  git(["add", "--all"], dir);
  if (git(["status", "--porcelain"], dir) === "") {
    console.log(`${BRANCH} is already up to date`);
  } else {
    git(
      [
        "commit",
        "--quiet",
        "-m",
        `Publish site from ${source}${dirty ? " (with uncommitted changes)" : ""}`,
      ],
      dir,
    );
    console.log(`Committed site from ${source} to ${BRANCH}`);
  }
  if (PUSH) {
    execFileSync("git", ["push", REMOTE, BRANCH], {
      cwd: dir,
      stdio: "inherit",
    });
  }
} finally {
  git(["worktree", "remove", "--force", dir]);
}
