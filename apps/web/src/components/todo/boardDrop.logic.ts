import { TodoBoardError } from "@t3tools/contracts/todoBoard";
import * as Schema from "effect/Schema";

export type BoardDropActionMode = "read" | "doing";

export type BoardDropSpeed = "confirm" | "now" | "status-only" | "force";

export type BoardDropAction =
  | { readonly kind: "noop" }
  | { readonly kind: "status"; readonly status: string; readonly force?: true }
  | { readonly kind: "dispatch"; readonly mode: BoardDropActionMode };

export const BOARD_PIPELINE_STEPS = [
  "investigate",
  "implement",
  "verify",
  "review",
  "honesty",
] as const;

const BOARD_DISPATCH_STATUSES: ReadonlySet<string> = new Set(["read", "doing"]);

const BOARD_ROLLUP_STATUSES: ReadonlySet<string> = new Set(["done", "cancelled"]);

const BOARD_DELEGATED_COLUMN = "delegated";

const BOARD_DELEGATED_STORED_STATUS = "done";

export function resolveBoardDropAction(
  sourceStatus: string,
  droppedColumn: string,
  speed: BoardDropSpeed,
): BoardDropAction {
  const targetStatus =
    droppedColumn === BOARD_DELEGATED_COLUMN ? BOARD_DELEGATED_STORED_STATUS : droppedColumn;
  if (sourceStatus === targetStatus) return { kind: "noop" };
  if (speed === "force") return { kind: "status", status: targetStatus, force: true };
  if (speed === "status-only") return { kind: "status", status: targetStatus };
  if (BOARD_DISPATCH_STATUSES.has(targetStatus)) {
    return { kind: "dispatch", mode: targetStatus as BoardDropActionMode };
  }
  return { kind: "status", status: targetStatus };
}

const isTodoBoardError = Schema.is(TodoBoardError);

const OPEN_CHILDREN_FORCE_HINT = /\nUse -Force to override\.$/;

export function isOpenChildrenRefusal(failure: unknown): boolean {
  return isTodoBoardError(failure) && failure.failure === "open_children";
}

export function composeBoardRefusalDescription(message: string): string {
  return message.replace(OPEN_CHILDREN_FORCE_HINT, "");
}

export function composeBoardDispatchPrompt(
  issueId: string,
  mode: BoardDropActionMode,
  notes: string | null | undefined,
): string {
  const verb = mode === "doing" ? "do" : "read";
  const base = `/todo -${verb} ${issueId}`;
  const trimmedNotes = notes?.trim() ?? "";
  return trimmedNotes.length > 0 ? `${base}\n\n${trimmedNotes}` : base;
}

export type BoardNewTaskHints = {
  readonly column?: string | null | undefined;
  readonly tag?: string | null | undefined;
};

export const BOARD_NEW_TASK_DISPATCH_KEY = "__new__";

const BOARD_NEW_TASK_TITLE_LIMIT = 60;

export function composeBoardNewTaskPrompt(
  ideaText: string,
  hints?: BoardNewTaskHints,
): string | null {
  const idea = ideaText.trim();
  if (idea.length === 0) return null;
  const hintLines: string[] = [];
  const column = hints?.column?.trim() ?? "";
  const tag = hints?.tag?.trim() ?? "";
  if (column.length > 0) hintLines.push(`column: ${column}`);
  if (tag.length > 0) hintLines.push(`tag: ${tag}`);
  const hintBlock = hintLines.length > 0 ? `\n\n${hintLines.join("\n")}` : "";
  return `/todo new\n\n${idea}${hintBlock}`;
}

export function composeBoardNewTaskTitle(ideaText: string): string {
  const idea = ideaText.replace(/\s+/g, " ").trim();
  if (idea.length === 0) return "todo new";
  return idea.slice(0, BOARD_NEW_TASK_TITLE_LIMIT);
}

export function boardStatusRollup(
  issue: { readonly id: string; readonly parentId: string | null },
  status: string,
): { readonly status: string; readonly text: string } | null {
  if (issue.parentId === null) return null;
  if (!BOARD_ROLLUP_STATUSES.has(status)) return null;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- persisted ticket note read by agents, stays English
  return { status, text: `Dropped to ${status} from the board` };
}

export type BoardDispatchProgress = "starting" | "running" | "settled";

export function boardDispatchProgress(
  shell:
    | {
        readonly status: string;
        readonly activityRunStatus?:
          | "preparing"
          | "starting"
          | "running"
          | "waiting"
          | null
          | undefined;
      }
    | null
    | undefined,
): BoardDispatchProgress {
  if (shell === undefined || shell === null) return "starting";
  if (
    shell.status === "preparing" ||
    shell.status === "queued" ||
    shell.status === "starting" ||
    shell.status === "running" ||
    shell.status === "waiting"
  ) {
    return "running";
  }
  if (shell.activityRunStatus === "running") return "running";
  return "settled";
}
