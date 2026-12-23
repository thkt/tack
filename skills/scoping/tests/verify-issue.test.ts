/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { runCli, withTempHome } from "../../_lib/tests/_cli-fixture.ts";
import {
  checkedDraft,
  issueDraftOf,
  requirementsOf,
} from "../../_lib/issue.ts";

import {
  publicationResult,
  publicationCommand,
  readyHandoff,
} from "../scripts/publication.ts";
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
    for (const [change, reason] of [
      [{ state: "UNKNOWN" }, /Invalid GitHub Issue/],
      [{ url: url.replace("/12", "/21") }, /different Issue URL/],
      [{ title: "Other" }, /Title mismatch/],
    ] as const)
      assert.throws(
        () =>
          publicationResult(
            "owner/repo",
            { ...issue, ...change },
            url,
            title,
            body,
          ),
        reason,
      );
    for (const failure of [
      run(issue, "owner/other"),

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
    for (const [prefix, type] of Object.entries({
      Bug: "fix",
      Feature: "feat",
      Docs: "docs",
      Chore: "chore",
    }))
      assert.deepEqual(issueDraftOf(`[${prefix}] 題`, "本文"), { type });
    for (const title of ["", "題", "[Idea] 題", "[constructor] 題"])
      assert.equal("reason" in issueDraftOf(title, "本文"), true);
    assert.match(draft("[Idea] 題").stderr, /Start the Issue title/);
    assert.deepEqual(JSON.parse(draft("[Docs] 題").stdout), {
      type: "docs",
      missing_sections: ["範囲", "完了条件"],
      citable_lines: [],
    });
    writeFileSync(file, "## 範囲\n- Form");
    assert.deepEqual(JSON.parse(draft("[Feature] 題").stdout).citable_lines, [
      "- Form",
    ]);
    writeFileSync(file, " \n");
    assert.notEqual(draft("[Docs] 題").status, 0);
  });
});

test("draft shows the requirements implement can cite without blocking a planning-only draft", () => {
  const draft = requirementsOf;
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

test("target checks origin, GitHub repository and actor without requiring push access for Issue work", () => {
  withTempHome((home) => {
    const fake = (file: string, text: string) =>
      writeFileSync(join(home, file), "#!/bin/sh\n" + text, { mode: 0o755 });
    fake(
      "git",
      'printf "origin git@github.com:owner/repo.git (fetch)\\norigin https://github.com/%s (push)\\n" "$PUSH"',
    );
    fake("gh", '[ "$1 $2" = "api graphql" ] && printf %s "$REPO"');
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
            REPO: JSON.stringify({
              data: { repository: repo, viewer: { login: "alice" } },
            }),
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

test("publication confirms the write without promising an incomplete handoff", () => {
  const issue = {
    ...original,
    title,
    body: body + "## 完了条件\n- Saved",
    state: "OPEN",
  };
  for (const change of [{ state: "CLOSED" }, { body }, { comments: null }]) {
    const data = { ...issue, ...change };
    assert.deepEqual(
      publicationResult(
        repository,
        data,
        data.url,
        title,
        data.body,
        data.state,
      ),
      { url: data.url, state: data.state },
    );
  }
});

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
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
appendFileSync("calls","1");
const [group, op, ...args] = process.argv.slice(2);
const value = flag => args[args.indexOf(flag) + 1];
const issues = JSON.parse(readFileSync("live", "utf8"));
const result = data => console.log(JSON.stringify(data));
if(group==="api" && op==="graphql" && args.includes("owner=owner") && args.includes("name=repo"))result({data:{viewer:{login:process.env.ACTOR||"alice"},repository:{nameWithOwner:"owner/repo",viewerPermission:"WRITE",defaultBranchRef:{name:"main"}}}});
else if (op === "list") {
  if (value("--state") !== "all" || value("--search") !== "form input" || value("--repo") !== "owner/repo" || process.env.FAIL_SEARCH) process.exit(1);
  result(issues);
} else if (op === "view") {
  const issue = issues.find(i => i.url === args[0] || i.url.endsWith("/" + args[0]));
  if (!issue || (process.env.FAIL_READBACK && issue.body !== "Before")) process.exit(1);
  result(value("--json")?.includes("comments")?issue:{...issue,comments:undefined});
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
  const review = (op: string, key: string, next = title) => {
    const result = run([op, repository, key, "--save", next, "draft.md"], {
      TMPDIR: home,
    });
    assert.equal(result.status, 0, result.stderr);
    const reviewed = JSON.parse(result.stdout);
    assert.equal(reviewed.target.actor, "alice");
    assert.equal(reviewed.title, next);
    assert.equal(reviewed.draft, undefined);
    return reviewed;
  };
  let createArgs: string[], editArgs: string[];
  const search = () => {
    const result = review("--search", "form input");
    createArgs = result.args;
    return result.snapshot;
  };
  const view = (next = title) => {
    const result = review("--view", "12", next);
    editArgs = result.args;
    return result.snapshot;
  };
  const create = (env = {}) => run(createArgs, env);
  const edit = (env = {}) => run(editArgs, env);
  const handoff = () => run(["--handoff", repository, "12"]);
  return { search, view, create, edit, handoff, live, save, run, review };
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
        const wrapped = [
          fence + "markdown",
          body.trim().replaceAll("\n", newline),
          fence,
          "",
        ].join(newline);
        assert.throws(() => checkedDraft(title, wrapped), /outer fence/);
        const example =
          fence +
          "ts\nexample\n" +
          fence +
          "\n" +
          body +
          fence +
          "\noutput\n" +
          fence;
        assert.deepEqual(checkedDraft(title, example), { type: "feat" });
      }
      write("~~~md\n" + body + "~~~");
      for (const result of [
        draft(),
        create(),
        edit(),
        run(["--view", repository, "12", "--save", title, "draft.md"], {
          TMPDIR: home,
        }),
      ]) {
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /outer fence/);
      }
      assert.deepEqual(live(), [original]);
    });
  },
);

test(
  "search includes closed candidates and create reads back the saved draft",
  publicationOptions,
  () => {
    withTempHome((home) => {
      const { search, create, live, run } = publication(home);
      const complete = body + "## 完了条件\n- Saved";
      writeFileSync(join(home, "draft.md"), complete);
      assert.deepEqual(search().issues, [
        {
          url: original.url,
          title: original.title,
          state: original.state,
          body: original.body,
        },
      ]);
      const created = create();
      assert.equal(created.status, 0, created.stderr);
      const url = "https://github.com/owner/repo/issues/13";
      const { handoff, ...result } = JSON.parse(created.stdout);
      assert.deepEqual(result, { url, state: "OPEN" });
      assert.equal(readFileSync(join(home, "calls"), "utf8").length, 6);
      assert.deepEqual(handoff.citable_lines, ["- Form", "- Saved"]);
      assert.deepEqual(
        handoff,
        JSON.parse(run(["--handoff", repository, "13"]).stdout),
      );
      assert.deepEqual(live(), [
        original,
        { url, state: "OPEN", title, body: complete, comments: [] },
      ]);
    });
  },
);

test("batch view preserves order and comments and rejects partial results", () => {
  withTempHome((home) => {
    const { save, run } = publication(home);
    const other = {
      ...original,
      url: original.url.replace("/12", "/13"),
      comments: [{ body: "updated" }],
    };
    save("live", [original, other]);
    const view = (numbers: string) => run(["--view", repository, numbers]);
    assert.deepEqual(JSON.parse(view("13,12").stdout), [other, original]);
    const failed = view("12,14");
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stdout, "");
    assert.notEqual(run(["--view", repository, "12,13", "--save"]).status, 0);
  });
});

