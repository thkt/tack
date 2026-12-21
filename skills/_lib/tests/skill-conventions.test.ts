/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { closingFenceOf } from "../issue.ts";

const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

const HOST_SPECIFIC_TERMS = [
  "${CLAUDE_SKILL_DIR}",
  "AskUserQuestion",
  "$ARGUMENTS",
  "dangerouslyDisableSandbox",
  "run_in_background",
];

const ALLOWED_FRONTMATTER_KEYS = ["name", "description"];

function markdownFiles(root: string): string[] {
  const files = ["skills", "global"].flatMap((top) => {
    const dir = join(root, top);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".md"))
      .map((path) => join(dir, path));
  });
  assert.ok(
    files.length > 0,
    `no .md files under skills/ or global/ in ${root}`,
  );
  return files.sort();
}

function skillFiles(root: string): string[] {
  const dir = join(root, "skills");
  const files = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() &&
            existsSync(join(dir, entry.name, "SKILL.md")),
        )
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
      violations.push(
        `${where}: frontmatter keys are [${keys.join(", ")}], expected [name, description]`,
      );
    }
    const name = /^name:\s*(.*)$/m.exec(match[1] ?? "")?.[1]?.trim();
    const directory = relative(join(root, "skills"), dirname(file));
    if (name !== directory) {
      violations.push(
        `${where}: name "${name}" differs from directory "${directory}"`,
      );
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
    return Array.from(
      text.matchAll(/\]\(([^)\s]+)\)/g),
      (match) => match[1] ?? "",
    )
      .filter(
        (target) =>
          !/^(https?:\/\/|#)/.test(target) &&
          !existsSync(join(dirname(file), target.split("#", 1)[0] ?? "")),
      )
      .map(
        (target) =>
          `${relative(root, file)}: link target ${target} does not exist`,
      );
  });
}

function lineLimitViolations(root: string): string[] {
  return markdownFiles(root)
    .filter((file) => file.startsWith(join(root, "skills")))
    .flatMap((file) => {
      const lines = readFileSync(file, "utf8")
        .replace(/^---\n[\s\S]*?\n---\n/, "")
        .trim()
        .split("\n").length;
      return lines > 100 ? [`${relative(root, file)}: ${lines} lines`] : [];
    });
}

function boldViolations(root: string): string[] {
  const readme = join(root, "README.md");
  return [
    ...markdownFiles(root),
    ...(existsSync(readme) ? [readme] : []),
  ].flatMap((file) => {
    let close: RegExp | null = null;
    return readFileSync(file, "utf8")
      .split(/\r\n?|\n/)
      .flatMap((raw, index) => {
        if (close) {
          if (close.test(raw)) close = null;
          return [];
        }
        close = closingFenceOf(raw);
        if (close) return [];
        return /\*\*[^*]+\*\*/.test(raw.replace(/`[^`]*`/g, ""))
          ? [`${relative(root, file)}:${index + 1}: contains bold`]
          : [];
      });
  });
}

function withTempRepo(
  files: Record<string, string>,
  run: (root: string) => void,
): void {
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

const CLEAN_SKILL =
  "---\nname: sample\ndescription: A sample skill.\n---\n\n# sample\n";

test("every SKILL.md frontmatter holds only name and description, and name equals its directory", () => {
  assert.deepEqual(frontmatterViolations(REPO_ROOT), []);
});

test("no skill or global document contains a host-specific term", () => {
  assert.deepEqual(hostSpecificTermViolations(REPO_ROOT), []);
});

test("every relative link in skill and global documents points to an existing file", () => {
  assert.deepEqual(brokenLinkViolations(REPO_ROOT), []);
});

test("frontmatter check accepts a skill with only name and description matching its directory", () => {
  withTempRepo({ "skills/sample/SKILL.md": CLEAN_SKILL }, (root) => {
    assert.deepEqual(frontmatterViolations(root), []);
  });
});

test("frontmatter check reports an extra key", () => {
  withTempRepo(
    {
      "skills/sample/SKILL.md":
        "---\nname: sample\ndescription: A sample skill.\nallowed-tools: Read\n---\n",
    },
    (root) => {
      assert.equal(frontmatterViolations(root).length, 1);
    },
  );
});

test("frontmatter check reports a missing description", () => {
  withTempRepo(
    { "skills/sample/SKILL.md": "---\nname: sample\n---\n" },
    (root) => {
      assert.equal(frontmatterViolations(root).length, 1);
    },
  );
});

test("frontmatter check reports a name that differs from the directory", () => {
  withTempRepo(
    {
      "skills/sample/SKILL.md":
        "---\nname: other\ndescription: A sample skill.\n---\n",
    },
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
  withTempRepo({ "global/a.md": "# a\n" }, (root) => {
    assert.throws(
      () => frontmatterViolations(root),
      /no skills\/\*\/SKILL\.md/,
    );
  });
});

test("term check reports each host-specific term in skills and global", () => {
  const documents = [
    "Read `${CLAUDE_SKILL_DIR}/references/a.md`.",
    "Ask with AskUserQuestion.",
    "`$ARGUMENTS` is the request.",
    "Pass dangerouslyDisableSandbox.",
    "Set run_in_background.",
  ];
  for (const [index, body] of documents.entries()) {
    for (const path of ["skills/sample/references/a.md", "global/AGENTS.md"]) {
      withTempRepo({ [path]: `# a\n\n${body}\n` }, (root) => {
        assert.equal(
          hostSpecificTermViolations(root).length,
          1,
          `document ${index} at ${path}`,
        );
      });
    }
  }
});

