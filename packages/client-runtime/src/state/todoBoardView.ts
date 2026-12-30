import type {
  TodoArchiveGroup,
  TodoBoardIssue,
  TodoBoardOutline,
} from "@t3tools/contracts/todoBoard";
import { EPIC_MARKER_TAG, epicRootIssues } from "@t3tools/shared/todoEpics";
import * as Equal from "effect/Equal";
import { msg } from "gt-i18n";

export const BOARD_STATUS_ORDER = [
  "backlog",
  "read",
  "doing",
  "blocked",
  "done",
  "cancelled",
] as const;
export type BoardStatus = (typeof BOARD_STATUS_ORDER)[number];

const BOARD_COLUMN_ORDER = [
  "backlog",
  "read",
  "doing",
  "delegated",
  "blocked",
  "done",
  "cancelled",
] as const;

const BOARD_COLUMN_LABELS: Record<string, string> = {
  backlog: "Backlog",
  read: "Read",
  doing: "Doing",
  delegated: "Delegated",
  blocked: "Blocked",
  done: "Done",
  cancelled: "Cancelled",
};

const CLOSED_STATUSES: ReadonlySet<string> = new Set(["done", "cancelled"]);

export const isClosedStatus = (status: string): boolean => CLOSED_STATUSES.has(status);

export function capToSlots<T>(
  items: ReadonlyArray<T>,
  slots: number,
): { readonly shown: ReadonlyArray<T>; readonly hidden: number } {
  if (items.length <= slots) return { shown: items, hidden: 0 };
  const visible = slots - 1;
  return { shown: items.slice(0, visible), hidden: items.length - visible };
}

function isDelegatedIssue(
  issue: TodoBoardIssue,
  childrenByParent: Map<string, Array<TodoBoardIssue>>,
) {
  if (issue.status !== "done") return false;
  const children = childrenByParent.get(issue.id);
  if (children === undefined) return false;
  return children.some((child) => !isClosedStatus(child.status));
}

const BOARD_STATUS_LABELS: Record<BoardStatus, string> = {
  backlog: "Backlog",
  doing: "Doing",
  read: "Read",
  blocked: "Blocked",
  done: "Done",
  cancelled: "Cancelled",
};

export const BOARD_STATUS_GLYPHS: Record<BoardStatus, string> = {
  backlog: "○",
  read: "◐",
  doing: "▶",
  blocked: "⛔",
  done: "✓",
  cancelled: "✕",
};

const BOARD_STATUS_COLOUR_CLASSES: Record<BoardStatus, string> = {
  backlog: "text-muted-foreground",
  read: "text-info",
  doing: "text-primary",
  blocked: "text-error",
  done: "text-success",
  cancelled: "text-muted-foreground",
};

const isBoardStatus = (status: string): status is BoardStatus =>
  (BOARD_STATUS_ORDER as readonly string[]).includes(status);

export function boardStatusLabel(status: string): string {
  return isBoardStatus(status) ? BOARD_STATUS_LABELS[status] : status;
}

export function boardStatusGlyph(status: string): string {
  return isBoardStatus(status) ? BOARD_STATUS_GLYPHS[status] : BOARD_STATUS_GLYPHS.backlog;
}

export function boardStatusColourClass(status: string): string {
  return isBoardStatus(status)
    ? BOARD_STATUS_COLOUR_CLASSES[status]
    : BOARD_STATUS_COLOUR_CLASSES.backlog;
}

export const BOARD_SORT_OPTIONS = [
  { value: "updated-desc", label: msg("Recently updated") },
  { value: "created-desc", label: msg("Newest first") },
  { value: "created-asc", label: msg("Oldest first") },
  { value: "id-asc", label: msg("Ticket id") },
] as const;
export type BoardSortOrder = (typeof BOARD_SORT_OPTIONS)[number]["value"];

const isBoardSortOrder = (value: string): value is BoardSortOrder =>
  BOARD_SORT_OPTIONS.some((option) => option.value === value);

export type BoardQuestionBadge = "human" | "open" | null;

export function boardQuestionBadge(issue: TodoBoardIssue): BoardQuestionBadge {
  if (issue.sections.openQuestions.hasHumanOpen) return "human";
  if (issue.sections.openQuestions.hasOpen) return "open";
  return null;
}

export type BoardSectionBadgeState = "filled" | "hollow" | "ghost";

export interface BoardSectionBadge {
  readonly label: string;
  readonly state: BoardSectionBadgeState;
  readonly title: string;
}

