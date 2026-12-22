// Builds the examples, docs and highlighted sources into build/site/, a static
// site that keeps the repo's paths, but for the built examples in examples/
// beside their sources, so relative links work under any URL prefix
//
//   npm run build:site [-- options]
//   --data <url>   Doom's and Quake's data folder (default RADIX_DATA_URL in scripts/hosted-data.ts)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import {
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import esbuild from "esbuild";
import { RADIX_DATA_URL } from "./hosted-data.ts";

const root = path.resolve(import.meta.dirname, "..");
const SITE = path.join(root, "build/site");
const DOCS = "docs";
const REPO = "https://github.com/sparkjsdev/radix";
const { values } = parseArgs({ options: { data: { type: "string" } } });
const DATA_URL = values.data
  ? new URL(values.data).href.replace(/\/?$/, "/")
  : RADIX_DATA_URL;

// The node_modules files the examples' import maps load, and each package's license file. npm's
// tweakpane has none: examples/THIRD_PARTY_NOTICES.txt, published with the pages, holds its license
// and elkjs' source statement.
const MODULES = [
  "three/build",
  "three/LICENSE",
  "lil-gui/dist",
  "lil-gui/LICENSE.md",
  "tweakpane/dist",
  "@tweakpane/plugin-essentials/dist",
  "@tweakpane/plugin-essentials/LICENSE.txt",
  "elkjs/lib/elk-api.js",
  "elkjs/lib/elk-worker.min.js",
  "elkjs/LICENSE.md",
];

// Files shown as highlighted source pages (.md as plain text)
const SOURCE = /\.(ts|mjs|js|md)$/;
const CODE = /\.(ts|mjs|js)$/;

const posix = (file: string) => file.split(path.sep).join("/");
const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const isFile = (file: string) => existsSync(file) && statSync(file).isFile();

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const file = path.join(dir, entry.name);
      return entry.isDirectory() ? listFiles(file) : [file];
    }),
  );
  return files.flat();
}

async function copy(from: string, to = from) {
  await cp(path.join(root, from), path.join(SITE, to), { recursive: true });
}

const git = (...args: string[]) => {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
};

// Files git tracks and those built from them, such as the ignored docs/ref/ pages, go in the site
function published(file: string, tracked: Set<string>) {
  if (file.startsWith("build/examples/")) {
    const source = file.slice("build/".length);
    const page = source.match(/^examples\/([^/]+)\/\1\.html$/)?.[1];
    return (
      tracked.has(source) ||
      tracked.has(source.replace(/\.js$/, ".ts")) ||
      (page !== undefined && tracked.has(`examples/${page}/index.html`))
    );
  }
  return tracked.has(file) || /^docs\/ref\/[^/]+\.html$/.test(file);
}

// A page's relative links, skipping template literals and code samples (<pre>)
function linksOf(page: string) {
  const html = page.replace(/<pre[\s>][\s\S]*?<\/pre>/g, "");
  const links = [];
  for (const match of html.matchAll(/\b(?:href|src)="([^"]*)"/g)) {
    links.push(match[1]);
  }
  for (const match of html.matchAll(/\bfrom\s*"(\.{1,2}\/[^"]+)"/g)) {
    links.push(match[1]);
  }
  return links
    .filter(
      (link) =>
        link && !link.includes("${") && !/^([a-z]+:|#|\/\/)/i.test(link),
    )
    .map((link) => link.split(/[?#]/)[0])
    .filter(Boolean);
}

function importMapOf(html: string) {
  return [
    ...html.matchAll(/<script type="importmap">([\s\S]*?)<\/script>/g),
  ].flatMap((map) => Object.values<string>(JSON.parse(map[1]).imports ?? {}));
}

// The site path of a repo path: the built examples move to examples/, beside their sources
const sitePath = (file: string) =>
  file.replace(/^build\/examples(\/|$)/, "examples$1");

// Makes a built example page's links out of build/examples/ (import maps, the docs) relative to examples/
async function relinkExample(page: string) {
  const dir = posix(path.relative(SITE, path.dirname(page)));
  const html = await readFile(page, "utf8");
  const linked = html.replace(/"(\.\.\/[^"]*)"/g, (all, link) => {
    const target = path.posix.join("build", dir, link);
    if (target !== sitePath(target)) {
      return all;
    }
    return `"${path.posix.relative(dir, target)}${link.endsWith("/") ? "/" : ""}"`;
  });
  await writeFile(page, linked);
}

