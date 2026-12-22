// Converts each docs/<name>.md to docs/ref/<name>.html, with working links when read from disk
//
//   npm run docs [-- options]
//   --check   fail on a broken link or anchor, a library export on no .md page, or an add-on
//             export missing from its page's export index (npm run test:docs)
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import GithubSlugger from "github-slugger";
import {
  Marked,
  Parser,
  TextRenderer,
  marked,
  type MarkedToken,
  type Token,
} from "marked";

const ROOT = resolve(import.meta.dirname, "..");
const SRC = join(ROOT, "src");
const DOCS = join(ROOT, "docs");
const REF = join(DOCS, "ref");
const CHECK = parseArgs({
  options: { check: { type: "boolean", default: false } },
}).values.check;
const ICON = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cellipse cx='6' cy='8' rx='5' ry='3' fill='%23f472b6' transform='rotate(-30 6 8)'/%3E%3Cellipse cx='10' cy='8' rx='5' ry='3' fill='%232dd4bf' fill-opacity='.8' transform='rotate(30 10 8)'/%3E%3C/svg%3E`;

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const toPosix = (p: string) => p.split("\\").join("/");
const isExternal = (url: string) =>
  /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//");
const plainText = (tokens: Token[]) =>
  new Parser({}).parseInline(tokens, new TextRenderer());
const titleAttr = (title?: string | null) =>
  title ? ` title="${escapeHtml(title)}"` : "";
const allTokens = (tokens: Token[]) => {
  const all: MarkedToken[] = [];
  void marked.walkTokens(tokens, (t) => {
    all.push(t as MarkedToken);
  });
  return all;
};

interface Heading {
  level: number;
  id: string;
  text: string;
}

const mdNames = readdirSync(DOCS)
  .filter((f) => f.endsWith(".md"))
  .map((f) => f.slice(0, -3))
  .sort();
const sources = new Map(
  mdNames.map((name) => [
    name,
    marked.lexer(readFileSync(join(DOCS, `${name}.md`), "utf8")),
  ]),
);

// The sidebar: overview.md's "Pages" section, its h3 headings as groups and
// the first .md link of each list item as a page; every other page after them
function sidebarGroups() {
  const groups: { title: string; pages: string[] }[] = [];
  let inPages = false;
  for (const t of allTokens(sources.get("overview") ?? [])) {
    if (t.type === "heading" && t.depth === 2)
      inPages = /^pages\b/i.test(plainText(t.tokens));
    else if (inPages && t.type === "heading" && t.depth === 3)
      groups.push({ title: plainText(t.tokens), pages: [] });
    else if (inPages && t.type === "list_item") {
      const page = allTokens(t.tokens)
        .map(
          (x) => x.type === "link" && /^([\w-]+)\.md(?:#|$)/.exec(x.href)?.[1],
        )
        .find((p) => p && sources.has(p));
      if (!page) continue;
      if (groups.length === 0) groups.push({ title: "Pages", pages: [] });
      const g = groups.at(-1)!;
      if (!groups.some((x) => x.pages.includes(page))) g.pages.push(page);
    }
  }
  const listed = new Set(groups.flatMap((g) => g.pages));
  if (sources.has("overview") && !listed.has("overview")) {
    if (groups.length === 0) groups.push({ title: "Pages", pages: [] });
    groups[0].pages.unshift("overview");
    listed.add("overview");
  }
  const rest = mdNames.filter((n) => !listed.has(n));
  if (rest.length) groups.push({ title: "More", pages: rest });
  return groups;
}

// Ignored files, such as splats/, exist in some checkouts only, so ref/ never links them
function gitIgnored(file: string) {
  try {
    execFileSync("git", ["check-ignore", "-q", file], { cwd: ROOT });
    return true;
  } catch {
    return false;
  }
}

// The path from ref/ to a repo or src/ file named in inline code
function codeLink(text: string) {
  if (!/^[\w.-]+(\/[\w.-]+)+$/.test(text) || !/\.\w+$/.test(text))
    return undefined;
  for (const base of [ROOT, SRC]) {
    const file = join(base, text);
    if (existsSync(file) && statSync(file).isFile() && !gitIgnored(file))
      return toPosix(relative(REF, file));
  }
  return undefined;
}

// A .md page's link rewritten for ref/: pages to their .html, the rest relative to ref/
function hrefFor(url: string) {
  if (isExternal(url) || url.startsWith("#")) return url;
  const [path, hash] = url.split(/(?=#)/);
  const target = resolve(DOCS, path);
  if (
    path.endsWith(".md") &&
    dirname(target) === DOCS &&
    sources.has(basename(target, ".md"))
  )
    return `${basename(target, ".md")}.html${hash ?? ""}`;
  return toPosix(relative(REF, target)) + (hash ?? "");
}

function render(name: string) {
  const slugger = new GithubSlugger();
  const headings: Heading[] = [];
  const body = new Marked({
    renderer: {
      heading({ tokens, depth }) {
        const text = plainText(tokens);
        const id = slugger.slug(text);
        headings.push({ level: depth, id, text });
        return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}<a class="anchor" href="#${id}">#</a></h${depth}>\n`;
      },
      // site.js highlights it in the browser, by its lang- class
      code: ({ text, lang }) =>
        `<pre${lang ? ` class="lang-${escapeHtml(lang)}"` : ""}><code>${escapeHtml(text)}</code></pre>\n`,
      codespan({ text }) {
        const code = `<code>${escapeHtml(text)}</code>`;
        const link = codeLink(text);
        return link ? `<a href="${escapeHtml(link)}">${code}</a>` : code;
      },
      // A style, since site.css's text-align overrides an align attribute
      tablecell({ tokens, header, align }) {
        const tag = header ? "th" : "td";
        const style = align ? ` style="text-align: ${align}"` : "";
        return `<${tag}${style}>${this.parser.parseInline(tokens)}</${tag}>\n`;
      },
      link({ href, title, tokens }) {
        return `<a href="${escapeHtml(hrefFor(href))}"${titleAttr(title)}>${this.parser.parseInline(tokens)}</a>`;
      },
      image: ({ href, title, text }) =>
        `<img src="${escapeHtml(hrefFor(href))}" alt="${escapeHtml(text)}"${titleAttr(title)}>`,
    },
  }).parser(sources.get(name)!);
  const h1 = headings.find((h) => h.level === 1);
  return { body, headings, title: h1 ? h1.text : name };
}