function boardSectionBadge(label: string, content: boolean, marker: boolean): BoardSectionBadge {
  const state: BoardSectionBadgeState = content ? "filled" : marker ? "hollow" : "ghost";
  const stateText = content
    ? marker
      ? "done and recorded"
      : "written"
    : marker
      ? "marked complete, no content"
      : "not started";
  return { label, state, title: `${label}: ${stateText}` };
}

export function boardSectionBadges(issue: TodoBoardIssue): ReadonlyArray<BoardSectionBadge> {
  const { sections } = issue;
  return [
    boardSectionBadge("B", sections.brief.content, false),
    boardSectionBadge("R", sections.reading.content, sections.reading.marker),
    boardSectionBadge("D", sections.doing.content, sections.doing.marker),
    boardSectionBadge("Log", sections.log.content, false),
  ];
}

export function boardTags(issues: ReadonlyArray<TodoBoardIssue>): Array<string> {
  const tags = new Set<string>();
  for (const issue of issues) {
    for (const tag of issue.tags) tags.add(tag);
  }
  return [...tags].sort((left, right) => left.localeCompare(right));
}

export function filterIssuesByTag(
  issues: ReadonlyArray<TodoBoardIssue>,
  tag: string | null,
): Array<TodoBoardIssue> {
  if (tag === null) return [...issues];
  return issues.filter((issue) => issue.tags.includes(tag));
}

const COMMON_TAG_QUICK_FILTER_CAP = 8;
const COMMON_TAG_RECENCY_HALF_LIFE_DAYS = 14;
const BOARD_SHORT_ID_LENGTH = 5;

export function parseTagSpec(spec: string): Array<string> {
  return spec
    .split(",")
    .map((term) => term.trim())
    .filter((term) => term.length > 0);
}

export function matchesTagSpec(tags: ReadonlyArray<string>, terms: ReadonlyArray<string>): boolean {
  if (terms.length === 0) return true;
  const lowered = tags.map((tag) => tag.toLowerCase());
  return terms.every((term) => lowered.includes(term.toLowerCase()));
}

function matchesEpicFilter(tags: ReadonlyArray<string>, epic: string): boolean {
  return epic.length === 0 || matchesTagSpec(tags, [epic]);
}

export function toggleEpicFilter(epic: string, currentEpic: string): string {
  return epic.toLowerCase() === currentEpic.toLowerCase() ? "" : epic;
}

export function matchesIssueFreeText(issue: TodoBoardIssue, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return true;
  if (issue.tags.some((tag) => tag.toLowerCase().includes(needle))) return true;
  return issue.id.slice(0, BOARD_SHORT_ID_LENGTH).toLowerCase().includes(needle);
}

export function toggleTagSpecTerm(term: string, spec: string): string {
  const terms = parseTagSpec(spec);
  const lowered = term.toLowerCase();
  const next = terms.some((entry) => entry.toLowerCase() === lowered)
    ? terms.filter((entry) => entry.toLowerCase() !== lowered)
    : [...terms, term];
  return next.join(",");
}

export function isBoardFilterActive(uiState: {
  readonly tagSpec: string;
  readonly query: string;
  readonly epic?: string;
}): boolean {
  return (
    parseTagSpec(uiState.tagSpec).length > 0 ||
    uiState.query.trim().length > 0 ||
    (uiState.epic ?? "").length > 0
  );
}

export function isQuickFilterActive(
  label: string,
  uiState: {
    readonly tagSpec?: string | null;
    readonly query?: string;
    readonly epic?: string;
  },
): boolean {
  const needle = label.toLowerCase();
  if ((uiState.epic ?? "").toLowerCase() === needle) return true;
  if (parseTagSpec(uiState.tagSpec ?? "").some((term) => term.toLowerCase() === needle)) {
    return true;
  }
  const query = (uiState.query ?? "").trim().toLowerCase();
  return query.length > 0 && needle.includes(query);
}

export interface BoardEpicQuickFilter {
  readonly epic: string;
  readonly hue: number | null;
}

export function boardEpicQuickFilters(
  issues: ReadonlyArray<TodoBoardIssue>,
): Array<BoardEpicQuickFilter> {
  return [...epicRootIssues(issues)].map(([epic, issue]) => ({ epic, hue: issue.rootHue }));
}

