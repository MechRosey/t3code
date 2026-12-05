import * as Schema from "effect/Schema";

import type { BoardIssue } from "./frontmatter.ts";
import {
  BOARD_STATUSES,
  canonicalStatus,
  isKnownStatus,
  LINK_TYPES,
  type BoardLinkType,
} from "./vocabulary.ts";
import { resolveLinkId } from "./issues.ts";
import { isClosedStatus } from "./sequence.ts";

export type BoardRuleFailure =
  | "invalid_status"
  | "invalid_link_type"
  | "open_children"
  | "subtree_open"
  | "no_parent"
  | "conflict";

export class BoardRuleError extends Schema.TaggedError<BoardRuleError>()("BoardRuleError", {
  failure: Schema.Literals([
    "invalid_status",
    "invalid_link_type",
    "open_children",
    "subtree_open",
    "no_parent",
    "conflict",
  ]),
  message: Schema.String,
}) {}

const withUpdated = (issue: BoardIssue, now: string): BoardIssue => ({
  fm: { ...issue.fm, updated: now },
  body: issue.body,
});

export const applyStatus = (
  issue: BoardIssue,
  args: { status: string },
  now: string,
): BoardIssue => {
  if (!isKnownStatus(args.status)) {
    throw new BoardRuleError({
      failure: "invalid_status",
      message: `Invalid status '${args.status}'. Allowed: ${BOARD_STATUSES.join(", ")}.`,
    });
  }
  const next = withUpdated(issue, now);
  next.fm.status = canonicalStatus(args.status);
  return next;
};

export const assertStatusChildrenGuard = (
  typedId: string,
  targetStatus: string,
  directChildren: ReadonlyArray<{ id: string; status: string }>,
  force: boolean | undefined,
): void => {
  const canonical = canonicalStatus(targetStatus);
  if (canonical !== "cancelled") return;
  if (force) return;
  const open = directChildren.filter((child) => !["done", "cancelled"].includes(child.status));
  if (open.length > 0) {
    const list = open.map((child) => `  ${child.id} [${child.status}]`).join("\n");
    throw new BoardRuleError({
      failure: "open_children",
      message: `Cannot set ${typedId} to ${canonical} - it has open children:\n${list}\nUse -Force to override.`,
    });
  }
};

export const assertSubtreeClosed = (
  typedId: string,
  members: ReadonlyArray<{ id: string; status: string }>,
): void => {
  const open = members.filter((member) => !["done", "cancelled"].includes(member.status));
  if (open.length > 0) {
    const list = open.map((member) => `  ${member.id} [${member.status}]`).join("\n");
    throw new BoardRuleError({
      failure: "subtree_open",
      message: `Cannot archive ${typedId} - subtree has open issues:\n${list}`,
    });
  }
};

const PATH_SEPARATOR = "/";
const ROOT_HUE_PALETTE: ReadonlyArray<number> = [
  0, 60, 120, 180, 240, 300, 30, 90, 150, 210, 270, 330,
];
const FULL_CIRCLE_DEGREES = 360;

export interface SubtreeMember {
  readonly rel: string;
  readonly status: string;
}

export interface DeparentMove {
  readonly fromRel: string;
  readonly toRel: string;
}

const relDepth = (rel: string): number => rel.split(PATH_SEPARATOR).length;

const parentRel = (rel: string): string =>
  rel.split(PATH_SEPARATOR).slice(0, -1).join(PATH_SEPARATOR);

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const openSubtreeCloseOrder = (members: ReadonlyArray<SubtreeMember>): Array<string> =>
  members
    .filter((member) => !isClosedStatus(member.status))
    .map((member) => member.rel)
    .toSorted((a, b) => relDepth(b) - relDepth(a) || compareText(a, b));

export const planDeparentMoves = (
  targetRel: string,
  members: ReadonlyArray<SubtreeMember>,
): Array<DeparentMove> => {
  const childPrefix = `${targetRel}${PATH_SEPARATOR}`;
  const destinationParent = parentRel(targetRel);
  return members
    .filter((member) => member.rel.startsWith(childPrefix))
    .filter((member) => !member.rel.slice(childPrefix.length).includes(PATH_SEPARATOR))
    .filter((member) => !isClosedStatus(member.status))
    .map((member) => {
      const name = member.rel.slice(childPrefix.length);
      return {
        fromRel: member.rel,
        toRel: destinationParent === "" ? name : `${destinationParent}${PATH_SEPARATOR}${name}`,
      };
    });
};

export const assertDeparentDestinationsFree = (
  moves: ReadonlyArray<DeparentMove>,
  occupiedRels: ReadonlySet<string>,
): void => {
  const taken = moves.filter((move) => occupiedRels.has(move.toRel));
  if (taken.length > 0) {
    const list = taken.map(
      (move) => `Cannot deparent ${move.fromRel} - ${move.toRel} already exists.`,
    );
    throw new BoardRuleError({ failure: "conflict", message: list.join("\n") });
  }
};

export const nextRootHue = (existingHues: ReadonlyArray<number>): number => {
  const unused = ROOT_HUE_PALETTE.find((hue) => !existingHues.includes(hue));
  if (unused !== undefined) return unused;
  const sorted = existingHues.toSorted((a, b) => a - b);
  let widestGap = -1;
  let widestMidpoint = 0;
  sorted.forEach((lower, index) => {
    const upper = sorted[index + 1] ?? (sorted[0] ?? 0) + FULL_CIRCLE_DEGREES;
    if (upper - lower > widestGap) {
      widestGap = upper - lower;
      widestMidpoint = Math.floor((lower + upper) / 2) % FULL_CIRCLE_DEGREES;
    }
  });
  return widestMidpoint;
};