const pages = new Map(mdNames.map((name) => [name, render(name)]));
const groups = sidebarGroups();
const order = groups.flatMap((g) => g.pages);
const shortTitle = (name: string) => {
  const t = pages.get(name)!.title.replace(/^Radix:?\s*/i, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

// A link whose text is its target's file name, [views.md](views.md), shows the page's title
const titledLinks = (html: string) =>
  html.replace(
    /<a href="([\w-]+)\.html(#[^"]*)?">([\w-]+)\.md(#[^<]*)?<\/a>/g,
    (link, href, hash, text) =>
      href === text && pages.has(href)
        ? `<a href="${href}.html${hash ?? ""}">${escapeHtml(shortTitle(href))}</a>`
        : link,
  );

function pageHtml(name: string) {
  const { headings, title } = pages.get(name)!;
  const body = titledLinks(pages.get(name)!.body);
  const side = groups
    .map(
      (g) =>
        `<h4>${escapeHtml(g.title)}</h4>` +
        g.pages
          .map(
            (p) =>
              `<a href="${p}.html"${p === name ? ` class="on"` : ""}>${escapeHtml(shortTitle(p))}</a>`,
          )
          .join(""),
    )
    .join("\n");
  const toc = headings
    .filter((h) => h.level === 2 || h.level === 3)
    .map(
      (h) =>
        `<a class="h${h.level}" href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a>`,
    )
    .join("\n");
  const k = order.indexOf(name);
  const prev = k > 0 ? order[k - 1] : undefined;
  const next = k >= 0 && k < order.length - 1 ? order[k + 1] : undefined;
  const pager =
    `<div class="pager">${prev ? `<a class="prev" href="${prev}.html"><small>Previous</small>${escapeHtml(shortTitle(prev))}</a>` : "<span></span>"}` +
    `${next ? `<a class="next" href="${next}.html"><small>Next</small>${escapeHtml(shortTitle(next))}</a>` : "<span></span>"}</div>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title.replace(/^Radix:?\s*/i, ""))} · Radix docs</title>
<link rel="icon" href="${ICON}">
<link rel="stylesheet" href="../site.css">
</head>
<!-- Generated from docs/${name}.md by scripts/build-docs.ts; edit the .md -->
<body data-root="../" data-page="ref/${name}.html">
<div class="ref">
<nav class="ref-side">
${side}
</nav>
<main class="doc">
${body}
${pager}
<p class="source">Source: <a href="../${name}.md">docs/${name}.md</a></p>
</main>
<nav class="ref-toc">
<h4>On this page</h4>
${toc}
</nav>
</div>
<script src="../site.js"></script>
</body>
</html>
`;
}

const outputs = new Map(
  mdNames.map((name) => [`${name}.html`, pageHtml(name)]),
);
const problems = [];

mkdirSync(REF, { recursive: true });
for (const file of readdirSync(REF))
  if (file.endsWith(".html") && !outputs.has(file)) rmSync(join(REF, file));
for (const [file, html] of outputs) {
  const path = join(REF, file);
  if (!existsSync(path) || readFileSync(path, "utf8") !== html)
    writeFileSync(path, html);
}

const idsOf = new Map<string, Set<string>>();
function ids(file: string) {
  if (!idsOf.has(file)) {
    let set: Set<string>;
    if (file.startsWith(REF + "/") && outputs.has(basename(file)))
      set = new Set(
        pages.get(basename(file, ".html"))!.headings.map((h) => h.id),
      );
    else if (
      file.endsWith(".md") &&
      dirname(file) === DOCS &&
      pages.has(basename(file, ".md"))
    )
      set = new Set(
        pages.get(basename(file, ".md"))!.headings.map((h) => h.id),
      );
    else if (file.endsWith(".html") && existsSync(file))
      set = new Set(
        [...readFileSync(file, "utf8").matchAll(/\sid="([^"]+)"/g)].map(
          (m) => m[1],
        ),
      );
    else set = new Set();
    idsOf.set(file, set);
  }
  return idsOf.get(file)!;
}

