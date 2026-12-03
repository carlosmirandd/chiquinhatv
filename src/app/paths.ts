/**
 * URLs of the app's own files, valid from any entry page.
 *
 * The site is served from a sub-path on GitHub Pages (/chiquinhatv/) and has a second entry at /kids/ (so the kids
 * area can be tagged as child-directed in Google Search Console). Relative URLs such as "./grade.json" would resolve
 * against /kids/ there, so everything goes through appUrl().
 */
const KIDS_DIR = /\/kids\/(?:index\.html)?$/;

/** Directory of the app root, e.g. "https://user.github.io/chiquinhatv/". */
export function appRoot(href: string = location.href): string {
  const url = new URL(href);
  url.search = '';
  url.hash = '';
  let path = url.pathname.replace(/[^/]*$/, '');
  if (KIDS_DIR.test(url.pathname) || path.endsWith('/kids/')) path = path.replace(/kids\/$/, '');
  url.pathname = path;
  return url.href;
}

/** Absolute URL of a file shipped with the app (relative to the app root, no leading slash). */
export function appUrl(path: string, href?: string): string {
  return new URL(path.replace(/^\.?\//, ''), appRoot(href)).href;
}

/** True when the page was opened through the /kids/ entry. */
export function isKidsEntry(href: string = location.href): boolean {
  return /\/kids\/(?:index\.html)?$/.test(new URL(href).pathname);
}