execFileSync(process.execPath, [path.join(root, "scripts/build.ts")], {
  cwd: root,
  stdio: "inherit",
});
execFileSync(
  process.execPath,
  [path.join(root, "scripts/build-single-file.ts"), "--no-build"],
  { cwd: root, stdio: "inherit" },
);
await rm(SITE, { recursive: true, force: true });
await mkdir(SITE, { recursive: true });

const tracked = new Set(
  git("ls-files", "-z", "--", DOCS, "examples", "src", "addons")
    .split("\0")
    .filter(Boolean),
);
if (tracked.size === 0) {
  throw new Error(
    "git ls-files lists no files in docs/, examples/, src/ or addons/: the site is built from a git checkout",
  );
}

await copy("dist");
await copy("LICENSE");
for (const dir of ["build/examples", DOCS]) {
  for (const file of (await listFiles(path.join(root, dir))).map((file) =>
    posix(path.relative(root, file)),
  )) {
    if (published(file, tracked)) {
      await copy(file, sitePath(file));
    }
  }
}
for (const file of await listFiles(path.join(SITE, "examples"))) {
  if (file.endsWith(".html")) {
    await relinkExample(file);
  }
}
for (const entry of MODULES) {
  await copy(path.join("node_modules", entry));
}

// Of three/examples/jsm, the files the pages import and the files those import
const jsm = new Set<string>();
for (const file of (await listFiles(path.join(SITE, "examples"))).filter(
  (file) => file.endsWith(".js"),
)) {
  for (const match of (await readFile(file, "utf8")).matchAll(
    /["']three\/(?:examples\/jsm|addons)\/([^"']+)["']/g,
  )) {
    jsm.add(`node_modules/three/examples/jsm/${match[1]}`);
  }
}
const { metafile } = await esbuild.build({
  entryPoints: [...jsm],
  absWorkingDir: root,
  bundle: true,
  write: false,
  metafile: true,
  outdir: "jsm",
  external: ["three", "three/*"],
  logLevel: "error",
});
for (const file of Object.keys(metafile.inputs)) {
  await copy(file);
}

// The sources: every .ts of the library, the add-ons and the examples, and what else the docs link to

const sources = new Set(
  [
    ...(await listFiles(path.join(root, "src"))),
    ...(await listFiles(path.join(root, "addons"))),
    ...(await listFiles(path.join(root, "examples"))),
  ]
    .map((file) => posix(path.relative(root, file)))
    .filter((file) => file.endsWith(".ts") && tracked.has(file)),
);

const missing = [];
for (const page of (await listFiles(path.join(root, DOCS))).filter((file) =>
  file.endsWith(".html"),
)) {
  for (const link of linksOf(await readFile(page, "utf8"))) {
    const target = posix(
      path.relative(root, path.resolve(path.dirname(page), link)),
    );
    if (target.startsWith("..") || target.startsWith("build/")) {
      continue;
    }
    if (!isFile(path.join(root, target))) {
      missing.push(`${posix(path.relative(root, page))} -> ${link}`);
    } else if (SOURCE.test(target)) {
      sources.add(target);
    } else if (
      !target.startsWith(`${DOCS}/`) &&
      !isFile(path.join(SITE, target))
    ) {
      await copy(target);
    }
  }
}
for (const file of sources) {
  if (!isFile(path.join(SITE, file))) {
    await copy(file);
  }
}

// A highlighted page per source, with a tree of all of them

interface Folder {
  name: string;
  folders: Map<string, Folder>;
  files: string[];
}

// The sources as a folder tree, a folder with one subfolder and no files
// merged into it
function treeOf(files: Set<string>) {
  const top: Folder = { name: "", folders: new Map(), files: [] };
  for (const file of [...files].sort()) {
    let node = top;
    for (const part of path.posix.dirname(file).split("/")) {
      if (!node.folders.has(part)) {
        node.folders.set(part, { name: part, folders: new Map(), files: [] });
      }
      node = node.folders.get(part)!;
    }
    node.files.push(file);
  }
  const merge = (node: Folder) => {
    node.folders.forEach(merge);
    if (node.folders.size === 1 && node.files.length === 0 && node.name) {
      const [only] = node.folders.values();
      Object.assign(node, {
        name: `${node.name}/${only.name}`,
        folders: only.folders,
        files: only.files,
      });
    }
  };
  top.folders.forEach(merge);
  return top;
}
const tree = treeOf(sources);
const ICON = `<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cellipse cx='6' cy='8' rx='5' ry='3' fill='%23f472b6' transform='rotate(-30 6 8)'/%3E%3Cellipse cx='10' cy='8' rx='5' ry='3' fill='%232dd4bf' fill-opacity='.8' transform='rotate(30 10 8)'/%3E%3C/svg%3E">`;