export const applyDepthColour = (
  issue: BoardIssue,
  depth: number,
  existingRootHues: ReadonlyArray<number>,
  now: string,
): BoardIssue => {
  const hasColour = issue.fm.colour !== undefined && issue.fm.colour !== "";
  const isRoot = depth === 0;
  if (isRoot === hasColour) return issue;
  const next = withUpdated(issue, now);
  next.fm.colour = isRoot ? String(nextRootHue(existingRootHues)) : undefined;
  return next;
};

const addLogEntry = (body: string, entry: string): string => {
  const trimmed = body.replace(/\s+$/, "");
  if (/^##\s+Log\s*$/m.test(trimmed)) {
    return `${trimmed}\n\n${entry}\n`;
  }
  return `${trimmed}\n\n## Log\n\n${entry}\n`;
};

export const applyComment = (
  issue: BoardIssue,
  args: { text: string; by?: string },
  stamp: string,
  now: string,
): BoardIssue => {
  const entry = args.by
    ? `- **${stamp}** [${args.by}] ${args.text}`
    : `- **${stamp}** ${args.text}`;
  return { fm: { ...withUpdated(issue, now).fm }, body: addLogEntry(issue.body, entry) };
};

export const applyTag = (
  issue: BoardIssue,
  args: { tag: string; remove?: boolean },
  now: string,
): BoardIssue => {
  const next = withUpdated(issue, now);
  if (args.remove) {
    const removed = args.tag.toLowerCase();
    next.fm.tags = next.fm.tags.filter((tag) => tag.toLowerCase() !== removed);
    return next;
  }
  if (!next.fm.tags.some((tag) => tag.toLowerCase() === args.tag.toLowerCase())) {
    next.fm.tags = [...next.fm.tags, args.tag];
  }
  return next;
};

export const applyLink = (
  issue: BoardIssue,
  args: { type: string; target: string; remove?: boolean },
  now: string,
  knownIds: readonly string[],
  canonicalTargetId: string | undefined,
): BoardIssue => {
  if (!(LINK_TYPES as readonly string[]).includes(args.type)) {
    throw new BoardRuleError({
      failure: "invalid_link_type",
      message: `Invalid link type '${args.type}'. Allowed: ${LINK_TYPES.join(", ")}.`,
    });
  }
  const linkType = args.type as BoardLinkType;
  const next = withUpdated(issue, now);
  let existing = [...next.fm.links[linkType]];
  if (args.remove) {
    const resolvedTarget = resolveLinkId(args.target, knownIds);
    existing = existing.filter((ref) => resolveLinkId(ref, knownIds) !== resolvedTarget);
  } else {
    const resolvedTarget = resolveLinkId(args.target, knownIds);
    const resolvedExisting = existing.map((ref) => resolveLinkId(ref, knownIds));
    const alreadyLinked = resolvedExisting.some(
      (ref) => ref.toLowerCase() === resolvedTarget.toLowerCase(),
    );
    if (!alreadyLinked && canonicalTargetId !== undefined) {
      existing = [...existing, canonicalTargetId];
    }
  }
  next.fm.links = { ...next.fm.links, [linkType]: existing };
  return next;
};

const CHILD_RESOLUTIONS_HEADING = /^##\s+Child\s+resolutions\s*$/;
const ANY_HEADING = /^##\s/;

const addChildResolution = (
  body: string,
  childId: string,
  childTitle: string,
  status: string,
  text: string,
): string => {
  const entry = `- child ${childId} (${childTitle}) ${status}: ${text}`;
  const escapedChildId = childId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const childPattern = new RegExp(`^- child ${escapedChildId}\\b`);
  const lines = body.split(/\r?\n/);
  const join = (parts: Array<string>): string => {
    const result = parts.join("\n");
    return result.endsWith("\n") ? result : `${result}\n`;
  };

  let childIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (CHILD_RESOLUTIONS_HEADING.test(lines[i] ?? "")) {
      childIdx = i;
      break;
    }
  }

  if (childIdx >= 0) {
    let endIdx = lines.length;
    for (let j = childIdx + 1; j < lines.length; j++) {
      if (ANY_HEADING.test(lines[j] ?? "")) {
        endIdx = j;
        break;
      }
    }
    let inserted = false;
    for (let k = childIdx + 1; k < endIdx; k++) {
      if (childPattern.test(lines[k] ?? "")) {
        lines[k] = entry;
        inserted = true;
        break;
      }
    }
    if (!inserted) {
      lines.splice(endIdx, 0, entry);
    }
    return join(lines);
  }

  let logIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+Log\s*$/.test(lines[i] ?? "")) {
      logIdx = i;
      break;
    }
  }

  if (logIdx >= 0) {
    const newLines = lines.slice(0, logIdx);
    if (newLines.length > 0 && newLines[newLines.length - 1] !== "") {
      newLines.push("");
    }
    newLines.push("## Child resolutions", entry, "");
    return join([...newLines, ...lines.slice(logIdx)]);
  }

  const trimmed = body.replace(/\s+$/, "");
  if (trimmed === "") {
    return join(["## Child resolutions", entry]);
  }
  const trimmedLines = trimmed.split(/\r?\n/);
  const newLines = [...trimmedLines];
  if (newLines.length > 0 && newLines[newLines.length - 1] !== "") {
    newLines.push("");
  }
  newLines.push("## Child resolutions", entry);
  return join(newLines);
};

export const applyRollup = (
  parent: BoardIssue,
  child: { id: string; title: string },
  args: { status: string; text: string },
  now: string,
): BoardIssue => {
  const next = withUpdated(parent, now);
  next.body = addChildResolution(parent.body, child.id, child.title, args.status, args.text);
  return next;
};
