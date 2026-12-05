import { assert, describe, it } from "vite-plus/test";

import { buildOpenChildrenPrompt, openChildrenMutationInput } from "./boardOpenChildren.logic";

type Ref = {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly parentId: string | null;
};

const ref = (id: string, parentId: string | null, status = "backlog"): Ref => ({
  id,
  title: `Title ${id}`,
  status,
  parentId,
});

const CANCELLED = "cancelled";

describe("open children prompt", () => {
  const issues = [
    ref("root1-root", null),
    ref("aaaaa-open", "root1-root"),
    ref("bbbbb-closed", "root1-root", "done"),
    ref("ccccc-open", "root1-root", "doing"),
    ref("ddddd-deep", "aaaaa-open"),
    ref("eeeee-deeper", "ddddd-deep", "blocked"),
    ref("fffff-deep-closed", "aaaaa-open", "cancelled"),
    ref("ggggg-under-closed", "bbbbb-closed"),
    ref("other-root", null),
    ref("hhhhh-elsewhere", "other-root"),
  ];

  it("lists the open direct children and counts every deeper open descendant", () => {
    const prompt = buildOpenChildrenPrompt(issues, { id: "root1-root", parentId: null }, CANCELLED);

    assert.deepEqual(prompt, {
      issueId: "root1-root",
      status: CANCELLED,
      parentId: null,
      children: [
        { id: "aaaaa-open", title: "Title aaaaa-open", status: "backlog" },
        { id: "ccccc-open", title: "Title ccccc-open", status: "doing" },
      ],
      deeperOpenCount: 3,
    });
  });

  it("returns null when the snapshot shows no open direct child", () => {
    assert.isNull(
      buildOpenChildrenPrompt(
        issues,
        { id: "fffff-deep-closed", parentId: "aaaaa-open" },
        CANCELLED,
      ),
    );
    assert.isNull(
      buildOpenChildrenPrompt(issues, { id: "hhhhh-elsewhere", parentId: "other-root" }, CANCELLED),
    );
    assert.isNull(buildOpenChildrenPrompt(issues, { id: "missing-id", parentId: null }, CANCELLED));
  });

  it("carries the cancelled ticket's own parent as the deparent destination", () => {
    const prompt = buildOpenChildrenPrompt(
      issues,
      { id: "aaaaa-open", parentId: "root1-root" },
      CANCELLED,
    );

    assert.equal(prompt?.parentId, "root1-root");
  });

  it("sends the chosen mode with the status that was refused", () => {
    const prompt = buildOpenChildrenPrompt(issues, { id: "root1-root", parentId: null }, CANCELLED);
    assert.isNotNull(prompt);

    assert.deepEqual(openChildrenMutationInput(prompt!, "close"), {
      id: "root1-root",
      status: CANCELLED,
      openChildren: "close",
    });
    assert.deepEqual(openChildrenMutationInput(prompt!, "deparent"), {
      id: "root1-root",
      status: CANCELLED,
      openChildren: "deparent",
    });
  });
});
