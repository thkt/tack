import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OUTPUT_KEYS } from "../scripts/pre-check.ts";
import { REQUIRED_SECTIONS, RECOMMENDED_SECTIONS, STATUS_VALUES } from "../scripts/validate-dr.ts";
import { STATUS_SECTIONS } from "../scripts/update-index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const at = (...parts) => join(root, "skills", "dr", ...parts);

const skill = at("SKILL.md");
const template = at("templates", "madr-template.md");
const format = at("references", "madr-format.md");

const statusValues = (regex) => regex.source.replace(/^\^\(\?:/, "").replace(/\)\$$/, "").split("|");

const readDoc = async (path, check) => check(await readFile(path, "utf8"));

test("SKILL.md uses pre-check's output keys", async () => {
  const keys = OUTPUT_KEYS;
  assert.ok(keys.includes("filename"), `the output keys are readable (${keys.join(", ")})`);
  assert.ok(keys.length >= 6, `six or more keys are present (${keys.length})`);

  const consumed = ["filename", "dr_dir", "similar_drs", "date"];
  await readDoc(skill, (doc) => {
    for (const key of consumed) {
      assert.match(doc, new RegExp(`\\b${key}\\b`), `SKILL.md names ${key}`);
    }
  });
});

const FIELDS = ["status", "date", "decision-makers", "consulted", "informed"];

test("every frontmatter field has a slot in the template", async () => {
  await readDoc(skill, (doc) => {
    for (const field of FIELDS) {
      assert.match(doc, new RegExp(`^\\| ${field} `, "m"), `the table carries ${field}`);
    }
  });
  await readDoc(template, (doc) => {
    for (const field of FIELDS) {
      assert.match(doc, new RegExp(`^${field}: `, "m"), `the template carries ${field}`);
    }
  });
});

test("the required sections match between the template and validate-dr", async () => {
  const sections = REQUIRED_SECTIONS;
  assert.ok(sections.length >= 4, `the required sections are readable (${sections.join(" / ")})`);
  await readDoc(template, (doc) => {
    for (const section of sections) {
      assert.match(doc, new RegExp(`^#{2,3} ${section}$`, "m"), `the ${section} heading`);
    }
  });
});

test("the process Steps run without a gap and every cited stage has a row", () => {
  const CITED = ["Validate", "Index"];
  return readDoc(skill, (doc) => {
    const rows = [...doc.matchAll(/^\| (\d+) {4}\| (\S+)/gm)];
    const steps = rows.map((m) => Number(m[1]));
    assert.ok(steps.length >= 5, `the process table is readable (${steps.length})`);
    assert.deepEqual(
      steps,
      steps.map((_, i) => i + 1),
      `the Steps run 1 through ${steps.length}`,
    );
    const stages = rows.map((m) => m[2]);
    for (const stage of CITED) {
      assert.ok(stages.includes(stage), `the cited stage ${stage} has a row`);
      const uses = doc.split(stage).length - 1;
      assert.ok(uses >= 2, `${stage} is named beyond its own row (${uses})`);
    }
    assert.doesNotMatch(doc, /Step \d/, "nothing points at a Step by number");
    for (const stage of stages) {
      const collides = new RegExp(`^## ${stage}$`, "m");
      assert.doesNotMatch(doc, collides, `${stage} is a stage and not also a section`);
    }
  });
});

test("the Critique stage calls the critic-design agent and waits for its result", async () => {
  await readDoc(skill, (doc) => {
    const row = doc.split("\n").find((line) => /^\| \d+ {4}\| Critique /.test(line));
    assert.ok(row, "the process table carries a Critique row");
    assert.match(row, /critic-design/, "the Critique row names critic-design");
    assert.match(row, /待って/, "the Critique row waits for the critic-design result");
  });
});

test("every section a step cites exists", () =>
  readDoc(skill, (doc) => {
    const cited = [...doc.matchAll(/\(§ ([^)]+)\)/g)].map((m) => m[1]);
    assert.equal(cited.length, 4, "the body cites four sections");
    for (const name of cited) {
      assert.match(doc, new RegExp(`^## ${name}$`, "m"), `## ${name} exists`);
    }
  }));

test("every recommended section reaches the template, the body, and the format reference", async () => {
  const sections = RECOMMENDED_SECTIONS;
  assert.ok(
    sections.length >= 1,
    `the recommended sections are readable (${sections.join(" / ")})`,
  );
  for (const section of sections) {
    await readDoc(template, (doc) => {
      assert.match(doc, new RegExp(`^#{2,3} ${section}$`, "m"), `the ${section} heading`);
    });
    await readDoc(skill, (doc) => {
      assert.match(doc, new RegExp(section), `the body names ${section}`);
    });
    await readDoc(format, (doc) => {
      const row = doc.split("\n").find((line) => line.startsWith(`| ${section} `));
      assert.ok(row, `madr-format carries a ${section} row`);
      const optional = doc.slice(doc.search(/^## 任意セクション$/m));
      assert.ok(!optional.includes(section), `${section} is not filed as optional`);
    });
  }
});

test("every status value has a section in update-index and a row in madr-format", async () => {
  const values = statusValues(STATUS_VALUES);
  assert.ok(values.length >= 5, `the status values are readable (${values.join(" / ")})`);
  const sections = STATUS_SECTIONS.map(([key]) => key);
  assert.ok(sections.length >= 5, `the index sections are readable (${sections.join(", ")})`);
  for (const value of values) {
    const key = value.split(" ")[0];
    assert.ok(sections.includes(key), `the ${key} key buckets into update-index (${sections.join(", ")})`);
  }
  await readDoc(format, (doc) => {
    for (const value of values) {
      const row = value.replace("\\d{4}", "NNNN");
      assert.match(doc, new RegExp(`^\\| ${row} `, "m"), `the lifecycle lists ${row}`);
    }
  });
});

test("the Pre-Check stage tells the agent to check open pull requests by hand when pre-check could not", () =>
  readDoc(skill, (doc) => {
    const row = doc.split("\n").find((line) => /^\| 1 {4}\| Pre-Check /.test(line));
    assert.ok(row, "the process table carries a Pre-Check row");
    assert.match(row, /`gh pr list --state open`/, "the Pre-Check row names the manual check");
  }));
