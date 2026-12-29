import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export function snapshotFixture(
  root: string,
  relocate?: (
    root: string,
    suffix: string,
    bytes: Buffer,
  ) => string | undefined,
) {
  const from = Buffer.from(root);
  const restore: ((dir: string, to: Buffer) => void)[] = [];
  const mask = process.umask();
  function capture(parent: string) {
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      const path = join(parent, entry.name);
      const suffix = path.slice(root.length);
      if (entry.isSymbolicLink()) {
        const link = readlinkSync(path);
        if (relocate && link.includes(root))
          throw new Error(`symlink into template: ${path}`);
        restore.push((dir) => symlinkSync(link, dir + suffix));
        continue;
      }
      const mode = statSync(path).mode & 0o777;
      if (entry.isDirectory()) {
        restore.push((dir) => {
          mkdirSync(dir + suffix, { mode });
          if (mode & mask) chmodSync(dir + suffix, mode);
        });
        capture(path);
        continue;
      }
      if (!entry.isFile())
        throw new Error(`unsupported fixture entry: ${path}`);
      const bytes = readFileSync(path);
      const replace = relocate && bytes.includes(from);
      restore.push((dir, to) => {
        const result = replace ? Buffer.from(bytes) : bytes;
        if (replace) {
          for (
            let i = bytes.indexOf(from);
            i >= 0;
            i = bytes.indexOf(from, i + from.length)
          )
            to.copy(result, i);
        }
        writeFileSync(dir + suffix, relocate?.(dir, suffix, result) ?? result, {
          mode,
        });
        if (mode & mask) chmodSync(dir + suffix, mode);
      });
    }
  }
  capture(root);
  return (dir: string) => {
    const to = Buffer.from(dir);
    if (relocate && from.length !== to.length)
      throw new Error("fixture root byte length changed");
    for (const write of restore) write(dir, to);
  };
}
