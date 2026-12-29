import { posix } from 'node:path';

/** Removes code, where links, imports and placeholders are only examples. */
export function withoutCode(markdown: string): string {
  return markdown
    .replace(/^(`{3,}|~{3,}).*\n[\s\S]*?^\1.*$/gm, '')
    .replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, '');
}

/** Files that Claude Code would import: `@path` at the start of a word. */
export function imports(markdown: string): string[] {
  return [...withoutCode(markdown).matchAll(/(?<=^|\s)@(\S+)/gm)].map(
    (match) => match[1] ?? '',
  );
}

/** Relative link targets of `file` that are neither a listed file nor a folder with one. */
export function brokenLinks(
  file: string,
  markdown: string,
  files: ReadonlySet<string>,
): string[] {
  return [...withoutCode(markdown).matchAll(/\]\(([^)\s]+)\)/g)]
    .map((match) => match[1] ?? '')
    .filter((target) => !/^(?:[a-z][a-z\d+.-]*:|#)/i.test(target))
    .filter((target) => {
      const path = decodeURI(target.replace(/#.*$/, ''));
      const resolved = posix.join(posix.dirname(file), path).replace(/\/$/, '');
      return !(
        files.has(resolved) ||
        [...files].some((name) => name.startsWith(`${resolved}/`))
      );
    });
}
