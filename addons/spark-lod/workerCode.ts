// The worker code's core imports as built, in either quote style, minified or not
const CORE_SPECIFIER = /(["'])@sparkjsdev\/radix\/core\1/g;

// The worker code with its core imports pointed at the library's core module
// for workers, so the add-on's workers carry no second copy of core
export function bindCore(code: string, coreUrl: string): string {
  return code.replace(CORE_SPECIFIER, () => JSON.stringify(coreUrl));
}
