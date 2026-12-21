/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { runCli, withTempHome } from "../../_lib/tests/_cli-fixture.ts";

const script = join(import.meta.dirname, "../scripts/verify-issue.ts");

test("issue readback checks the repository, URL, title and exact draft through gh issue view", () => {
  withTempHome((home) => {
    const url = "https://github.com/owner/repo/issues/12";
    const title = "[Docs] 日本語の題";
    const body = "First line\n\n本文\n";
    const file = join(home, "issue body.md");
    writeFileSync(file, body);
    writeFileSync(
      join(home, "gh"),
      `#!/bin/sh
[ "$#" = 5 ] && [ "$1" = issue ] && [ "$2" = view ] && [ "$3" = "$ISSUE_URL" ] && [ "$4" = --json ] && [ "$5" = url,title,body,state ] || exit 2
printf '%s' "$REPLY"
exit "$GH_STATUS"
`,
      { mode: 0o755 },
    );
    const issue = { url, title, body, state: "CLOSED" };
    const run = (
      reply: typeof issue,
      repository = "owner/repo",
      status = "0",
    ) =>
      runCli(script, home, "", [repository, url, title, file], {
        env: {
          PATH: home,
          ISSUE_URL: url,
          REPLY: JSON.stringify(reply),
          GH_STATUS: status,
        },
      });
    for (const state of ["OPEN", "CLOSED"]) {
      const result = run({ ...issue, state });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { url, state });
    }
    for (const failure of [
      run(issue, "owner/other"),
      run({ ...issue, state: "UNKNOWN" }),
      run({ ...issue, url: url.replace("/12", "/21") }),
      run({ ...issue, title: "Other" }),
      run({ ...issue, body: body.trimEnd() }),
      run(issue, "owner/repo", "1"),
    ]) {
      assert.notEqual(failure.status, 0);
      assert.equal(failure.stdout, "");
    }
  });
});

test("draft checks the Issue type and body locally without gh", () => {
  withTempHome((home) => {
    const file = join(home, "draft.md");
    const draft = (title: string) =>
      runCli(script, home, "", ["--draft", title, file]);
    writeFileSync(file, "本文");
    for (const type of ["Bug", "Feature", "Docs", "Chore"]) {
      const result = draft(`[${type}] 題`);
      assert.equal(result.status, 0, result.stderr);
    }
    for (const title of ["", "題", "[Idea] 題", "[constructor] 題"])
      assert.notEqual(draft(title).status, 0);
    writeFileSync(file, " \n");
    assert.notEqual(draft("[Docs] 題").status, 0);
  });
});

