import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
} from "@t3tools/contracts/providerPolicy";
import {
  type CommandId,
  type EnvironmentId,
  type MessageId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type ServerProvider } from "@t3tools/contracts/server";
import { type TodoBoardOpenChildrenMode, type TodoBoardIssue } from "@t3tools/contracts/todoBoard";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { classifyTodoBoardFailure } from "@t3tools/client-runtime/state/todo-board-status";
import { DndContext, useDroppable, type DragEndEvent } from "@dnd-kit/core";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowDownUpIcon,
  Maximize2Icon,
  Minimize2Icon,
  NetworkIcon,
  PlusIcon,
  TagIcon,
  TriangleAlertIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { newCommandId, newMessageId, newThreadId } from "~/lib/utils";
import { resolveAppModelSelectionState } from "~/modelSelection";
import { NO_PROVIDER_MODEL_SELECTION } from "~/providerInstances";
import { useRightPanelStore } from "../../rightPanelStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useEnvironmentQuery } from "../../state/query";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { todoBoardMutate, todoBoardSubscribe, todoIssueBody } from "../../state/todoBoard";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Textarea } from "../ui/textarea";
import { BoardOverflowMenu } from "./BoardOverflowMenu";
import { BoardDraggableCard, BoardDragPreview, useBoardDragSensors } from "./BoardCard";
import { BoardColumnMore } from "./BoardColumnMore";
import {
  boardColumnRevealKey,
  boardColumnWindow,
  INITIAL_BOARD_COLUMN_REVEAL,
  revealedCardCount,
  revealMoreCards,
  syncColumnReveal,
} from "./boardColumnWindow.logic";
import { shortBoardId } from "./boardCopy.logic";
import { BoardIssuePane } from "./BoardIssuePane";
import { BoardOpenChildrenDialog } from "./BoardOpenChildrenDialog";
import { BoardSplitLayout, type BoardSplitDetail } from "./BoardSplitLayout";
import {
  boardDispatchProgress,
  BOARD_NEW_TASK_DISPATCH_KEY,
  BOARD_PIPELINE_STEPS,
  boardStatusRollup,
  composeBoardDispatchPrompt,
  composeBoardNewTaskPrompt,
  composeBoardNewTaskTitle,
  composeBoardRefusalDescription,
  isOpenChildrenRefusal,
  resolveBoardDropAction,
  type BoardDispatchProgress,
  type BoardDropActionMode,
} from "./boardDrop.logic";
import {
  BOARD_DISPATCH_FAILURE_CODE,
  BOARD_DISPATCH_STARTED,
  boardDispatchFailureLogFields,
  boardDispatchFailureToast,
  boardStartFailure,
  createBoardDispatchFailure,
  isAddTaskDismissBlocked,
  isAddTaskSubmitDisabled,
  listBoardProjectOptions,
  resolveBoardDispatchTarget,
  runAddAttempt,
  shouldAutoCloseAddTask,
  shouldCloseAddTaskDialog,
  shouldOfferProjectPicker,
  type BoardAddAttempt,
  type BoardAddAttemptIds,
  type BoardDispatchFailure,
  type BoardDispatchOrigin,
  type BoardDispatchResult,
  type BoardProjectOption,
} from "./boardDispatch.logic";
import {
  buildOpenChildrenPrompt,
  openChildrenMutationInput,
  type OpenChildrenPrompt,
} from "./boardOpenChildren.logic";
import { normalizeTagInput } from "./tagForm.logic";
import {
  BOARD_DISPATCH_ACTOR,
  composeThreadAssociationComment,
  resolveThreadAssociation,
} from "./threadAssociation.logic";
import {
  BOARD_SORT_OPTIONS,
  BOARD_STATUS_ORDER,
  boardFilterMatcher,
  buildBoardViewModel,
  EMPTY_BOARD_SNAPSHOT,
  isBoardFilterActive,
  isQuickFilterActive,
  toggleEpicFilter,
  toggleTagSpecTerm,
  type BoardSortOrder,
} from "@t3tools/client-runtime/state/todo-board-view";
import {
  useBoardUiState,
  type BoardDrawerMode,
  type BoardViewKind,
  BOARD_VIEW_OPTIONS,
} from "./boardUiState";
import { ArchiveView } from "./ArchiveView";
import { BoardSequenceStrip } from "./BoardSequenceStrip";
import {
  buildSequenceStrip,
  removeFromSequence,
  resolveBoardDragEnd,
  type BoardSequenceSource,
} from "./boardSequence.logic";
import { useBoardSequence } from "./useBoardSequence";

export interface BoardViewProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly origin?: BoardDispatchOrigin | undefined;
  readonly onOpenFullPage?: (() => void) | undefined;
  readonly onOpenInPanel?: (() => void) | undefined;
  readonly className?: string;
}

const BOARD_SORT_LABELS = new Map(
  BOARD_SORT_OPTIONS.map((option) => [option.value, option.label] as const),
);

const BOARD_TAG_ALL = "\u0000all";

const EMPTY_BOARD_PROVIDERS: ReadonlyArray<ServerProvider> = [];

const EMPTY_BOARD_SEQUENCE_SOURCE: BoardSequenceSource = { sequence: [] };

const currentIsoTimestamp = () => new Date().toISOString();

const BOARD_DISPATCH_FAILED_LOG_MESSAGE = "[todo-board] Dispatch failed";

