import { readFileSync, readdirSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { TextDecoder } from "node:util";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const extensions = new Set([".ts", ".tsx", ".js", ".mjs", ".css"]);
const decoder = new TextDecoder("utf-8", { fatal: true });
let scanned = 0;
let violations = 0;

function report(path, line, reason) {
  console.error(`${relative(root, path).replaceAll("\\", "/")}:${line}: ${reason}`);
  violations += 1;
}

function scan(path) {
  scanned += 1;
  let text;
  try {
    text = decoder.decode(readFileSync(path));
  } catch {
    report(path, 1, "Cannot read source as valid UTF-8");
    return;
  }
  const lineAt = (offset) => text.slice(0, offset).split("\n").length;
  for (const match of text.matchAll(/^(?:<{7}(?:\s|$)|={7}(?:\s|$)|>{7}(?:\s|$)|\|{7}(?:\s|$))/gm)) {
    report(path, lineAt(match.index), "Unresolved Git conflict marker");
  }
  if (path.endsWith(".css")) return;

  // Lightweight guardrails, not a JavaScript parser. Keep offsets when masking comments and strings.
  const mask = (value) => value.replace(/[^\r\n]/g, " ");
  const withoutComments = text.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    (token) => token.startsWith("/") ? mask(token) : token);
  const code = withoutComments.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/g, mask);
  for (const match of code.matchAll(/(?:^|[;{}:\n)]|=>)\s*(debugger)\b(?=\s*(?:;|\r?\n|}|$))/g)) {
    report(path, lineAt(match.index + match[0].lastIndexOf("debugger")), "Remove the debugger statement");
  }
  // A boundary in the same component cannot protect a hook evaluated before rendering it.
  // Use client-side URL parsing for static routes rather than assuming an ancestor provides Suspense.
  for (const match of code.matchAll(/\buseSearchParams\s*\(/g)) {
    report(path, lineAt(match.index), "Use client-side URL parsing in an effect instead of useSearchParams on static web routes");
  }
  for (const match of withoutComments.matchAll(/\bNEXT_PUBLIC_[A-Z0-9_]*(?:API_KEY|SECRET|PASSWORD|TOKEN)[A-Z0-9_]*\b/g)) {
    report(path, lineAt(match.index), "Potentially sensitive environment variables must not use the public prefix");
  }
}

function walk(path) {
  for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) walk(child);
    else if (entry.isFile() && extensions.has(extname(entry.name))) scan(child);
  }
}

for (const name of ["app", "components", "lib"]) walk(join(root, "apps", "web", name));
if (violations) process.exitCode = 1;
else console.log(`Web lint passed (${scanned} source files).`);