export function boardCommonTagQuickFilters(issues: ReadonlyArray<TodoBoardIssue>): Array<string> {
  const excluded = new Set<string>([EPIC_MARKER_TAG]);
  for (const epic of boardEpicQuickFilters(issues)) excluded.add(epic.epic.toLowerCase());
  const reference = issues.reduce((max, issue) => (issue.updated > max ? issue.updated : max), "");
  const referenceMs = Date.parse(reference);
  const scores = new Map<string, number>();
  for (const issue of issues) {
    const updatedMs = Date.parse(issue.updated);
    const ageDays =
      Number.isNaN(updatedMs) || Number.isNaN(referenceMs)
        ? null
        : Math.max(0, (referenceMs - updatedMs) / 86_400_000);
    const weight = 1 + (ageDays === null ? 0 : 2 ** (-ageDays / COMMON_TAG_RECENCY_HALF_LIFE_DAYS));
    for (const tag of issue.tags) {
      if (excluded.has(tag.toLowerCase())) continue;
      scores.set(tag, (scores.get(tag) ?? 0) + weight);
    }
  }
  return [...scores.entries()]
    .sort(
      ([leftTag, leftScore], [rightTag, rightScore]) =>
        rightScore - leftScore || leftTag.localeCompare(rightTag),
    )
    .slice(0, COMMON_TAG_QUICK_FILTER_CAP)
    .map(([tag]) => tag);
}

function expandTagFilterAncestors<Issue extends TodoBoardIssue>(
  matched: ReadonlyArray<Issue>,
  issuesById: Map<string, Issue>,
): Array<Issue> {
  const seen = new Set<string>();
  const expanded: Array<Issue> = [];
  const addOnce = (issue: Issue) => {
    if (seen.has(issue.id)) return;
    seen.add(issue.id);
    expanded.push(issue);
  };
  for (const issue of matched) addOnce(issue);
  for (const issue of matched) {
    let current = issue;
    while (current.parentId !== null) {
      const parent = issuesById.get(current.parentId);
      if (parent === undefined || seen.has(parent.id)) break;
      addOnce(parent);
      current = parent;
    }
  }
  return expanded;
}

export function sortBoardIssues<Issue extends TodoBoardIssue>(
  issues: ReadonlyArray<Issue>,
  order: BoardSortOrder,
): Array<Issue> {
  const comparators: Record<
    BoardSortOrder,
    (left: TodoBoardIssue, right: TodoBoardIssue) => number
  > = {
    "updated-desc": (left, right) =>
      right.updated.localeCompare(left.updated) || left.id.localeCompare(right.id),
    "created-desc": (left, right) =>
      right.created.localeCompare(left.created) || left.id.localeCompare(right.id),
    "created-asc": (left, right) =>
      left.created.localeCompare(right.created) || left.id.localeCompare(right.id),
    "id-asc": (left, right) => left.id.localeCompare(right.id),
  };
  const compare = comparators[order];
  return [...issues].sort(compare);
}

export function buildBlockedByIndex(
  issues: ReadonlyArray<TodoBoardIssue>,
): Map<string, Array<string>> {
  const blockedBy = new Map<string, Array<string>>();
  for (const issue of issues) {
    for (const target of issue.links.blocks) {
      const blockers = blockedBy.get(target);
      if (blockers === undefined) {
        blockedBy.set(target, [issue.id]);
      } else if (!blockers.includes(issue.id)) {
        blockers.push(issue.id);
      }
    }
  }
  return blockedBy;
}

export interface BoardCardRelation {
  readonly id: string;
  readonly title: string;
  readonly closed: boolean;
}

export interface BoardCardViewModel {
  readonly issue: TodoBoardIssue;
  readonly isRoot: boolean;
  readonly hue: number | null;
  readonly tinted: boolean;
  readonly glyph: string;
  readonly statusLabel: string;
  readonly colourClass: string;
  readonly badge: BoardQuestionBadge;
  readonly badges: ReadonlyArray<BoardSectionBadge>;
  readonly parent: BoardCardRelation | null;
  readonly blockedBy: ReadonlyArray<BoardCardRelation>;
  readonly blocks: ReadonlyArray<BoardCardRelation>;
  readonly children: ReadonlyArray<BoardCardRelation>;
}

export interface BoardColumnViewModel {
  readonly status: string;
  readonly label: string;
  readonly cards: ReadonlyArray<BoardCardViewModel>;
}

export interface BoardViewModel {
  readonly root: string;
  readonly repoName: string;
  readonly tags: ReadonlyArray<string>;
  readonly epics: ReadonlyArray<BoardEpicQuickFilter>;
  readonly commonTags: ReadonlyArray<string>;
  readonly columns: ReadonlyArray<BoardColumnViewModel>;
}

