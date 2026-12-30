import type { TodoBoardOpenChildrenMode, TodoBoardIssue } from "@t3tools/contracts/todoBoard";

type BoardIssueRef = Pick<TodoBoardIssue, "id" | "title" | "status" | "parentId">;

const CLOSED_STATUSES: ReadonlySet<string> = new Set(["done", "cancelled"]);

export interface OpenChildrenPrompt {
  readonly issueId: string;
  readonly status: string;
  readonly parentId: string | null;
  readonly children: ReadonlyArray<Pick<TodoBoardIssue, "id" | "title" | "status">>;
  readonly deeperOpenCount: number;
}

const isOpen = (issue: BoardIssueRef): boolean => !CLOSED_STATUSES.has(issue.status);

function groupByParent(issues: ReadonlyArray<BoardIssueRef>): Map<string, Array<BoardIssueRef>> {
  const byParent = new Map<string, Array<BoardIssueRef>>();
  for (const issue of issues) {
    if (issue.parentId === null) continue;
    const siblings = byParent.get(issue.parentId);
    if (siblings === undefined) byParent.set(issue.parentId, [issue]);
    else siblings.push(issue);
  }
  return byParent;
}

function countOpenDescendants(
  parentIds: ReadonlyArray<string>,
  byParent: ReadonlyMap<string, ReadonlyArray<BoardIssueRef>>,
): number {
  const descendants = parentIds.flatMap((parentId) => byParent.get(parentId) ?? []);
  if (descendants.length === 0) return 0;
  const openCount = descendants.filter(isOpen).length;
  return (
    openCount +
    countOpenDescendants(
      descendants.map((issue) => issue.id),
      byParent,
    )
  );
}

export function buildOpenChildrenPrompt(
  issues: ReadonlyArray<BoardIssueRef>,
  issue: Pick<TodoBoardIssue, "id" | "parentId">,
  status: string,
): OpenChildrenPrompt | null {
  const byParent = groupByParent(issues);
  const directChildren = byParent.get(issue.id) ?? [];
  const openChildren = directChildren.filter(isOpen);
  if (openChildren.length === 0) return null;
  return {
    issueId: issue.id,
    status,
    parentId: issue.parentId,
    children: openChildren.map(({ id, title, status: childStatus }) => ({
      id,
      title,
      status: childStatus,
    })),
    deeperOpenCount: countOpenDescendants(
      directChildren.map((child) => child.id),
      byParent,
    ),
  };
}

export function openChildrenMutationInput(
  prompt: OpenChildrenPrompt,
  choice: TodoBoardOpenChildrenMode,
): {
  readonly id: string;
  readonly status: string;
  readonly openChildren: TodoBoardOpenChildrenMode;
} {
  return { id: prompt.issueId, status: prompt.status, openChildren: choice };
}