function BoardColumnCards({
  status,
  children,
}: {
  readonly status: string;
  readonly children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `column:${status}` });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex min-h-16 flex-1 flex-col gap-1.5 overflow-y-auto rounded-md pb-2",
        isOver && "outline-2 outline-dashed outline-primary -outline-offset-4",
      )}
    >
      {children}
    </div>
  );
}

function BoardDropChip({
  dropId,
  ariaLabel,
  icon,
  label,
}: {
  readonly dropId: string;
  readonly ariaLabel: string;
  readonly icon: ReactNode;
  readonly label: string;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: dropId });
  return (
    <span
      ref={setNodeRef}
      aria-label={ariaLabel}
      className={cn(
        "ml-auto inline-flex shrink-0 items-center gap-0.5 rounded-sm px-1 py-0.5 text-4xs font-normal normal-case tracking-normal",
        isOver
          ? "bg-muted text-primary outline-2 outline-dashed outline-primary -outline-offset-2"
          : "bg-muted text-muted-foreground",
      )}
    >
      {icon}
      {label}
    </span>
  );
}

function BoardActionNowTarget({ status }: { readonly status: string }) {
  const gt = useGT();
  return (
    <BoardDropChip
      dropId={`dispatch:${status}`}
      ariaLabel={gt`Drop a card here to action it right away`}
      icon={<ZapIcon className="size-2.5" />}
      label={gt`Action now`}
    />
  );
}

function BoardForceTarget({ status }: { readonly status: string }) {
  const gt = useGT();
  return (
    <BoardDropChip
      dropId={`force:${status}`}
      ariaLabel={gt`Drop a card here to move it even though it has open children`}
      icon={<TriangleAlertIcon className="size-2.5" />}
      label={gt({ context: "drop target, moves a card even though it has open children" })`Force`}
    />
  );
}

function BoardDispatchDialog({
  issue,
  body,
  mode,
  hintDismissed,
  onDismissHint,
  onConfirm,
  onFlipStatus,
  onClose,
}: {
  readonly issue: TodoBoardIssue;
  readonly body: string | null;
  readonly mode: BoardDropActionMode;
  readonly hintDismissed: boolean;
  readonly onDismissHint: () => void;
  readonly onConfirm: (notes: string | null) => void;
  readonly onFlipStatus: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [notes, setNotes] = useState("");
  const verb = mode === "doing" ? "do" : "read";
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>
              Run /todo -<Var>{verb}</Var> <Var>{issue.id}</Var>?
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>Runs the full todo pipeline in its own session on this board's project.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            {body !== null && body.trim().length > 0 ? (
              <div className="max-h-40 overflow-y-auto text-xs whitespace-pre-wrap text-foreground/80">
                {body}
              </div>
            ) : null}
            <div className="text-xs text-muted-foreground">
              <T>
                Pipeline: <Var>{BOARD_PIPELINE_STEPS.join(" -> ")}</Var>
              </T>
            </div>
            {!hintDismissed ? (
              <div className="flex items-start gap-2 rounded-md border border-border/60 bg-muted/40 p-2 text-3xs text-muted-foreground">
                <span className="min-w-0 flex-1">
                  <T>
                    Dropping a card on Read or Doing actions the ticket, not just its column. Use
                    "Just flip status" to move it without running anything.
                  </T>
                </span>
                <Button size="compact" variant="ghost-muted" onClick={onDismissHint}>
                  <T>Don't show this hint again</T>
                </Button>
              </div>
            ) : null}
            <Textarea
              size="sm"
              placeholder={gt`Extra direction for the agent (optional)`}
              aria-label={gt`Dispatch notes`}
              value={notes}
              onChange={(event) => setNotes(event.currentTarget.value)}
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button size="compact" variant="ghost-muted" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button size="compact" variant="outline" onClick={onFlipStatus}>
            <T>Just flip status</T>
          </Button>
          <Button size="compact" onClick={() => onConfirm(notes.trim().length > 0 ? notes : null)}>
            <T>Run now</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

interface BoardAddTaskSubmission {
  readonly idea: string;
  readonly projectId: string | null;
  readonly threadId: ThreadId;
  readonly commandId: CommandId;
  readonly messageId: MessageId;
}