test("term check accepts a document without host-specific terms", () => {
  withTempRepo(
    {
      "skills/sample/SKILL.md": `${CLEAN_SKILL}\nAsk the user what to build.\n`,
    },
    (root) => {
      assert.deepEqual(hostSpecificTermViolations(root), []);
    },
  );
});

test("term check fails when no markdown file exists", () => {
  withTempRepo({ "skills/sample/run.ts": "" }, (root) => {
    assert.throws(() => hostSpecificTermViolations(root), /no \.md files/);
  });
});

test("every skill document is within 100 lines, not counting frontmatter", () => {
  assert.deepEqual(lineLimitViolations(REPO_ROOT), []);
});

test("line check reports a SKILL.md body and a reference of 101 lines, and accepts 100 lines after the frontmatter", () => {
  const lines = (count: number) =>
    Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");
  withTempRepo(
    {
      "skills/long/SKILL.md": `---\nname: long\ndescription: A sample skill.\n---\n\n${lines(101)}\n`,
      "skills/long/references/a.md": `${lines(101)}\n`,
      "skills/short/SKILL.md": `---\nname: short\ndescription: A sample skill.\n---\n\n${lines(100)}\n`,
      "global/AGENTS.md": `${lines(101)}\n`,
    },
    (root) => {
      assert.deepEqual(lineLimitViolations(root), [
        "skills/long/SKILL.md: 101 lines",
        "skills/long/references/a.md: 101 lines",
      ]);
    },
  );
});

test("link check reports a relative link whose target is missing", () => {
  withTempRepo(
    {
      "skills/sample/SKILL.md": `${CLEAN_SKILL}\nSee [missing.md](references/missing.md).\n`,
      "global/AGENTS.md": "See [b.md](../development/b.md#section).\n",
    },
    (root) => {
      assert.equal(brokenLinkViolations(root).length, 2);
    },
  );
});

test("link check accepts existing relative targets and skips web and anchor links", () => {
  withTempRepo(
    {
      "skills/sample/SKILL.md": `${CLEAN_SKILL}\nSee [a.md](references/a.md), [global](../../global/b.md#x), [web](https://example.com/x), [http](http://example.com/y), and [top](#sample).\n`,
      "skills/sample/references/a.md": "# a\n",
      "global/b.md": "# b\n",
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

test("no skill, global, or README document contains bold", () => {
  assert.deepEqual(boldViolations(REPO_ROOT), []);
});

test("bold check reports bold in skills, global, and README.md with the line it is on", () => {
  withTempRepo(
    {
      "skills/sample/SKILL.md": `${CLEAN_SKILL}\n**Note** this.\n`,
      "global/AGENTS.md": "# a\n\nRead **this** first.\n",
      "README.md": "# tack\n\n**Note** this.\n",
    },
    (root) => {
      assert.deepEqual(boldViolations(root), [
        "global/AGENTS.md:3: contains bold",
        "skills/sample/SKILL.md:8: contains bold",
        "README.md:3: contains bold",
      ]);
    },
  );
});

test("bold check skips fenced blocks and inline code, and accepts a lone asterisk pair", () => {
  withTempRepo(
    {
      "skills/sample/SKILL.md": `${CLEAN_SKILL}\nWrite \`**bold**\` as code.\n\n\`\`\`md\n**C**\n\`\`\`\n\n~~~\n**D**\n~~~\n\na * b * c.\n`,
    },
    (root) => {
      assert.deepEqual(boldViolations(root), []);
    },
  );
});

test("only the matching fence ends a Markdown example", () => {
  withTempRepo(
    { "global/AGENTS.md": "~~~~md\n~~~\n**example**\n~~~~\n**outside**\n" },
    (root) => {
      assert.deepEqual(boldViolations(root), [
        "global/AGENTS.md:5: contains bold",
      ]);
    },
  );
});

test("code comments in skills and hooks are lint or type directives", () => {
  for (const language of ["TypeScript", "JavaScript"]) {
    const rule = {
      id: "directive-only-comments",
      language,
      severity: "error",
      message: "Keep only lint and type directives in code comments.",
      rule: {
        kind: "comment",
        not: {
          regex: String.raw`^//(/\s*<reference\s+[^>]+/>$|\s*(@ts-(expect-error|ignore|check|nocheck)|oxlint-(disable(-next-line|-line)?|enable))\b)`,
        },
      },
    };
    const result = spawnSync(
      join(REPO_ROOT, "node_modules/.bin/ast-grep"),
      ["scan", "--inline-rules", JSON.stringify(rule), "skills", "hooks"],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    assert.equal(
      result.status,
      0,
      result.error?.message || result.stdout + result.stderr,
    );
  }
});