test("draft shows the requirements implement can cite without blocking a planning-only draft", () => {
  withTempHome((home) => {
    const file = join(home, "issue.md");
    const draft = (body: string) => {
      writeFileSync(file, body);
      const result = runCli(script, home, "", [
        "--draft",
        "[Feature] Form",
        file,
      ]);
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    const lines = (body: string) => draft(body).citable_lines;
    for (const inner of ["~~~", "~~~~text", "    ~~~~"]) {
      const example = [
        "Example",
        "~~~~md",
        inner,
        "## 範囲",
        "- Fake",
        "## 完了条件",
        "- Fake",
        "~~~~~",
      ].join("\n");
      assert.deepEqual(draft(example).missing_sections, ["範囲", "完了条件"]);
      assert.deepEqual(lines("## 範囲\n" + example + "\n## Notes\n- No"), [
        "Example",
        inner,
        "## 範囲",
        "- Fake",
        "## 完了条件",
        "- Fake",
      ]);
    }
    assert.deepEqual(
      draft("## 範囲\r- Form\r## 完了条件\r- Warn").missing_sections,
      [],
    );
    assert.deepEqual(draft("## 範囲\n## 完了条件\n- Warn").missing_sections, [
      "範囲",
    ]);
    assert.deepEqual(
      draft("~~~\n## 範囲\n- Fake\n~~~\n## 不変条件\n- Hold").missing_sections,
      ["範囲", "完了条件"],
    );
    assert.deepEqual(
      draft("## 範囲\n- Form\n## 完了条件 (UI)\n- Warn").missing_sections,
      [],
    );
    assert.deepEqual(
      draft("## 範囲\n- Form\n## 完了条件\n| H |\n|---|").missing_sections,
      ["完了条件"],
    );
    assert.deepEqual(
      lines("## Acceptance criteria\n- Success\n## 実装範囲\n- UI"),
      [],
    );
    assert.deepEqual(
      lines("## 範囲\n- Form\n## 完了条件 (UI)\n- Warn\n## Notes\n- No"),
      ["- Form", "- Warn"],
    );
    assert.deepEqual(lines("## 不変条件\n- Read only\n## 状態と遷移\n- Open"), [
      "- Read only",
      "- Open",
    ]);
  });
});

test("target checks origin, GitHub repository and actor without requiring push access for Issue work", () => {
  withTempHome((home) => {
    const fake = (file: string, text: string) =>
      writeFileSync(join(home, file), "#!/bin/sh\n" + text, { mode: 0o755 });
    fake(
      "git",
      'printf "origin git@github.com:owner/repo.git (fetch)\\norigin https://github.com/%s (push)\\n" "$PUSH"',
    );
    fake(
      "gh",
      'case "$1" in repo) printf %s "$REPO";; api) echo alice;; *) exit 1;; esac',
    );
    const info = {
      nameWithOwner: "owner/repo",
      viewerPermission: "READ",
      defaultBranchRef: { name: "main" },
    };
    const run = (actor?: string, push = "owner/repo", repo = info) =>
      runCli(
        script,
        home,
        "",
        ["--target", "owner/repo", ...(actor ? [actor, "READ", "main"] : [])],
        {
          cwd: home,
          env: {
            PATH: home,
            GH_HOST: "github.com",
            PUSH: push,
            REPO: JSON.stringify(repo),
          },
        },
      );
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      repository: "owner/repo",
      actor: "alice",
      permission: "READ",
      default_branch: "main",
    });
    assert.equal(run("alice").status, 0);
    for (const failed of [
      run("bob"),
      run("alice", "owner/repo", { ...info, viewerPermission: "WRITE" }),
      run("alice", "owner/repo", {
        ...info,
        defaultBranchRef: { name: "next" },
      }),
      run("alice", "other/repo"),
      run("alice", "owner/repo", { ...info, nameWithOwner: "other/repo" }),
    ]) {
      assert.notEqual(failed.status, 0);
      assert.equal(failed.stdout, "");
    }
  });
});

test("check reads the selected commit even when local scripts or lockfiles differ", () => {
  withTempHome((home) => {
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: home, encoding: "utf8" }).trim();
    git("init", "-q");
    const inspect = (ref: string) =>
      runCli(script, home, "", ["--check", ref], {
        cwd: home,
        env: { PATH: process.env.PATH ?? "" },
      });
    const snapshot = () => {
      git("add", ".");
      git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "-qm",
        "snapshot",
        "--no-gpg-sign",
      );
      const base = git("rev-parse", "HEAD");
      const result = inspect(base);
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    writeFileSync(join(home, "package-lock.json"), "{}");
    assert.equal(snapshot().command, null);
    writeFileSync(
      join(home, "package.json"),
      JSON.stringify({ scripts: { "check:feedback": "bun test" } }),
    );
    mkdirSync(join(home, ".github/workflows"), { recursive: true });
    for (const file of ["draft.yaml", "check.yml", "notes.md"])
      writeFileSync(join(home, ".github/workflows", file), "");
    writeFileSync(
      join(home, ".github/workflows/check.yml"),
      'on:\n  pull_request:\n    branches-ignore: [docs]\njobs:\n  test:\n    if: "!github.event.pull_request.draft"\n',
    );
    writeFileSync(join(home, ".github/workflows/broken.yml"), "on: [");
    writeFileSync(join(home, ".github/workflows/同名.yaml"), "on: push");
    writeFileSync(join(home, ".github/workflows/copy.yaml"), "on: push");
    const npm = snapshot();
    assert.ok(npm.triggers[".github/workflows/broken.yml"].error);
    assert.deepEqual(npm.triggers[".github/workflows/同名.yaml"], {
      on: "push",
      conditions: {},
    });
    assert.deepEqual(
      npm.triggers[".github/workflows/copy.yaml"],
      npm.triggers[".github/workflows/同名.yaml"],
    );
    assert.deepEqual(npm.triggers[".github/workflows/check.yml"], {
      on: { pull_request: { "branches-ignore": ["docs"] } },
      conditions: { test: "!github.event.pull_request.draft" },
    });
    assert.deepEqual(
      npm.workflows,
      ["broken.yml", "check.yml", "copy.yaml", "draft.yaml", "同名.yaml"].map(
        (name) => ".github/workflows/" + name,
      ),
    );
    writeFileSync(join(home, ".github/workflows/local.yml"), "");
    assert.deepEqual(npm.command, ["npm", "run", "check:feedback"]);
    assert.equal(npm.script, "bun test");
    writeFileSync(join(home, "bun.lock"), "");
    assert.deepEqual(snapshot().command, ["bun", "run", "check:feedback"]);
    writeFileSync(join(home, "package.json"), "{}");
    assert.deepEqual(JSON.parse(inspect(npm.base).stdout), npm);
    assert.notEqual(inspect("missing-ref").status, 0);
  });
});