test(
  "saved reads bind a draft locally and recheck the original before writing",
  publicationOptions,
  () => {
    for (const [op, key] of [
      ["--search", "form input"],
      ["--view", "12"],
    ])
      withTempHome((home) => {
        const { run, save, live } = publication(home);
        const first = JSON.parse(
          run([op, repository, key, "--save"], { TMPDIR: home }).stdout,
        );
        assert.equal(
          first.snapshot.issues?.[0].url ?? first.snapshot.url,
          original.url,
        );
        const calls = () => readFileSync(join(home, "calls"), "utf8").length;
        const prepare = (args: string[]) => run([...args, title, "draft.md"]);
        assert.match(
          prepare([...first.prepare.slice(0, 2), "invalid"]).stderr,
          /snapshot does not match/,
        );
        const ready = JSON.parse(prepare(first.prepare).stdout);
        assert.equal(calls(), 2);
        assert.equal(ready.snapshot, undefined);
        assert.equal(ready.draft, undefined);
        assert.deepEqual(ready.citable_lines, ["- Form"]);
        assert.match(
          run(ready.args, { ACTOR: "bob" }).stderr,
          /Publication target changed/,
        );
        save("live", [{ ...original, body: "changed" }]);
        assert.match(run(ready.args).stderr, /Issue or search results changed/);
        save("live", [original]);
        const sent = run(ready.args);
        assert.equal(sent.status, 0, sent.stderr);
        assert.equal(live().at(-1).body, body);
        assert.equal(live().length, op === "--view" ? 1 : 2);
      });
  },
);