// Links to the built example pages are checked against their sources
const BUILT_EXAMPLES = join(ROOT, "build/examples");
function sourceOf(target: string) {
  return target.startsWith(BUILT_EXAMPLES + "/")
    ? join(ROOT, "examples", relative(BUILT_EXAMPLES, target)).replace(
        /\.js$/,
        ".ts",
      )
    : target;
}

function checkLink(from: string, url: string, base: string) {
  if (!url || isExternal(url) || url.includes("${")) return;
  const [path, hash] = url.startsWith("#") ? ["", url] : url.split(/(?=#)/);
  const target = sourceOf(path ? resolve(base, path) : from);
  const where = toPosix(relative(ROOT, from));
  if (
    path &&
    !existsSync(target) &&
    !(target.startsWith(REF + "/") && outputs.has(basename(target)))
  ) {
    problems.push(`${where}: ${url} does not exist`);
    return;
  }
  if (
    hash &&
    hash.length > 1 &&
    (target.endsWith(".md") || target.endsWith(".html"))
  ) {
    const id = decodeURIComponent(hash.slice(1));
    if (!ids(target).has(id)) problems.push(`${where}: ${url} has no #${id}`);
  }
}

for (const name of mdNames)
  for (const t of allTokens(sources.get(name)!))
    if (t.type === "link" || t.type === "image")
      checkLink(join(DOCS, `${name}.md`), t.href, DOCS);
for (const file of readdirSync(DOCS).filter((f) => f.endsWith(".html"))) {
  const from = join(DOCS, file);
  const html = readFileSync(from, "utf8");
  for (const m of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
    if (m[1].startsWith("#") && !ids(from).has(m[1].slice(1))) continue; // anchors made by the page's script
    checkLink(from, m[1], DOCS);
  }
}

if (CHECK) {
  // Names in inline code, and in the code blocks
  const documented = new Set<string>();
  for (const t of allTokens([...sources.values()].flat()))
    if (t.type === "code" || t.type === "codespan")
      for (const n of t.text.match(/[A-Za-z_$][\w$]*/g) ?? [])
        documented.add(n);
  const exportsOf = (index: string) =>
    [...index.matchAll(/export\s+(type\s+)?\{([^}]*)\}/g)]
      .flatMap((m) =>
        m[2].split(",").map((raw) =>
          raw
            .trim()
            .replace(/^type\s+/, "")
            .split(/\s+as\s+/)
            .pop(),
        ),
      )
      .filter((name): name is string => Boolean(name));
  for (const layer of ["core", "gpu", "wgpu", "worker", "render", "controls"]) {
    for (const name of exportsOf(
      readFileSync(join(SRC, layer, "index.ts"), "utf8"),
    )) {
      if (!documented.has(name))
        problems.push(`${layer}/index.ts: ${name} is on no .md page`);
    }
  }
  // An add-on's exports are the first cells of the tables under "Export index"
  // in one of its pages, docs/<name>.md or docs/<name>-*.md
  const ADDONS = join(ROOT, "addons");
  for (const addon of existsSync(ADDONS)
    ? readdirSync(ADDONS).filter((name) =>
        existsSync(join(ADDONS, name, "index.ts")),
      )
    : []) {
    const listed = new Set<string>();
    let found = false;
    for (const name of mdNames.filter(
      (n) => n === addon || n.startsWith(`${addon}-`),
    )) {
      let inIndex = false;
      for (const t of sources.get(name)! as MarkedToken[]) {
        if (t.type === "heading" && t.depth <= 2) {
          inIndex =
            t.depth === 2 && /^export index\b/i.test(plainText(t.tokens));
          found ||= inIndex;
        } else if (inIndex && t.type === "table") {
          for (const row of t.rows)
            for (const cell of allTokens(row[0].tokens))
              if (cell.type === "codespan") listed.add(cell.text);
        }
      }
    }
    if (!found) {
      problems.push(
        `addons/${addon}: no "Export index" section in docs/${addon}.md or docs/${addon}-*.md`,
      );
      continue;
    }
    for (const entry of ["index.ts", "core/index.ts"].filter((file) =>
      existsSync(join(ADDONS, addon, file)),
    )) {
      for (const name of exportsOf(
        readFileSync(join(ADDONS, addon, entry), "utf8"),
      )) {
        if (!listed.has(name))
          problems.push(
            `addons/${addon}/${entry}: ${name} is not in the add-on's export index`,
          );
      }
    }
  }
}

if (problems.length) {
  console.log(problems.join("\n"));
  console.log(`${problems.length} problem${problems.length === 1 ? "" : "s"}`);
  if (CHECK) process.exit(1);
}
console.log(
  `wrote ${outputs.size} pages to ${toPosix(relative(ROOT, REF))}/${CHECK ? ", links and exports checked" : ""}`,
);