export const EMPTY_BOARD_SNAPSHOT: TodoBoardOutline = {
  root: "",
  repoName: "",
  issues: [],
  sequence: [],
};

export function reuseUnchangedIssues(
  previous: TodoBoardOutline | null,
  next: TodoBoardOutline,
): TodoBoardOutline {
  if (previous === null) return next;
  const previousByPath = new Map(
    previous.issues.map((issue) => [issue.markerPath, issue] as const),
  );
  return {
    ...next,
    issues: next.issues.map((issue) => {
      const known = previousByPath.get(issue.markerPath);
      return known !== undefined && Equal.equals(known, issue) ? known : issue;
    }),
  };
}

export function cardHueStyle(issue: TodoBoardIssue): Record<string, string> {
  return issue.rootHue === null ? {} : { "--card-hue": String(issue.rootHue) };
}

function toRelation(related: TodoBoardIssue): BoardCardRelation {
  return { id: related.id, title: related.title, closed: isClosedStatus(related.status) };
}

function toBlockedRelation(id: string, issuesById: Map<string, TodoBoardIssue>): BoardCardRelation {
  const target = issuesById.get(id);
  return target === undefined ? { id, title: id, closed: false } : toRelation(target);
}

const sameRelations = (
  left: ReadonlyArray<BoardCardRelation>,
  right: ReadonlyArray<BoardCardRelation>,
): boolean =>
  left.length === right.length &&
  left.every((relation, index) => {
    const other = right[index];
    return (
      relation.id === other?.id &&
      relation.title === other.title &&
      relation.closed === other.closed
    );
  });

const builtCards = new WeakMap<TodoBoardIssue, BoardCardViewModel>();

function reuseBuiltCard(next: BoardCardViewModel): BoardCardViewModel {
  const built = builtCards.get(next.issue);
  if (
    built !== undefined &&
    sameRelations(
      built.parent === null ? [] : [built.parent],
      next.parent === null ? [] : [next.parent],
    ) &&
    sameRelations(built.blockedBy, next.blockedBy) &&
    sameRelations(built.blocks, next.blocks) &&
    sameRelations(built.children, next.children)
  ) {
    return built;
  }
  builtCards.set(next.issue, next);
  return next;
}

function toCard(
  issue: TodoBoardIssue,
  issuesById: Map<string, TodoBoardIssue>,
  blockedByIndex: Map<string, Array<string>>,
  childrenByParent: Map<string, Array<TodoBoardIssue>>,
): BoardCardViewModel {
  const blockerIds = blockedByIndex.get(issue.id) ?? [];
  const parent = issue.parentId === null ? null : (issuesById.get(issue.parentId) ?? null);
  return reuseBuiltCard({
    issue,
    isRoot: issue.parentId === null,
    hue: issue.rootHue,
    tinted: issue.rootHue !== null && issue.status !== "blocked",
    glyph: boardStatusGlyph(issue.status),
    statusLabel: boardStatusLabel(issue.status),
    colourClass: boardStatusColourClass(issue.status),
    badge: boardQuestionBadge(issue),
    badges: boardSectionBadges(issue),
    parent: parent === null ? null : toRelation(parent),
    blockedBy: blockerIds.flatMap((id) => {
      const blocker = issuesById.get(id);
      return blocker === undefined ? [] : [toRelation(blocker)];
    }),
    blocks: [...new Set(issue.links.blocks)].map((id) => toBlockedRelation(id, issuesById)),
    children: (childrenByParent.get(issue.id) ?? []).map(toRelation),
  });
}

export interface BoardFilterUiState {
  readonly tag?: string | null;
  readonly tagSpec?: string | null;
  readonly query?: string;
  readonly epic?: string;
}

type BoardFilterAndSort = {
  readonly tag: string | null;
  readonly sort: BoardSortOrder;
} & BoardFilterUiState;

export function boardFilterMatcher(
  uiState: BoardFilterUiState,
): (issue: TodoBoardIssue) => boolean {
  const tag = uiState.tag ?? null;
  const epic = uiState.epic ?? "";
  const specTerms = parseTagSpec(uiState.tagSpec ?? "");
  const query = uiState.query ?? "";
  return (issue) =>
    (tag === null || issue.tags.includes(tag)) &&
    matchesEpicFilter(issue.tags, epic) &&
    matchesTagSpec(issue.tags, specTerms) &&
    matchesIssueFreeText(issue, query);
}