test(
  "search exposes a body-only match and guards edits outside the excerpt",
  publicationOptions,
  () => {
    withTempHome((home) => {
      const { save, run, review, live } = publication(home);
      const issue = {
        ...original,
        body: "x".repeat(600) + "FORM INPUT" + "y".repeat(500),
      };
      save("live", [issue]);
      const summary = JSON.parse(
        run(["--search", repository, "form input"]).stdout,
      );
      const { snapshot, args } = review("--search", "form input");
      assert.deepEqual(snapshot, summary);
      const candidate = summary.issues[0];
      assert.equal(candidate.state, issue.state);
      assert.equal(candidate.url, issue.url);
      assert.equal(candidate.truncated, true);
      assert.match(candidate.excerpt, /FORM INPUT/);
      assert.ok(candidate.excerpt.length <= 240);
      assert.equal(candidate.body, undefined);
      assert.equal(
        JSON.parse(run(["--view", repository, "12"]).stdout).body,
        issue.body,
      );
      const latest = { ...issue, body: issue.body + "!" };
      save("live", [latest]);
      assert.match(run(args).stderr, /Issue or search results changed/);
      assert.deepEqual(live(), [latest]);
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
      assert.match(
        create({ ACTOR: "bob" }).stderr,
        /Publication target changed/,
      );
      assert.deepEqual(live(), [original]);
      save("live", []);
      assert.notEqual(create().status, 0);
      writeFileSync(join(home, "draft.md"), " ");
      assert.match(create().stderr, /body is empty/);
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
        assert.match(edit().stderr, /Issue or search results changed/);
        assert.deepEqual(live(), [latest]);
      }
      save("live", [original]);
      assert.throws(
        () => publicationCommand("[Bug] Other", original, "12"),
        /Only add a missing prefix/,
      );
      assert.deepEqual(live(), [original]);
      const updated = edit();
      assert.equal(updated.status, 0, updated.stderr);
      assert.deepEqual(JSON.parse(updated.stdout), {
        url: original.url,
        state: "CLOSED",
      });
      assert.deepEqual(live(), [{ ...original, title, body }]);
      view("[Docs] " + title);
      assert.match(edit().stderr, /Only add a missing prefix/);
      assert.equal(live()[0].title, title);
      writeFileSync(join(home, "draft.md"), "Second");
      view();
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
      for (const result of [create(env), edit(env)]) {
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
        const created = live();
        writeFileSync(join(home, "live"), JSON.stringify([original]));
        assert.match(create().stderr, /already submitted/);
        assert.deepEqual(live(), [original]);
        assert.equal(created[1].body, body);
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
      const { handoff_id, ...data } = JSON.parse(result.stdout);
      assert.match(handoff_id, /^[a-f0-9]{64}$/);
      assert.deepEqual(data, {
        missing_sections: [],
        issue,
        type: "feat",
        citable_lines: ["- Form", "- Saved"],
      });
      save("live", [{ ...issue, comments: [] }]);
      assert.notEqual(JSON.parse(handoff().stdout).handoff_id, handoff_id);
      for (const [change, reason] of [
        [{ state: "CLOSED" }, /not OPEN/],
        [{ body }, /完了条件/],
        [{ body: "## 完了条件\n- Saved" }, /範囲/],
        [{ title: "Untyped" }, /Start the Issue title/],
      ] as const) {
        const blocked = readyHandoff({ ...issue, ...change });
        assert.ok("detail" in blocked);
        assert.match(blocked.detail ?? "", reason);
      }
      save("live", [{ ...issue, body }]);
      const blocked = handoff();
      assert.notEqual(blocked.status, 0);
      assert.match(blocked.stderr, /Missing requirements in 完了条件/);
      assert.equal(blocked.stdout, "");
      assert.deepEqual(live(), [{ ...issue, body }]);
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
      "--publish REVIEW ID",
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
        const { run, live, save, review } = publication(home);
        const {
          args,
          snapshot,
          target,
          operation,
          citable_lines,
          missing_sections,
        } = review(op, key);
        assert.deepEqual(citable_lines, ["- Form"]);
        assert.deepEqual(missing_sections, ["完了条件"]);
        assert.deepEqual(live(), [original]);
        const write = () => run(args);
        assert.equal(args.length, 3);
        const [command, path, id] = args;
        assert.equal(command, "--publish");
        const saved = JSON.parse(readFileSync(path, "utf8"));
        assert.equal(saved.operation, operation);
        assert.deepEqual(saved.target, target);
        if (op === "--view")
          assert.match(
            run(["--investigate", repository, key, path, id, "draft.md"])
              .stderr,
            /Repeat --save/,
          );
        writeFileSync(
          path,
          JSON.stringify({
            ...saved,
            draft: { ...saved.draft, title: "[Docs] Form" },
          }),
        );
        assert.match(write().stderr, /snapshot does not match/);
        writeFileSync(path, JSON.stringify(saved));
        writeFileSync(join(home, "draft.md"), body + "extra");
        assert.match(write().stderr, /Draft changed/);
        writeFileSync(join(home, "draft.md"), body);
        const latest = { ...original, body: "Changed" };
        save("live", [latest]);
        assert.match(write().stderr, /Issue or search results changed/);
        writeFileSync(
          path,
          JSON.stringify({
            ...saved,
            snapshot:
              op === "--view" ? latest : { ...snapshot, issues: [latest] },
          }),
        );
        assert.match(write().stderr, /snapshot does not match/);
        assert.deepEqual(live(), [latest]);
      });
    }
  },
);

test(
  "investigation appends once after a lost response, preserves others and refuses a stale snapshot",
  publicationOptions,
  () => {
    withTempHome((home) => {
      const { run, live, save } = publication(home);
      const other = { author: { login: "bob" }, body: "preserve this" };
      const issue = {
        ...original,
        title,
        body,
        state: "OPEN",
        comments: [other],
      };
      save("live", [issue]);
      const { args } = JSON.parse(
        run(["--view", repository, "12", "--save"], { TMPDIR: home }).stdout,
      );
      const publish = () => run([...args, "details"], { FAIL_WRITE: "1" });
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