const repository = "owner/repo";
const original = {
  url: "https://github.com/owner/repo/issues/12",
  title: "Form",
  body: "Before",
  state: "CLOSED",
  comments: [],
};
const title = "[Feature] Form";
const body = "合意済み\n\n## 範囲\n- Form\n";

const publicationOptions = { timeout: 20_000 };

function publication(home: string) {
  const save = (file: string, value: unknown) =>
    writeFileSync(join(home, file), JSON.stringify(value));
  const live = () => JSON.parse(readFileSync(join(home, "live"), "utf8"));
  save("live", [original]);
  writeFileSync(join(home, "draft.md"), body);
  writeFileSync(
    join(home, "git"),
    '#!/bin/sh\necho "origin git@github.com:owner/repo.git (fetch)"\necho "origin git@github.com:owner/repo.git (push)"',
    { mode: 0o755 },
  );
  writeFileSync(
    join(home, "gh"),
    `#!${process.execPath}
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const [group, op, ...args] = process.argv.slice(2);
const value = flag => args[args.indexOf(flag) + 1];
const issues = JSON.parse(readFileSync("live", "utf8"));
const result = data => console.log(JSON.stringify(data));
if (group === "repo") result({ nameWithOwner: "owner/repo", viewerPermission: "WRITE", defaultBranchRef: { name: "main" } });
else if (group === "api") console.log(process.env.ACTOR || "alice");
else if (op === "list") {
  if (value("--state") !== "all" || value("--search") !== "form input" || value("--repo") !== "owner/repo" || process.env.FAIL_SEARCH) process.exit(1);
  result(issues);
} else if (op === "view") {
  const issue = issues.find(i => i.url === args[0] || i.url.endsWith("/" + args[0]));
  if (!issue || (process.env.FAIL_READBACK && issue.body !== "Before")) process.exit(1);
  result(issue);
} else if (op === "comment") {
  if (args[0] !== "12" || value("--repo") !== "owner/repo" || value("--body-file") !== "-" || args.includes("--edit-last")) process.exit(2);
  issues[0].comments.push({ body: readFileSync(0, "utf8") });
  writeFileSync("live", JSON.stringify(issues));
  if (process.env.FAIL_WRITE) process.exit(1);
} else if (op === "create" || op === "edit") {
  if (value("--repo") !== "owner/repo" || value("--body-file") !== "-") process.exit(2);
  const issue = op === "create" ? { url: "https://github.com/owner/repo/issues/" + (issues.length + 12), state: "OPEN", comments: [] } : issues.find(i => i.url.endsWith("/" + args[0]));
  if (op === "create") issues.push(issue);
  if (args.includes("--title")) issue.title = value("--title");
  issue.body = readFileSync(0, "utf8");
  if (process.env.FLIP_STATE) issue.state = issue.state === "OPEN" ? "CLOSED" : "OPEN";
  writeFileSync("live", JSON.stringify(issues));
  console.log(issue.url);
  if (process.env.FAIL_WRITE) process.exit(1);
} else process.exit(3);
`,
    { mode: 0o755 },
  );
  const run = (args: string[], env = {}) =>
    runCli(script, home, "", args, {
      cwd: home,
      env: { PATH: home, GH_HOST: "github.com", ...env },
    });
  const snapshot = (name: string, args: string[]) => {
    const result = run(args);
    assert.equal(result.status, 0, result.stderr);
    writeFileSync(join(home, name), result.stdout);
    return JSON.parse(result.stdout);
  };
  snapshot("target", ["--target", repository]);
  const search = () =>
    snapshot("search", ["--search", repository, "form input"]);
  const view = () => snapshot("view", ["--view", repository, "12"]);
  const create = (env = {}) =>
    run(["--create", repository, "target", "search", title, "draft.md"], env);
  const edit = (next = title, env = {}) =>
    run(["--edit", repository, "12", "target", "view", next, "draft.md"], env);
  const handoff = () => run(["--handoff", repository, "12"]);
  return { search, view, create, edit, handoff, live, save, run };
}

