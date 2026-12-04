/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const HOST_SPECIFIC_TERMS = [
  "${CLAUDE_SKILL_DIR}",
  "AskUserQuestion",
  "$ARGUMENTS",
  "dangerouslyDisableSandbox",
  "run_in_background",
];

const ALLOWED_FRONTMATTER_KEYS = ["name", "description"];

function markdownFiles(root: string): string[] {
  const files = ["skills", "rules", "global"].flatMap((top) => {
    const dir = join(root, top);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".md"))
      .map((path) => join(dir, path));
  });
  assert.ok(files.length > 0, `no .md files under skills/, rules/, or global/ in ${root}`);
  return files.sort();
}

function skillFiles(root: string): string[] {
  const dir = join(root, "skills");
  const files = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "SKILL.md")))
        .map((entry) => join(dir, entry.name, "SKILL.md"))
    : [];
  assert.ok(files.length > 0, `no skills/*/SKILL.md in ${root}`);
  return files.sort();
}

function frontmatterViolations(root: string): string[] {
  return skillFiles(root).flatMap((file) => {
    const where = relative(root, file);
    const match = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(file, "utf8"));
    if (match === null) return [`${where}: frontmatter is missing`];
    const keys = (match[1] ?? "")
      .split("\n")
      .map((line) => /^([^\s:#][^:]*):/.exec(line)?.[1])
      .filter((key): key is string => key !== undefined);
    const violations: string[] = [];
    if (keys.join(",") !== ALLOWED_FRONTMATTER_KEYS.join(",")) {
      violations.push(`${where}: frontmatter keys are [${keys.join(", ")}], expected [name, description]`);
    }
    const name = /^name:\s*(.*)$/m.exec(match[1] ?? "")?.[1]?.trim();
    const directory = relative(join(root, "skills"), dirname(file));
    if (name !== directory) {
      violations.push(`${where}: name "${name}" differs from directory "${directory}"`);
    }
    return violations;
  });
}

function hostSpecificTermViolations(root: string): string[] {
  return markdownFiles(root).flatMap((file) => {
    const text = readFileSync(file, "utf8");
    return HOST_SPECIFIC_TERMS.filter((term) => text.includes(term)).map(
      (term) => `${relative(root, file)}: contains ${term}`,
    );
  });
}

function brokenLinkViolations(root: string): string[] {
  return markdownFiles(root).flatMap((file) => {
    const text = readFileSync(file, "utf8");
    return [...text.matchAll(/\]\(([^)\s]+)\)/g)]
      .map((match) => match[1] ?? "")
      .filter((target) => !/^(https?:\/\/|#)/.test(target))
      .filter((target) => !existsSync(join(dirname(file), target.split("#")[0] ?? "")))
      .map((target) => `${relative(root, file)}: link target ${target} does not exist`);
  });
}

function withTempRepo(files: Record<string, string>, run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "skill-conventions-"));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const CLEAN_SKILL = "---\nname: sample\ndescription: A sample skill.\n---\n\n# sample\n";

test("every SKILL.md frontmatter holds only name and description, and name equals its directory", () => {
  assert.deepEqual(frontmatterViolations(REPO_ROOT), []);
});

test("no skill or rule document contains a host-specific term", () => {
  assert.deepEqual(hostSpecificTermViolations(REPO_ROOT), []);
});

test("every relative link in skill and rule documents points to an existing file", () => {
  assert.deepEqual(brokenLinkViolations(REPO_ROOT), []);
});

test("frontmatter check accepts a skill with only name and description matching its directory", () => {
  withTempRepo({ "skills/sample/SKILL.md": CLEAN_SKILL }, (root) => {
    assert.deepEqual(frontmatterViolations(root), []);
  });
});

test("frontmatter check reports an extra key", () => {
  withTempRepo(
    { "skills/sample/SKILL.md": "---\nname: sample\ndescription: A sample skill.\nallowed-tools: Read\n---\n" },
    (root) => {
      assert.equal(frontmatterViolations(root).length, 1);
    },
  );
});

test("frontmatter check reports a missing description", () => {
  withTempRepo({ "skills/sample/SKILL.md": "---\nname: sample\n---\n" }, (root) => {
    assert.equal(frontmatterViolations(root).length, 1);
  });
});

test("frontmatter check reports a name that differs from the directory", () => {
  withTempRepo(
    { "skills/sample/SKILL.md": "---\nname: other\ndescription: A sample skill.\n---\n" },
    (root) => {
      assert.equal(frontmatterViolations(root).length, 1);
    },
  );
});

test("frontmatter check reports a SKILL.md without frontmatter", () => {
  withTempRepo({ "skills/sample/SKILL.md": "# sample\n" }, (root) => {
    assert.equal(frontmatterViolations(root).length, 1);
  });
});

test("frontmatter check fails when no SKILL.md exists", () => {
  withTempRepo({ "rules/a.md": "# a\n" }, (root) => {
    assert.throws(() => frontmatterViolations(root), /no skills\/\*\/SKILL\.md/);
  });
});

test("term check reports each host-specific term in skills, rules, and global", () => {
  const documents = [
    "Read `${CLAUDE_SKILL_DIR}/references/a.md`.",
    "Ask with AskUserQuestion.",
    "`$ARGUMENTS` is the request.",
    "Pass dangerouslyDisableSandbox.",
    "Set run_in_background.",
  ];
  for (const [index, body] of documents.entries()) {
    for (const path of ["skills/sample/references/a.md", "rules/conventions/a.md", "global/AGENTS.md"]) {
      withTempRepo({ [path]: `# a\n\n${body}\n` }, (root) => {
        assert.equal(hostSpecificTermViolations(root).length, 1, `document ${index} at ${path}`);
      });
    }
  }
});

test("term check accepts a document without host-specific terms", () => {
  withTempRepo({ "skills/sample/SKILL.md": `${CLEAN_SKILL}\nAsk the user what to build.\n` }, (root) => {
    assert.deepEqual(hostSpecificTermViolations(root), []);
  });
});

test("term check fails when no markdown file exists", () => {
  withTempRepo({ "skills/sample/run.ts": "" }, (root) => {
    assert.throws(() => hostSpecificTermViolations(root), /no \.md files/);
  });
});

test("link check reports a relative link whose target is missing", () => {
  withTempRepo(
    {
      "skills/sample/SKILL.md": `${CLEAN_SKILL}\nSee [missing.md](references/missing.md).\n`,
      "rules/conventions/a.md": "See [b.md](../development/b.md#section).\n",
    },
    (root) => {
      assert.equal(brokenLinkViolations(root).length, 2);
    },
  );
});

test("link check accepts existing relative targets and skips web and anchor links", () => {
  withTempRepo(
    {
      "skills/sample/SKILL.md": `${CLEAN_SKILL}\nSee [a.md](references/a.md), [rule](../../rules/b.md#x), [web](https://example.com/x), [http](http://example.com/y), and [top](#sample).\n`,
      "skills/sample/references/a.md": "# a\n",
      "rules/b.md": "# b\n",
    },
    (root) => {
      assert.deepEqual(brokenLinkViolations(root), []);
    },
  );
});

test("link check fails when no markdown file exists", () => {
  withTempRepo({}, (root) => {
    assert.throws(() => brokenLinkViolations(root), /no \.md files/);
  });
});
