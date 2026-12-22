import { basename, dirname, resolve } from "node:path";

export async function canonicalPath(
  realpath: (path: string) => Promise<string>,
  path: string,
): Promise<string> {
  const missing: string[] = [];
  let current = path;
  while (true) {
    try {
      return resolve(await realpath(current), ...missing);
    } catch {
      const parent = dirname(current);
      if (parent === current) {
        return path;
      }
      missing.unshift(basename(current));
      current = parent;
    }
  }
}