test(
  "raw Issue Markdown allows examples but rejects an outer fence before draft or publication",
  publicationOptions,
  () => {
    withTempHome((home) => {
      const { run, search, view, create, edit, live } = publication(home);
      search();
      view();
      const write = (text: string) =>
        writeFileSync(join(home, "draft.md"), text);
      const draft = () => run(["--draft", title, "draft.md"]);
      for (const [fence, newline] of [
        ["```", "\r\n"],
        ["~~~~", "\r"],
        ["````", "\n"],
      ]) {
        write(
          [
            fence + "markdown",
            body.trim().replaceAll("\n", newline),
            fence,
            "",
          ].join(newline),
        );
        for (const result of [draft(), create(), edit()]) {
          assert.notEqual(result.status, 0);
          assert.match(result.stderr, /outer fence/);
        }
        assert.deepEqual(live(), [original]);
        write(
          fence +
            "ts\nexample\n" +
            fence +
            "\n" +
            body +
            fence +
            "\noutput\n" +
            fence,
        );
        assert.equal(draft().status, 0);
      }
    });
  },
);

test(
  "search includes closed candidates and create reads back the saved draft",
  publicationOptions,
  () => {
    withTempHome((home) => {
      const { search, create, live } = publication(home);
      assert.deepEqual(search().issues, [original]);
      const created = create();
      assert.equal(created.status, 0, created.stderr);
      const url = "https://github.com/owner/repo/issues/13";
      assert.deepEqual(JSON.parse(created.stdout), { url, state: "OPEN" });
      assert.deepEqual(live(), [
        original,
        { url, state: "OPEN", title, body, comments: [] },
      ]);
    });
  },
);

test(
  "failed or changed search, changed actor and invalid draft leave issues intact",
  publicationOptions,
  () => {
    withTempHome((home) => {
      const { search, create, live, save } = publication(home);
      search();
      assert.notEqual(create({ FAIL_SEARCH: "1" }).status, 0);
      assert.notEqual(create({ ACTOR: "bob" }).status, 0);
      assert.deepEqual(live(), [original]);
      save("live", []);
      assert.notEqual(create().status, 0);
      search();
      writeFileSync(join(home, "draft.md"), " ");
      assert.notEqual(create().status, 0);
      assert.deepEqual(live(), []);
    });
  },
);

test(
  "edit preserves intervening changes and only adds a missing title prefix",
  publicationOptions,
  () => {
    withTempHome((home) => {
      const { view, edit, live, save } = publication(home);
      assert.deepEqual(view(), original);
      for (const change of [
        { body: "Elsewhere" },
        { title: "Other" },
        { comments: [{ body: "Wait" }] },
        { state: "OPEN" },
      ]) {
        const latest = { ...original, ...change };
        save("live", [latest]);
        assert.notEqual(edit().status, 0);
        assert.deepEqual(live(), [latest]);
      }
      save("live", [original]);
      assert.notEqual(edit("[Bug] Other").status, 0);
      assert.deepEqual(live(), [original]);
      const updated = edit();
      assert.equal(updated.status, 0, updated.stderr);
      assert.deepEqual(JSON.parse(updated.stdout), {
        url: original.url,
        state: "CLOSED",
      });
      assert.deepEqual(live(), [{ ...original, title, body }]);
      view();
      assert.notEqual(edit("[Docs] " + title).status, 0);
      assert.equal(live()[0].title, title);
      writeFileSync(join(home, "draft.md"), "Second");
      assert.equal(edit().status, 0);
      assert.equal(live()[0].body, "Second");
    });
  },
);

test(
  "publication cannot confirm a closed creation or an edit that changed state",
  publicationOptions,
  () => {
    withTempHome((home) => {
      const { search, view, create, edit, live } = publication(home);
      search();
      view();
      const env = { FLIP_STATE: "1" };
      for (const result of [create(env), edit(title, env)]) {
        assert.notEqual(result.status, 0);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /Publication unverified.*State mismatch/);
      }
      assert.deepEqual(
        live().map((issue: typeof original) => issue.state),
        ["OPEN", "CLOSED"],
      );
    });
  },
);

