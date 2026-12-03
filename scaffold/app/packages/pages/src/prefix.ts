/** Raised when a mount prefix is not a path such as `/app`. */
export class InvalidPrefixError extends Error {
  constructor(prefix: string) {
    super(`a mount prefix starts with "/", does not end with "/" and is not just "/": got ${JSON.stringify(prefix)}`);
    this.name = "InvalidPrefixError";
  }
}

/**
 * `href` as it should be linked when the package is mounted under `prefix` (for example `/app`). Only a root-relative
 * link into the package changes: `/` becomes `/app`, `/x?y` becomes `/app/x?y`. A hash link, `mailto:` or other
 * scheme, absolute URL, protocol-relative `//host` link, or a link that already starts with the prefix is returned as it is.
 * A route of the package that itself begins with the prefix (a package route `/app/x` mounted at `/app`) is therefore
 * not prefixed again, so name package routes so that they do not.
 */
export function withPrefix(prefix: string, href: string): string {
  if (!/^\/[^?#]*[^/?#]$/.test(prefix)) throw new InvalidPrefixError(prefix);
  if (!href.startsWith("/") || href.startsWith("//")) return href;
  if (href.startsWith(prefix) && /^(?:[/?#]|$)/.test(href.slice(prefix.length))) return href;
  return prefix + (/^\/(?:[?#]|$)/.test(href) ? href.slice(1) : href);
}