// Top-level declarations (or Markdown headings) as [line, label]
function outlineOf(file: string, lines: string[]) {
  const outline: [number, string][] = [];
  lines.forEach((line, i) => {
    const match = file.endsWith(".md")
      ? line.match(/^#{1,3}\s+(.+)/)
      : line.match(
          /^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|interface|type|enum)\s+([\w$]+)/,
        );
    if (match) {
      outline.push([i + 1, match[1]]);
    }
  });
  return outline;
}

// The source an import names, if the site has it: relative paths as the
// build resolves them (.js for .ts in the examples, none for .ts or
// /index.ts in the library), "@sparkjsdev/radix" and "@sparkjsdev/radix/core" as
// the library's indexes, and an add-on's entry points as its indexes
function importTarget(file: string, specifier: string) {
  if (specifier === "@sparkjsdev/radix") {
    return "src/index.ts";
  }
  if (specifier === "@sparkjsdev/radix/core") {
    return "src/core/index.ts";
  }
  const addon = specifier.match(
    /^@sparkjsdev\/radix\/(addons\/[\w-]+)(\/core)?$/,
  );
  if (addon) {
    const index = `${addon[1]}${addon[2] ?? ""}/index.ts`;
    return sources.has(index) ? index : undefined;
  }
  if (!specifier.startsWith(".")) {
    return undefined;
  }
  const base = path.posix.normalize(
    path.posix.join(path.posix.dirname(file), specifier),
  );
  return [
    base,
    base.replace(/\.js$/, ".ts"),
    `${base}.ts`,
    `${base}/index.ts`,
  ].find((candidate) => sources.has(candidate));
}

// A line of escaped code with its import specifiers linked to their source
// pages (comment lines left alone: a link would split the comment)
function linkImports(file: string, line: string) {
  if (/^\s*(\/\/|\/\*|\*)/.test(line)) {
    return line;
  }
  return line.replace(
    /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"'\n]+)\2/g,
    (all, before, quote, specifier) => {
      const target = importTarget(file, specifier);
      if (!target) {
        return all;
      }
      const href = path.posix.relative(
        path.posix.dirname(file),
        `${target}.html`,
      );
      return `${before}<a class="import" href="${href}" title="${target}">${quote}${specifier}${quote}</a>`;
    },
  );
}

// The built example page a source belongs to, if any
function examplePageOf(file: string) {
  const match = file.match(/^examples\/(.+)\/[^/]+$/);
  if (!match) {
    return undefined;
  }
  for (let dir = match[1]; dir && dir !== "."; dir = path.posix.dirname(dir)) {
    const page = `examples/${dir}/index.html`;
    if (isFile(path.join(SITE, page))) {
      return page;
    }
  }
  return undefined;
}