function filterAndSortIssues<Issue extends TodoBoardIssue>(
  issues: ReadonlyArray<Issue>,
  uiState: BoardFilterAndSort,
): Array<Issue> {
  const issuesById = new Map(issues.map((issue) => [issue.id, issue] as const));
  const matched = issues.filter(boardFilterMatcher(uiState));
  return sortBoardIssues(expandTagFilterAncestors(matched, issuesById), uiState.sort);
}

export function filterArchiveGroups(
  groups: ReadonlyArray<TodoArchiveGroup>,
  uiState: BoardFilterAndSort,
): Array<TodoArchiveGroup> {
  const shown = groups.flatMap((group) => {
    const issues = filterAndSortIssues(group.snapshot.issues, uiState);
    return issues.length === 0 ? [] : [{ ...group, snapshot: { ...group.snapshot, issues } }];
  });
  const rootRank = new Map(
    sortBoardIssues(
      shown.flatMap((group) => (group.rootIssue === null ? [] : [group.rootIssue])),
      uiState.sort,
    ).map((root, rank) => [root.id, rank] as const),
  );
  const rankOf = (group: TodoArchiveGroup) =>
    group.rootIssue === null ? null : (rootRank.get(group.rootIssue.id) ?? null);
  return shown.sort((left, right) => {
    const leftRank = rankOf(left);
    const rightRank = rankOf(right);
    if (leftRank === null || rightRank === null) {
      return Number(leftRank === null) - Number(rightRank === null);
    }
    return leftRank - rightRank;
  });
}

export function buildBoardViewModel(
  snapshot: TodoBoardOutline,
  uiState: BoardFilterAndSort,
): BoardViewModel {
  const issuesById = new Map(snapshot.issues.map((issue) => [issue.id, issue] as const));
  const blockedByIndex = buildBlockedByIndex(snapshot.issues);
  const childrenByParent = buildChildIssuesIndex(snapshot.issues);
  const visible = filterAndSortIssues(snapshot.issues, uiState);
  const grouped = new Map<string, Array<TodoBoardIssue>>();
  for (const issue of visible) {
    const column = isDelegatedIssue(issue, childrenByParent) ? "delegated" : issue.status;
    const cards = grouped.get(column);
    if (cards === undefined) {
      grouped.set(column, [issue]);
    } else {
      cards.push(issue);
    }
  }
  const known: ReadonlyArray<string> = BOARD_COLUMN_ORDER;
  const extra = [...grouped.keys()]
    .filter((status) => !isBoardStatus(status) && status !== "delegated")
    .sort((left, right) => left.localeCompare(right));
  return {
    root: snapshot.root,
    repoName: snapshot.repoName,
    tags: boardTags(snapshot.issues),
    epics: boardEpicQuickFilters(snapshot.issues),
    commonTags: boardCommonTagQuickFilters(snapshot.issues),
    columns: [...known, ...extra].map((status) => ({
      status,
      label: BOARD_COLUMN_LABELS[status] ?? status,
      cards: (grouped.get(status) ?? []).map((issue) =>
        toCard(issue, issuesById, blockedByIndex, childrenByParent),
      ),
    })),
  };
}

function buildChildIssuesIndex(
  issues: ReadonlyArray<TodoBoardIssue>,
): Map<string, Array<TodoBoardIssue>> {
  const childrenByParent = new Map<string, Array<TodoBoardIssue>>();
  for (const issue of issues) {
    if (issue.parentId === null) continue;
    const siblings = childrenByParent.get(issue.parentId);
    if (siblings === undefined) {
      childrenByParent.set(issue.parentId, [issue]);
    } else {
      siblings.push(issue);
    }
  }
  return childrenByParent;
}

function subtreeOf(
  root: TodoBoardIssue,
  childrenByParent: Map<string, Array<TodoBoardIssue>>,
): Array<TodoBoardIssue> {
  const members: Array<TodoBoardIssue> = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    members.push(current);
    const children = childrenByParent.get(current.id);
    if (children !== undefined) stack.push(...children);
  }
  return members;
}

export function boardArchiveEligibleSubtrees(
  issues: ReadonlyArray<TodoBoardIssue>,
): Array<TodoBoardIssue> {
  const childrenByParent = buildChildIssuesIndex(issues);
  return issues.filter((issue) =>
    subtreeOf(issue, childrenByParent).every((member) => isClosedStatus(member.status)),
  );
}

export function boardArchiveSweepCandidates(
  issues: ReadonlyArray<TodoBoardIssue>,
): Array<TodoBoardIssue> {
  return boardArchiveEligibleSubtrees(issues).filter((issue) => issue.depth === 0);
}

export { isBoardSortOrder };