function BoardProjectPicker({
  options,
  value,
  onChange,
}: {
  readonly options: ReadonlyArray<BoardProjectOption>;
  readonly value: string | null;
  readonly onChange: (projectId: string) => void;
}) {
  const gt = useGT();
  const labelById = new Map(options.map((option) => [option.id, option.label] as const));
  return (
    <Select value={value} onValueChange={(next) => next !== null && onChange(next)}>
      <SelectTrigger size="sm" aria-label={gt`Project for the new task`}>
        <SelectValue>
          {(selected: string | null) =>
            selected === null ? gt`Choose a project` : (labelById.get(selected) ?? selected)
          }
        </SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{option.label}</span>
              <span className="truncate font-mono text-3xs text-muted-foreground">
                {option.path}
              </span>
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

const mintAddAttemptIds = (): BoardAddAttemptIds<CommandId, MessageId> => ({
  commandId: newCommandId(),
  messageId: newMessageId(),
});

function BoardAddTaskDialog({
  pending,
  projectOptions,
  onConfirm,
  onClose,
}: {
  readonly pending: boolean;
  readonly projectOptions: ReadonlyArray<BoardProjectOption>;
  readonly onConfirm: (submission: BoardAddTaskSubmission) => Promise<BoardDispatchResult>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [idea, setIdea] = useState("");
  const [threadId] = useState(newThreadId);
  const lastAttempt = useRef<BoardAddAttempt<CommandId, MessageId> | null>(null);
  const [chosenProjectId, setChosenProjectId] = useState<string | null>(null);
  const [failure, setFailure] = useState<BoardDispatchFailure | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const prompt = composeBoardNewTaskPrompt(idea);
  const pickerShown = shouldOfferProjectPicker({
    failure,
    chosenProjectId,
    optionCount: projectOptions.length,
  });
  const submitDisabled = isAddTaskSubmitDisabled({
    hasPrompt: prompt !== null,
    pending,
    submitting,
    pickerShown,
    chosenProjectId,
  });
  const confirmAttempt = async (): Promise<BoardDispatchResult> => {
    const outcome = await runAddAttempt({
      previous: lastAttempt.current,
      prompt: prompt ?? "",
      projectId: chosenProjectId,
      mint: mintAddAttemptIds,
      send: (ids) => onConfirm({ idea, projectId: chosenProjectId, threadId, ...ids }),
    });
    lastAttempt.current = outcome.attempt;
    return outcome.result;
  };
  const submit = async () => {
    setSubmitting(true);
    try {
      const result = await confirmAttempt();
      setFailure(result.status === "failed" ? result : null);
    } finally {
      setSubmitting(false);
    }
  };
  const dismissBlocked = isAddTaskDismissBlocked(submitting);
  return (
    <Dialog open onOpenChange={(open) => (open || dismissBlocked ? undefined : onClose())}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Add a task</T>
          </DialogTitle>
          <DialogDescription>
            <T>Dispatches an agent to compose and record the ticket on this board.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <Textarea
              size="sm"
              autoFocus
              placeholder={gt`Describe the task in a sentence or two`}
              aria-label={gt`New task idea`}
              value={idea}
              onChange={(event) => setIdea(event.currentTarget.value)}
            />
            {pickerShown ? (
              <BoardProjectPicker
                options={projectOptions}
                value={chosenProjectId}
                onChange={setChosenProjectId}
              />
            ) : null}
            {failure !== null ? (
              <p role="alert" className="text-xs text-destructive">
                {failure.message}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button size="compact" variant="ghost-muted" disabled={dismissBlocked} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button size="compact" disabled={submitDisabled} onClick={() => void submit()}>
            <T context="button that dispatches the new task to an agent">Dispatch</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function BoardMenuControl({
  label,
  icon,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly value: string;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button size="compact" variant="ghost-muted" aria-label={label}>
            {icon}
            <span className="max-w-32 truncate">{label}</span>
          </Button>
        }
      />
      <MenuPopup align="start" className="min-w-40">
        <MenuRadioGroup value={value} onValueChange={(next) => onChange(next as string)}>
          {options.map((option) => (
            <MenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function BoardFilterChip({
  label,
  hue,
  active,
  dimmed,
  onClick,
}: {
  readonly label: string;
  readonly hue: number | null;
  readonly active: boolean;
  readonly dimmed: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      style={hue === null ? undefined : ({ "--card-hue": String(hue) } as CSSProperties)}
      className={cn(
        "cursor-pointer rounded-md border px-1.5 py-0.5 font-mono text-3xs leading-4 transition-colors",
        hue === null ? "border-border bg-muted text-muted-foreground" : "board-filter-chip-hued",
        active && "font-semibold outline-2 outline-solid outline-foreground -outline-offset-1",
        dimmed && "opacity-45 hover:opacity-100",
      )}
    >
      {label}
    </button>
  );
}

function BoardFilteredEmpty({ onClearFilters }: { readonly onClearFilters: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4">
      <p className="text-xs text-muted-foreground">
        <T>No issues match the active filters.</T>
      </p>
      <Button size="compact" variant="outline" onClick={onClearFilters}>
        <T>Clear filters</T>
      </Button>
    </div>
  );
}

function useIssueBody(environmentId: EnvironmentId, cwd: string, id: string | null) {
  const query = useEnvironmentQuery(
    id === null ? null : todoIssueBody({ environmentId, input: { cwd, id } }),
  );
  return { body: query.data?.body ?? null, error: query.error };
}

export function BoardView({
  environmentId,
  cwd,
  origin,
  onOpenFullPage,
  onOpenInPanel,
  className,
}: BoardViewProps) {
  const gt = useGT();
  const m = useMessages();
  const snapshotAtom = todoBoardSubscribe({ environmentId, input: { cwd } });
  const snapshotQuery = useEnvironmentQuery(snapshotAtom);
  const snapshotResult = useAtomValue(snapshotAtom);
  const boardLoadState =
    snapshotResult._tag === "Failure" ? classifyTodoBoardFailure(snapshotResult.cause) : null;
  const boardBootstrap = cwd.length > 0 && boardLoadState === "bootstrap";
  const navigate = useNavigate();
  const resolvedRoot = snapshotQuery.data?.root ?? null;
  const [uiState, updateUiState] = useBoardUiState(resolvedRoot);
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [confirmDispatch, setConfirmDispatch] = useState<{
    readonly issue: TodoBoardIssue;
    readonly mode: BoardDropActionMode;
  } | null>(null);
  const [openChildrenDialog, setOpenChildrenDialog] = useState<{
    readonly issue: TodoBoardIssue;
    readonly prompt: OpenChildrenPrompt;
  } | null>(null);
  const [dispatchThreads, setDispatchThreads] = useState<Record<string, ThreadId>>({});
  const [addTaskOpen, setAddTaskOpen] = useState(false);
  const columnRevealKey = boardColumnRevealKey({ ...uiState, root: resolvedRoot });
  const [storedColumnReveal, setColumnReveal] = useState(() =>
    syncColumnReveal(INITIAL_BOARD_COLUMN_REVEAL, columnRevealKey),
  );
  const columnReveal = syncColumnReveal(storedColumnReveal, columnRevealKey);
  if (columnReveal !== storedColumnReveal) setColumnReveal(columnReveal);
  const revealColumnCards = (status: string, mountedCount: number) =>
    setColumnReveal((prev) => revealMoreCards(prev, columnRevealKey, status, mountedCount));
  const mutate = useAtomCommand(todoBoardMutate, { reportFailure: false });
  const startTurn = useAtomCommand(threadEnvironment.startTurn, {
    reportFailure: false,
    reportDefect: false,
  });
  const settings = useEnvironmentSettings(environmentId);
  const projects = useProjects();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_BOARD_PROVIDERS;
  const threadSnapshot = useAtomValue(threadEnvironment.snapshotAtom(environmentId));
  const boardSequence = useBoardSequence(
    environmentId,
    cwd,
    snapshotQuery.data ?? EMPTY_BOARD_SEQUENCE_SOURCE,
    uiState.epic,
  );

  const model = (() => {
    if (snapshotQuery.data !== null) return buildBoardViewModel(snapshotQuery.data, uiState);
    if (boardBootstrap) return buildBoardViewModel(EMPTY_BOARD_SNAPSHOT, uiState);
    return null;
  })();
  const issuesById = new Map(
    (snapshotQuery.data?.issues ?? []).map((issue) => [issue.id, issue] as const),
  );
  const selectedIssue = selectedIssueId === null ? null : (issuesById.get(selectedIssueId) ?? null);
  const selectedBody = useIssueBody(environmentId, cwd, selectedIssue?.id ?? null);
  const dispatchBody = useIssueBody(environmentId, cwd, confirmDispatch?.issue.id ?? null);
  const sequenceStrip = buildSequenceStrip(
    snapshotQuery.data?.issues ?? [],
    boardSequence.sequence,
    boardFilterMatcher(uiState),
  );
  const removeFromBoardSequence = (issueId: string) => {
    void boardSequence.writeSequence(removeFromSequence(boardSequence.sequence, issueId));
  };
  const statusOptions: Array<string> = [...BOARD_STATUS_ORDER];
  if (selectedIssue !== null && !statusOptions.includes(selectedIssue.status)) {
    statusOptions.push(selectedIssue.status);
  }
  const shellsById = new Map(
    (threadSnapshot?.threads ?? []).map((thread) => [thread.id, thread] as const),
  );
  const selectedIssueViewDiff = (() => {
    if (selectedIssue === null || selectedBody.body === null) return null;
    if (selectedIssue.status !== "done" && selectedIssue.status !== "cancelled") return null;
    const association = resolveThreadAssociation(selectedBody.body);
    if (association === null) return null;
    return { threadMissing: !shellsById.has(association.threadId) };
  })();
  const progressByIssueId: Record<string, BoardDispatchProgress> = {};
  for (const [issueId, threadId] of Object.entries(dispatchThreads)) {
    const progress = boardDispatchProgress(shellsById.get(threadId));
    if (progress !== "settled") progressByIssueId[issueId] = progress;
  }
  const dispatchInFlight = new Set(Object.keys(progressByIssueId));
  const newTaskProgress = progressByIssueId[BOARD_NEW_TASK_DISPATCH_KEY] ?? null;
  const projectOptions = listBoardProjectOptions(projects, environmentId);

  const totalCards = model?.columns.reduce((count, column) => count + column.cards.length, 0) ?? 0;
  const filterActive = uiState.tag !== null || isBoardFilterActive(uiState);
  const handleToggleTagSpecTerm = (term: string) => {
    updateUiState({ tagSpec: toggleTagSpecTerm(term, uiState.tagSpec) });
  };
  const handleToggleEpic = (epic: string) => {
    updateUiState({ epic: toggleEpicFilter(epic, uiState.epic) });
  };
  const epicRowFiltered = model?.epics.some((e) => isQuickFilterActive(e.epic, uiState)) ?? false;
  const tagRowFiltered =
    model?.commonTags.some((tag) => isQuickFilterActive(tag, uiState)) ?? false;
  const clearFilters = () => updateUiState({ tag: null, tagSpec: "", query: "", epic: "" });
  const changeDrawerMode = (mode: BoardDrawerMode) => updateUiState({ drawerMode: mode });

  const rollupAfterStatus = async (issue: TodoBoardIssue, status: string) => {
    const rollup = boardStatusRollup(issue, status);
    if (rollup === null) return;
    const rollupResult = await mutate({
      environmentId,
      input: { action: "rollup", cwd, id: issue.id, status: rollup.status, text: rollup.text },
    });
    if (rollupResult._tag !== "Failure") return;
    const rollupFailure = squashAtomCommandFailure(rollupResult);
    toastManager.add({
      type: "error",
      title: gt`Moved ${{ id: issue.id }} but the rollup failed`,
      description:
        rollupFailure instanceof Error && rollupFailure.message.length > 0
          ? rollupFailure.message
          : gt`The board rejected the rollup.`,
    });
  };

  const changeStatus = async (issue: TodoBoardIssue, status: string) => {
    if (issue.status === status) return;
    await applyStatus(issue, status);
  };

  const addComment = async (issue: TodoBoardIssue, text: string, by: string | undefined) => {
    const result = await mutate({
      environmentId,
      input: { action: "comment", cwd, id: issue.id, text, by },
    });
    if (result._tag !== "Failure") return true;
    const failure = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Could not add the comment to ${{ id: issue.id }}`,
      description:
        failure instanceof Error && failure.message.length > 0
          ? failure.message
          : gt`The board rejected the comment.`,
    });
    return false;
  };

  const mutateTag = async (issue: TodoBoardIssue, tag: string, remove?: boolean) => {
    const result = await mutate({
      environmentId,
      input: { action: "tag", cwd, id: issue.id, tag, remove },
    });
    if (result._tag !== "Failure") return;
    const failure = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: remove
        ? gt`Could not remove the tag on ${{ id: issue.id }}`
        : gt`Could not add the tag on ${{ id: issue.id }}`,
      description:
        failure instanceof Error && failure.message.length > 0
          ? failure.message
          : gt`The board rejected the tag change.`,
    });
  };

  const addTag = (issue: TodoBoardIssue, rawTag: string) => {
    const prepared = normalizeTagInput(rawTag, issue.tags);
    if (prepared === null) return;
    void mutateTag(issue, prepared.tag);
  };

  const removeTag = (issue: TodoBoardIssue, tag: string) => {
    void mutateTag(issue, tag, true);
  };

  const applyStatus = async (
    issue: TodoBoardIssue,
    status: string,
    options: {
      readonly force?: true | undefined;
      readonly openChildren?: TodoBoardOpenChildrenMode | undefined;
    } = {},
  ) => {
    const result = await mutate({
      environmentId,
      input: {
        action: "status",
        cwd,
        id: issue.id,
        status,
        force: options.force,
        openChildren: options.openChildren,
      },
    });
    if (result._tag !== "Failure") {
      await rollupAfterStatus(issue, status);
      return;
    }
    const failure = squashAtomCommandFailure(result);
    const refusedForOpenChildren =
      options.force === undefined &&
      options.openChildren === undefined &&
      isOpenChildrenRefusal(failure);
    const prompt = refusedForOpenChildren
      ? buildOpenChildrenPrompt(snapshotQuery.data?.issues ?? [], issue, status)
      : null;
    if (prompt !== null) {
      setOpenChildrenDialog({ issue, prompt });
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Could not move ${{ shortId: shortBoardId(issue.id) }} to ${{ status }}`,
      description:
        failure instanceof Error && failure.message.length > 0
          ? composeBoardRefusalDescription(failure.message)
          : gt`The board rejected the change.`,
    });
  };

  const attemptBoardDispatch = async (params: {
    readonly dispatchKey: string;
    readonly threadId: ThreadId;
    readonly threadTitle: string;
    readonly prompt: string;
    readonly chosenProjectId: string | null;
    readonly commandId?: CommandId;
    readonly messageId?: MessageId;
    readonly recordAssociation?: () => void;
  }): Promise<BoardDispatchResult> => {
    const {
      dispatchKey,
      threadId,
      threadTitle,
      prompt,
      chosenProjectId,
      commandId,
      messageId,
      recordAssociation,
    } = params;
    if (dispatchInFlight.has(dispatchKey)) {
      return createBoardDispatchFailure(BOARD_DISPATCH_FAILURE_CODE.inFlight);
    }
    const target = resolveBoardDispatchTarget(projects, {
      environmentId,
      cwd,
      chosenProjectId,
      origin: origin ?? null,
    });
    if (target === null) {
      return createBoardDispatchFailure(BOARD_DISPATCH_FAILURE_CODE.noProject);
    }
    const { project, worktreePath, branch } = target;
    const resolvedSettings = resolveProjectSettings(settings, project.id, project);
    const modelSelection =
      resolvedSettings.settings.defaultModelSelection ??
      resolveAppModelSelectionState(settings, providers);
    if (modelSelection.model.length === 0 || modelSelection === NO_PROVIDER_MODEL_SELECTION) {
      return createBoardDispatchFailure(BOARD_DISPATCH_FAILURE_CODE.noProvider);
    }
    const runtimeMode = resolvedSettings.settings.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE;
    const createdAt = currentIsoTimestamp();
    recordAssociation?.();
    setDispatchThreads((prev) => ({ ...prev, [dispatchKey]: threadId }));
    const result = await startTurn({
      environmentId,
      input: {
        ...(commandId === undefined ? {} : { commandId }),
        threadId,
        message: {
          messageId: messageId ?? newMessageId(),
          role: "user",
          text: prompt,
          attachments: [],
        },
        runtimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        bootstrap: {
          createThread: {
            projectId: project.id,
            title: threadTitle,
            modelSelection,
            runtimeMode,
            interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
            branch,
            worktreePath,
            createdAt,
          },
        },
        createdAt,
      },
    });
    if (result._tag !== "Failure") return BOARD_DISPATCH_STARTED;
    setDispatchThreads((prev) => {
      const next = { ...prev };
      delete next[dispatchKey];
      return next;
    });
    return boardStartFailure(squashAtomCommandFailure(result), isAtomCommandInterrupted(result));
  };

  const logBoardDispatchResult = (
    result: BoardDispatchResult,
    dispatchKey: string,
  ): BoardDispatchResult => {
    if (result.status === "failed") {
      console.warn(
        BOARD_DISPATCH_FAILED_LOG_MESSAGE,
        boardDispatchFailureLogFields({ failure: result, cwd, dispatchKey }),
      );
    }
    return result;
  };

  const runBoardDispatch = async (
    params: Parameters<typeof attemptBoardDispatch>[0],
  ): Promise<BoardDispatchResult> =>
    logBoardDispatchResult(await attemptBoardDispatch(params), params.dispatchKey);

  const recordDispatchAssociation = (
    issueId: string,
    threadId: ThreadId,
    mode: BoardDropActionMode,
  ) => {
    void (async () => {
      const result = await mutate({
        environmentId,
        input: {
          action: "comment",
          cwd,
          id: issueId,
          text: composeThreadAssociationComment(threadId, mode),
          by: BOARD_DISPATCH_ACTOR,
        },
      });
      if (result._tag !== "Failure") return;
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Dispatched ${{ issueId }} but the diff association was not recorded`,
        description:
          failure instanceof Error && failure.message.length > 0
            ? failure.message
            : gt`The board rejected the comment.`,
      });
    })();
  };

  const dispatchBoardAction = async (
    issue: TodoBoardIssue,
    mode: BoardDropActionMode,
    notes: string | null,
  ) => {
    const threadId = newThreadId();
    const result = await runBoardDispatch({
      dispatchKey: issue.id,
      threadId,
      threadTitle: `todo ${issue.id}`,
      prompt: composeBoardDispatchPrompt(issue.id, mode, notes),
      chosenProjectId: null,
      recordAssociation: () => recordDispatchAssociation(issue.id, threadId, mode),
    });
    if (result.status === "failed")
      toastManager.add(boardDispatchFailureToast(issue.id, result, m));
  };

  const dispatchNewTask = async ({
    idea,
    projectId,
    threadId,
    commandId,
    messageId,
  }: BoardAddTaskSubmission): Promise<BoardDispatchResult> => {
    const prompt = composeBoardNewTaskPrompt(idea);
    if (prompt === null) {
      return logBoardDispatchResult(
        createBoardDispatchFailure(BOARD_DISPATCH_FAILURE_CODE.emptyPrompt),
        BOARD_NEW_TASK_DISPATCH_KEY,
      );
    }
    return runBoardDispatch({
      dispatchKey: BOARD_NEW_TASK_DISPATCH_KEY,
      threadId,
      threadTitle: composeBoardNewTaskTitle(idea),
      prompt,
      chosenProjectId: projectId,
      commandId,
      messageId,
    });
  };

  const submitNewTask = async (submission: BoardAddTaskSubmission) => {
    const result = await dispatchNewTask(submission);
    if (shouldCloseAddTaskDialog(result)) setAddTaskOpen(false);
    return result;
  };

  const openRecordedDiff = (issue: TodoBoardIssue, body: string) => {
    const association = resolveThreadAssociation(body);
    if (association === null) return;
    if (!shellsById.has(association.threadId)) {
      toastManager.add({
        type: "error",
        title: gt`The thread recorded for ${{ id: issue.id }} is gone`,
        description: gt`It was deleted, so its diff is no longer reachable.`,
      });
      return;
    }
    const threadRef = scopeThreadRef(environmentId, association.threadId);
    useRightPanelStore.getState().open(threadRef, "diff");
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over === null) return;
    const outcome = resolveBoardDragEnd({
      activeId: String(active.id),
      overId: String(over.id),
      sequence: boardSequence.sequence,
      writable: boardSequence.writable,
      issuesById,
      draggedRect: active.rect.current.translated,
      overRect: over.rect,
    });
    if (outcome.kind === "ignore") return;
    if (outcome.kind === "sequence") {
      void boardSequence.writeSequence(outcome.ids);
      return;
    }
    const { issue, target, speed } = outcome;
    const action = resolveBoardDropAction(issue.status, target, speed);
    if (action.kind === "noop") return;
    if (action.kind === "status") {
      void applyStatus(issue, action.status, { force: action.force });
      return;
    }
    if (speed === "now") {
      void dispatchBoardAction(issue, action.mode, null);
      return;
    }
    setConfirmDispatch({ issue, mode: action.mode });
  };

  const dndSensors = useBoardDragSensors();

  const showMissing = boardLoadState === "unavailable";
  const viewOption = BOARD_VIEW_OPTIONS.find((option) => option.value === uiState.view);
  const sortLabel = BOARD_SORT_LABELS.get(uiState.sort);

  const issueDetail: BoardSplitDetail | null =
    selectedIssue === null
      ? null
      : {
          key: selectedIssue.id,
          render: (splitMode) => (
            <BoardIssuePane
              issue={selectedIssue}
              body={selectedBody.body}
              bodyError={selectedBody.error}
              splitMode={splitMode}
              drawerMode={uiState.drawerMode}
              statusOptions={statusOptions}
              boardTags={model?.tags ?? []}
              dispatchInFlight={dispatchInFlight.has(selectedIssue.id)}
              viewDiff={selectedIssueViewDiff}
              issues={snapshotQuery.data?.issues ?? null}
              onFocusIssue={setSelectedIssueId}
              onDrawerModeChange={changeDrawerMode}
              onStatusChange={(issue, status) => void changeStatus(issue, status)}
              onDispatch={(issue, mode) => setConfirmDispatch({ issue, mode })}
              onComment={addComment}
              onTagAdd={addTag}
              onTagRemove={removeTag}
              onViewDiff={() => openRecordedDiff(selectedIssue, selectedBody.body ?? "")}
              onClose={() => setSelectedIssueId(null)}
            />
          ),
        };

  const [wasBootstrap, setWasBootstrap] = useState(false);
  if (boardBootstrap !== wasBootstrap) {
    setWasBootstrap(boardBootstrap);
    if (boardBootstrap) setAddTaskOpen(true);
    const hasSnapshot = snapshotQuery.data !== null;
    if (shouldAutoCloseAddTask({ wasBootstrap, boardBootstrap, hasSnapshot })) {
      setAddTaskOpen(false);
    }
  }

  return (
    <div className={cn("flex h-full min-h-0 min-w-0 flex-col overflow-hidden", className)}>
      <div className="flex shrink-0 items-center gap-2 border-b border-border/50 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium">
            {model !== null && model.repoName.length > 0
              ? model.repoName
              : gt({ context: "title of the board view" })`Board`}
          </div>
          {resolvedRoot !== null ? (
            <div className="truncate font-mono text-3xs text-muted-foreground/60">
              {resolvedRoot}
            </div>
          ) : null}
        </div>
        {model !== null ? (
          <>
            <BoardMenuControl
              label={
                viewOption === undefined
                  ? gt({ context: "board layout, tickets in status columns" })`Columns`
                  : m(viewOption.label)
              }
              icon={<NetworkIcon className="size-3.5" />}
              value={uiState.view}
              options={BOARD_VIEW_OPTIONS.map((option) => ({
                value: option.value,
                label: m(option.label),
              }))}
              onChange={(next) => updateUiState({ view: next as BoardViewKind })}
            />
            <BoardMenuControl
              label={uiState.tag ?? gt`All tags`}
              icon={<TagIcon className="size-3.5" />}
              value={uiState.tag ?? BOARD_TAG_ALL}
              options={[
                { value: BOARD_TAG_ALL, label: gt`All tags` },
                ...model.tags.map((tag) => ({ value: tag, label: tag })),
              ]}
              onChange={(next) => updateUiState({ tag: next === BOARD_TAG_ALL ? null : next })}
            />
            <BoardMenuControl
              label={sortLabel === undefined ? gt`Sort` : m(sortLabel)}
              icon={<ArrowDownUpIcon className="size-3.5" />}
              value={uiState.sort}
              options={BOARD_SORT_OPTIONS.map((option) => ({
                value: option.value,
                label: m(option.label),
              }))}
              onChange={(next) => updateUiState({ sort: next as BoardSortOrder })}
            />
            {snapshotQuery.data === null && !boardBootstrap ? null : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      aria-label={gt`Add a task`}
                      onClick={() => setAddTaskOpen(true)}
                    >
                      <PlusIcon className="size-4" />
                    </Button>
                  }
                />
                <TooltipPopup side="top">
                  <T>Add task</T>
                </TooltipPopup>
              </Tooltip>
            )}
            {newTaskProgress !== null ? (
              <span className="flex items-center gap-1 text-3xs text-primary">
                <Spinner className="size-3" />
                {newTaskProgress === "starting" ? gt`dispatching` : gt`agent running`}
              </span>
            ) : null}
            {snapshotQuery.data === null ? null : (
              <BoardOverflowMenu
                environmentId={environmentId}
                cwd={cwd}
                issues={snapshotQuery.data.issues}
              />
            )}
          </>
        ) : null}
        {onOpenFullPage ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={gt`Open the board as a full page`}
                  onClick={onOpenFullPage}
                >
                  <Maximize2Icon className="size-4" />
                </Button>
              }
            />
            <TooltipPopup side="top">
              <T>Open full page</T>
            </TooltipPopup>
          </Tooltip>
        ) : null}
        {onOpenInPanel ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={gt`Open the board in the side panel`}
                  onClick={onOpenInPanel}
                >
                  <Minimize2Icon className="size-4" />
                </Button>
              }
            />
            <TooltipPopup side="top">
              <T>Open in side panel</T>
            </TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
      {model !== null ? (
        <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/50 px-3 py-2">
          <div className="flex items-center gap-1">
            <Input
              size="compact"
              className="max-w-64 flex-1"
              placeholder={gt`Filter by tag or short id`}
              aria-label={gt`Filter issues by text`}
              value={uiState.query}
              onChange={(event) => updateUiState({ query: event.currentTarget.value })}
            />
            {filterActive ? (
              <Button
                size="compact"
                variant="ghost-muted"
                aria-label={gt`Clear all board filters`}
                onClick={clearFilters}
              >
                <XIcon className="size-3.5" />
                <T context="button that clears all board filters">Clear</T>
              </Button>
            ) : null}
          </div>
          {model.epics.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {model.epics.map((epicFilter) => (
                <BoardFilterChip
                  key={epicFilter.epic}
                  label={epicFilter.epic}
                  hue={epicFilter.hue}
                  active={isQuickFilterActive(epicFilter.epic, uiState)}
                  dimmed={epicRowFiltered && !isQuickFilterActive(epicFilter.epic, uiState)}
                  onClick={() => handleToggleEpic(epicFilter.epic)}
                />
              ))}
            </div>
          ) : null}
          {model.commonTags.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {model.commonTags.map((tag) => (
                <BoardFilterChip
                  key={tag}
                  label={tag}
                  hue={null}
                  active={isQuickFilterActive(tag, uiState)}
                  dimmed={tagRowFiltered && !isQuickFilterActive(tag, uiState)}
                  onClick={() => handleToggleTagSpecTerm(tag)}
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {showMissing ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          <p className="text-xs text-muted-foreground">
            <T>No .todo board resolves here.</T>
          </p>
        </div>
      ) : uiState.view === "archive" ? (
        <ArchiveView
          environmentId={environmentId}
          cwd={cwd}
          drawerMode={uiState.drawerMode}
          onDrawerModeChange={changeDrawerMode}
          filter={uiState}
          filterActive={filterActive}
          onClearFilters={clearFilters}
        />
      ) : model === null ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          <p className="text-xs text-muted-foreground">
            <T>Loading board…</T>
          </p>
        </div>
      ) : (
        <BoardSplitLayout
          drawerMode={uiState.drawerMode}
          detail={issueDetail}
          onClose={() => setSelectedIssueId(null)}
          primary={
            <DndContext sensors={dndSensors} onDragEnd={handleDragEnd}>
              {totalCards === 0 && filterActive ? (
                <BoardFilteredEmpty onClearFilters={clearFilters} />
              ) : (
                <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-2">
                  {model.columns.map((column) => {
                    const columnWindow = boardColumnWindow(
                      column.cards,
                      revealedCardCount(columnReveal, columnRevealKey, column.status),
                      selectedIssue?.id ?? null,
                    );
                    return (
                      <div key={column.status} className="flex w-56 shrink-0 flex-col">
                        <div className="flex items-center gap-1 px-1 pb-1 text-3xs font-medium tracking-wider uppercase text-muted-foreground/70">
                          <span className="min-w-0 truncate">
                            {column.label}
                            <span className="ml-1 font-normal text-muted-foreground/50">
                              {column.cards.length}
                            </span>
                          </span>
                          {column.status === "read" || column.status === "doing" ? (
                            <BoardActionNowTarget status={column.status} />
                          ) : null}
                          {column.status === "cancelled" ? (
                            <BoardForceTarget status={column.status} />
                          ) : null}
                        </div>
                        <BoardColumnCards status={column.status}>
                          {columnWindow.mounted.map((card) => (
                            <BoardDraggableCard
                              key={card.issue.id}
                              card={card}
                              progress={progressByIssueId[card.issue.id] ?? null}
                              selected={card.issue.id === selectedIssue?.id}
                              onOpen={setSelectedIssueId}
                            />
                          ))}
                          {columnWindow.hiddenCount > 0 ? (
                            <BoardColumnMore
                              status={column.status}
                              label={column.label}
                              mountedCount={columnWindow.mounted.length}
                              hiddenCount={columnWindow.hiddenCount}
                              onReveal={revealColumnCards}
                            />
                          ) : null}
                        </BoardColumnCards>
                      </div>
                    );
                  })}
                </div>
              )}
              <BoardSequenceStrip
                strip={sequenceStrip}
                readOnly={!boardSequence.writable}
                onOpen={setSelectedIssueId}
                onRemove={removeFromBoardSequence}
              />
              <BoardDragPreview model={model} progressByIssueId={progressByIssueId} />
            </DndContext>
          }
        />
      )}
      {addTaskOpen ? (
        <BoardAddTaskDialog
          pending={newTaskProgress !== null}
          projectOptions={projectOptions}
          onConfirm={submitNewTask}
          onClose={() => setAddTaskOpen(false)}
        />
      ) : null}
      {openChildrenDialog !== null ? (
        <BoardOpenChildrenDialog
          prompt={openChildrenDialog.prompt}
          onChoose={(choice) => {
            const target = openChildrenDialog;
            const input = openChildrenMutationInput(target.prompt, choice);
            setOpenChildrenDialog(null);
            void applyStatus(target.issue, input.status, { openChildren: input.openChildren });
          }}
          onClose={() => setOpenChildrenDialog(null)}
        />
      ) : null}
      {confirmDispatch !== null ? (
        <BoardDispatchDialog
          issue={confirmDispatch.issue}
          body={dispatchBody.body}
          mode={confirmDispatch.mode}
          hintDismissed={uiState.dropHintDismissed}
          onDismissHint={() => updateUiState({ dropHintDismissed: true })}
          onConfirm={(notes) => {
            const target = confirmDispatch;
            setConfirmDispatch(null);
            void dispatchBoardAction(target.issue, target.mode, notes);
          }}
          onFlipStatus={() => {
            const target = confirmDispatch;
            setConfirmDispatch(null);
            void changeStatus(target.issue, target.mode);
          }}
          onClose={() => setConfirmDispatch(null)}
        />
      ) : null}
    </div>
  );
}