function sourcePage(file: string, text: string) {
  const dir = path.posix.dirname(file);
  const to = (target: string) =>
    path.posix.relative(dir, target) || path.posix.basename(target);
  const lines = text.replace(/\n$/, "").split("\n");
  const outline = outlineOf(file, lines);
  const example = examplePageOf(file);

  // Folders open down to this file
  const render = (node: Folder, prefix: string): string =>
    [...node.folders.values()]
      .map((folder) => {
        const full = prefix ? `${prefix}/${folder.name}` : folder.name;
        const open = `${file}`.startsWith(`${full}/`);
        return `<details${open ? " open" : ""}><summary>${folder.name}</summary>${render(folder, full)}${folder.files
          .map(
            (other) =>
              `<a href="${to(`${other}.html`)}"${other === file ? ' class="on"' : ""}>${path.posix.basename(other)}</a>`,
          )
          .join("")}</details>`;
      })
      .join("");
  const nav = render(tree, "");
  const links = [
    `<a href="${to(file)}">raw</a>`,
    example ? `<a href="${to(example)}">open the example</a>` : "",
    `<a href="${to("examples/index.html")}">all examples</a>`,
    `<a href="${to("index.html")}">site home</a>`,
  ]
    .filter(Boolean)
    .join(" · ");
  const gutter = lines
    .map((_, i) => `<a id="L${i + 1}" href="#L${i + 1}">${i + 1}</a>`)
    .join("\n");
  const code = lines
    .map((line) =>
      CODE.test(file) ? linkImports(file, escapeHtml(line)) : escapeHtml(line),
    )
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${path.posix.basename(file)} · Radix sources</title>
${ICON}
<link rel="stylesheet" href="${to(`${DOCS}/site.css`)}">
<style>
  /* Two columns, the code taking the rest of the window (the docs' grid
     stops at 1440px and adds a contents column from 1180px) */
  .ref { max-width: none; grid-template-columns: 260px minmax(0, 1fr); gap: 28px; }
  @media (max-width: 760px) { .ref { grid-template-columns: minmax(0, 1fr); } }
  .ref-side input { width: 100%; box-sizing: border-box; margin-bottom: 10px; padding: 6px 10px; background: var(--panel); color: var(--text); border: 1px solid var(--line); border-radius: 8px; font: 13px var(--mono); }
  .ref-side summary { cursor: pointer; color: var(--faint); font: 12px/1.8 var(--mono); white-space: nowrap; }
  .ref-side details details { margin-left: 12px; }
  .ref-side details a { padding-left: 18px; font-family: var(--mono); font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .doc .path, .doc .outline { color: var(--faint); font: 13px var(--mono); margin: -10px 0 18px; }
  .doc .outline { margin-top: -12px; line-height: 1.9; }
  .doc .outline a { margin-right: 14px; white-space: nowrap; }
  .code { display: flex; background: #0f131b; border: 1px solid var(--line); border-radius: 10px; overflow-x: auto; }
  .code pre { margin: 0; border: 0; border-radius: 0; background: none; overflow: visible; }
  .code .gutter { text-align: right; user-select: none; border-right: 1px solid var(--line); padding-right: 12px; }
  .gutter a { color: var(--faint); text-decoration: none; }
  .gutter a:target { color: var(--yellow); }
  .code a.import { color: inherit; text-decoration: none; border-radius: 3px; }
  .code a.import:hover { text-decoration: underline; background: #ffffff10; }
</style>
</head>
<!-- Generated from ${file} by scripts/build-site.ts -->
<body data-root="${dir === DOCS ? "" : `${to(DOCS)}/`}" data-page="" data-section="source">
<div class="ref">
<nav class="ref-side">
<input type="search" placeholder="Filter files" aria-label="Filter files">
${nav}
</nav>
<main class="doc">
<h1>${path.posix.basename(file)}</h1>
<p class="path">${file} · ${links}</p>
${outline.length ? `<p class="outline">${file.endsWith(".md") ? "Headings" : "Exports"}: ${outline.map(([line, label]) => `<a href="#L${line}">${escapeHtml(label)}</a>`).join("")}</p>` : ""}
<div class="code"><pre class="gutter">${gutter}</pre><pre${CODE.test(file) ? ' class="lang-ts"' : ""}><code>${code}</code></pre></div>
</main>
</div>
<script src="${to(`${DOCS}/site.js`)}"></script>
<script>
  // The filter shows the files whose path matches and opens their folders
  const filter = document.querySelector(".ref-side input");
  const files = [...document.querySelectorAll(".ref-side a")];
  const folders = [...document.querySelectorAll(".ref-side details")];
  const initial = folders.map((folder) => folder.open);
  filter.addEventListener("input", () => {
    const text = filter.value.trim().toLowerCase();
    files.forEach((a) => (a.hidden = Boolean(text) && !a.getAttribute("href").toLowerCase().includes(text)));
    folders.forEach((folder, i) => {
      const shown = folder.querySelector("a:not([hidden])") !== null;
      folder.hidden = !shown;
      folder.open = text ? shown : initial[i];
    });
  });
</script>
</body>
</html>
`;
}

for (const file of sources) {
  await writeFile(
    path.join(SITE, `${file}.html`),
    sourcePage(file, await readFile(path.join(root, file), "utf8")),
  );
}

// In the site's copies, links to sources open their pages, and links to the built examples go to examples/

const sitePages = (await listFiles(SITE)).filter(
  (file) =>
    file.endsWith(".html") &&
    !file.includes(`${path.sep}node_modules${path.sep}`),
);
for (const page of sitePages.filter((file) =>
  posix(path.relative(SITE, file)).startsWith(`${DOCS}/`),
)) {
  const html = await readFile(page, "utf8");
  const linked = html.replace(
    /\bhref="([^"#?]+)([^"]*)"/g,
    (all, link, rest) => {
      if (/^[a-z]+:/i.test(link)) {
        return all;
      }
      const target = posix(
        path.relative(SITE, path.resolve(path.dirname(page), link)),
      );
      if (sources.has(target)) {
        return `href="${link}.html${rest}"`;
      }
      if (target !== sitePath(target)) {
        const moved = path.join(SITE, sitePath(target));
        return `href="${posix(path.relative(path.dirname(page), moved))}${rest}"`;
      }
      return all;
    },
  );
  await writeFile(page, linked);
}

// The docs' logo links the site's landing page, one folder up, not the docs index, and Source the highlighted sources, not GitHub
const siteJs = path.join(SITE, DOCS, "site.js");
let siteJsText = await readFile(siteJs, "utf8");
for (const [from, to] of [
  [
    '<a class="brand" href="${root}index.html">',
    '<a class="brand" href="${root}../index.html" title="Radix: the repo, getting started, examples, docs and sources">',
  ],
  [
    'const SOURCE = "https://github.com/sparkjsdev/radix/tree/main/src";',
    'const SOURCE = "../src/index.ts.html";',
  ],
  ['"../build/examples/index.html"', '"../examples/index.html"'],
]) {
  if (!siteJsText.includes(from)) {
    throw new Error(`${DOCS}/site.js: no ${from} to rewrite for the site`);
  }
  siteJsText = siteJsText.replace(from, to);
}
await writeFile(siteJs, siteJsText);

// The Spark list's "Radix source" links go to the .ts's source page, not the built JS
const sparkIndex = path.join(SITE, "examples/spark/index.html");
const built = 'href="./${example.name}/main.js">Radix source</a>';
const sparkHtml = await readFile(sparkIndex, "utf8");
if (!sparkHtml.includes(built)) {
  throw new Error(
    `examples/spark/index.html: no ${built} to point at the source pages`,
  );
}
await writeFile(
  sparkIndex,
  sparkHtml.replace(
    built,
    'href="./${example.name}/main.ts.html">Radix source</a>',
  ),
);

// Doom's and Quake's data from GCS, or from --data
const dataLine = /^export const DATA_ROOT =[^;]*;/m;
for (const page of ["doom", "quake"]) {
  const dataJs = path.join(SITE, `examples/${page}/data.js`);
  const dataJsText = await readFile(dataJs, "utf8");
  if (!dataLine.test(dataJsText)) {
    throw new Error(
      `examples/${page}/data.js: no DATA_ROOT line to point at the hosted data`,
    );
  }
  await writeFile(
    dataJs,
    dataJsText.replace(
      dataLine,
      `export const DATA_ROOT = ${JSON.stringify(DATA_URL)};`,
    ),
  );
}

const commit = git("rev-parse", "--short", "HEAD");

// The README's Getting Started section as HTML (subheadings, paragraphs,
// fenced code, inline code, bold and links)
function gettingStarted() {
  const readme = readFileSync(path.join(root, "README.md"), "utf8");
  const section = readme.match(/^## Getting Started\n([\s\S]*?)(?=^## )/m);
  if (!section) {
    throw new Error(
      "README.md: no Getting Started section for the landing page",
    );
  }
  const inline = (text: string) =>
    escapeHtml(text)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');

  const blocks: string[] = [];
  for (const block of section[1].trim().split(/\n{2,}(?=[^\n])/)) {
    // A fence holding blank lines was split: join it back up
    const last = blocks.at(-1);
    if (last && (last.match(/^```/gm) ?? []).length % 2 === 1) {
      blocks[blocks.length - 1] = `${last}\n\n${block}`;
    } else {
      blocks.push(block);
    }
  }

  return blocks
    .map((block) => {
      const fence = block.match(/^```(\w*)\n([\s\S]*?)\n```$/);
      if (fence) {
        return `<pre${fence[1] ? ` class="lang-${fence[1]}"` : ""}><code>${escapeHtml(fence[2])}</code></pre>`;
      }
      const heading = block.match(/^(#{3,6}) (.+)$/);
      if (heading) {
        return `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`;
      }
      return `<p>${inline(block.replace(/\n/g, " "))}</p>`;
    })
    .join("\n");
}

await writeFile(
  path.join(SITE, "index.html"),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Radix (@sparkjsdev/radix): examples, docs and sources</title>
${ICON}
<link rel="stylesheet" href="${DOCS}/site.css">
<style>
  .home { max-width: 880px; margin: 0 auto; padding: 40px 24px 80px; }
  .home .meta { color: var(--faint); font: 13px var(--mono); }
</style>
</head>
<!-- Generated by scripts/build-site.ts -->
<body data-root="${DOCS}/" data-page="" data-section="">
<main class="doc home">
<h1>Radix</h1>
<p>3D Gaussian splats in typed-array tables on the CPU and GPU, drawn by three.js's <code>WebGPURenderer</code> on WebGPU or its WebGL2 backend. This site has the example pages, the documentation and the sources.</p>

<h2>The code</h2>
<p>The repository is <a href="${REPO}">${REPO.replace(/^https:\/\//, "")}</a>; the library (npm package <code>@sparkjsdev/radix</code>) lives in <code>src/</code> and its add-ons in <code>addons/</code>.</p>
<p class="meta">Built from ${commit || "a working copy"} on ${new Date().toISOString().slice(0, 10)}</p>

<h2>Getting started</h2>
${gettingStarted()}

<h2>Develop</h2>
<pre class="lang-sh"><code>git clone ${REPO}.git
cd radix
npm install
npm run build   # dist/, the example pages and the benchmark page
npm start       # http://localhost:8000</code></pre>
<p>Then open:</p>
<ul>
  <li>Examples and Spark ports: <code>http://localhost:8000/build/examples/</code></li>
  <li>Docs: <code>http://localhost:8000/docs/</code></li>
</ul>
<p>To build and preview this site:</p>
<pre class="lang-sh"><code>npm run build:site   # into build/site/
npm run preview      # http://localhost:8002/</code></pre>

<h2>On this site</h2>
<div class="next-cards">
  <a href="examples/index.html"><b>Examples</b><span>The example pages (splat viewer, scenes, WebXR, games, fractals) and the ports of the SparkJS examples.</span></a>
  <a href="examples/spark/index.html"><b>Spark ports</b><span>Every SparkJS 2.3.1 example: ported, partial or blocked, and why.</span></a>
  <a href="${DOCS}/index.html"><b>Documentation</b><span>How Radix works, the API reference, recipes, and the comparison with SparkJS.</span></a>
  <a href="src/index.ts.html"><b>Sources</b><span>The library, add-on and example sources, highlighted, with a file tree.</span></a>
</div>
</main>
<script src="${DOCS}/site.js"></script>
</body>
</html>
`,
);

// The single-file builds are not checked: their inline code holds no links
const single = (page: string) =>
  /^examples\/([^/]+)\/\1\.html$/.test(posix(path.relative(SITE, page)));

const broken = [];
for (const page of (await listFiles(SITE)).filter(
  (file) =>
    file.endsWith(".html") &&
    !file.includes(`${path.sep}node_modules${path.sep}`) &&
    !single(file),
)) {
  const html = await readFile(page, "utf8");
  const at = (link: string) =>
    path.resolve(path.dirname(page), decodeURIComponent(link));
  // Links name files (a bucket serves no folder's index.html); the source
  // pages' import links sit in their code
  const imports = [...html.matchAll(/<a class="import" href="([^"]+)"/g)].map(
    (match) => match[1],
  );
  for (const link of [...linksOf(html), ...imports]) {
    if (link.endsWith("/") || !isFile(at(link))) {
      broken.push(`${posix(path.relative(SITE, page))} -> ${link}`);
    }
  }
  for (const address of importMapOf(html)) {
    if (
      !(address.endsWith("/")
        ? existsSync(at(address)) && statSync(at(address)).isDirectory()
        : isFile(at(address)))
    ) {
      broken.push(
        `${posix(path.relative(SITE, page))} -> ${address} (import map)`,
      );
    }
  }
}

let bytes = 0;
for (const file of await listFiles(SITE)) {
  bytes += (await stat(file)).size;
}
console.log(
  `Built build/site/: ${sources.size} source pages, ${(bytes / 1e6).toFixed(1)} MB`,
);
if (missing.length) {
  console.warn(
    `Docs links to files that do not exist (not copied):\n  ${missing.join("\n  ")}`,
  );
}
if (broken.length) {
  console.error(`Broken links in the site:\n  ${broken.join("\n  ")}`);
  process.exit(1);
}
console.log(`Data:    ${DATA_URL}
Preview: npm run preview, then http://localhost:8002/`);