for (const flag of ["FAIL_WRITE", "FAIL_READBACK"]) {
  test(
    `${flag} reports failure without creating twice`,
    publicationOptions,
    () => {
      withTempHome((home) => {
        const { search, create, live } = publication(home);
        search();
        const result = create({ [flag]: "1" });
        assert.notEqual(result.status, 0);
        assert.equal(result.stdout, "");
        assert.match(
          result.stderr,
          /https:\/\/github.com\/owner\/repo\/issues\/13/,
        );
        assert.equal(live().length, 2);
      });
    },
  );
}

test(
  "handoff checks the live Issue and returns comments and requirements for human judgment",
  publicationOptions,
  () => {
    withTempHome((home) => {
      const { handoff, save, live } = publication(home);
      const issue = {
        ...original,
        state: "OPEN",
        title,
        body: body + "## 完了条件\n- Saved\n",
        comments: [{ body: "Check this" }],
      };
      save("live", [issue]);
      const result = handoff();
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {
        issue,
        type: "feat",
        citable_lines: ["- Form", "- Saved"],
      });
      for (const change of [
        { state: "CLOSED" },
        { body },
        { body: "## 完了条件\n- Saved" },
        { title: "Untyped" },
      ]) {
        const latest = { ...issue, ...change };
        save("live", [latest]);
        const blocked = handoff();
        assert.notEqual(blocked.status, 0);
        assert.equal(blocked.stdout, "");
        assert.deepEqual(live(), [latest]);
      }
    });
  },
);

test("help gives the file arguments for review and publication without accessing GitHub", () => {
  withTempHome((home) => {
    const result = runCli(script, home, "", ["--help"]);
    assert.equal(result.status, 0, result.stderr);
    for (const usage of [
      "--view OWNER/REPO NUMBER",
      "--search OWNER/REPO TERMS",
      "--target OWNER/REPO",
      "--handoff OWNER/REPO NUMBER",
      "--check REF",
      "--draft TITLE BODY_FILE",
      "--create OWNER/REPO TARGET SEARCH TITLE BODY_FILE",
      "--edit OWNER/REPO NUMBER TARGET VIEW TITLE BODY_FILE",
    ])
      assert.ok(result.stdout.includes(usage), usage);
  });
});

test(
  "saved review returns publication arguments bound to the original target and data",
  publicationOptions,
  () => {
    for (const [op, key] of [
      ["--view", "12"],
      ["--search", "form input"],
    ]) {
      withTempHome((home) => {
        const { run, live, save } = publication(home);
        const result = run([op, repository, key, "--save"], { TMPDIR: home });
        assert.equal(result.status, 0, result.stderr);
        const { target, snapshot, args } = JSON.parse(result.stdout);
        assert.equal(target.actor, "alice");
        assert.deepEqual(
          op === "--view" ? snapshot : snapshot.issues[0],
          original,
        );
        assert.deepEqual(live(), [original]);
        save("live", [{ ...original, body: "Changed" }]);
        const write = () => run([...args, title, "draft.md"]);
        assert.notEqual(write().status, 0);
        assert.equal(live()[0].body, "Changed");
        save("live", [original]);
        assert.equal(write().status, 0);
        assert.equal(live().at(-1).body, body);
      });
    }
  },
);

test(
  "investigation appends once after a lost response, preserves others and refuses a stale snapshot",
  publicationOptions,
  () => {
    withTempHome((home) => {
      const { view, run, live, save } = publication(home);
      const other = { author: { login: "bob" }, body: "preserve this" };
      const issue = {
        ...original,
        title,
        body,
        state: "OPEN",
        comments: [other],
      };
      save("live", [issue]);
      view();
      const publish = () =>
        run(["--investigate", repository, "12", "target", "view", "details"], {
          FAIL_WRITE: "1",
        });
      writeFileSync(join(home, "details"), "wrong cause\n");
      assert.equal(publish().status, 0);
      assert.equal(publish().status, 0);
      const comment = live()[0].comments[1];
      assert.match(
        comment.body,
        /^<!-- tack:investigation [a-f0-9]{64} -->\nwrong cause$/,
      );
      assert.deepEqual(live(), [{ ...issue, comments: [other, comment] }]);
      writeFileSync(join(home, "details"), "another cause");
      assert.notEqual(publish().status, 0);
      assert.deepEqual(live(), [{ ...issue, comments: [other, comment] }]);
    });
  },
);
