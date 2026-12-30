import type { TodoBoardIssue } from "@t3tools/contracts/todoBoard";
import {
  boardStatusColourClass,
  boardStatusLabel,
} from "@t3tools/client-runtime/state/todo-board-view";
import { T, useGT, useMessages, Var } from "gt-react";
import { GitCompareIcon, PlusIcon, XIcon, ZapIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Menu,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { CopyIssueIdButton } from "./BoardCard";
import { shortBoardId } from "./boardCopy.logic";
import type { BoardDropActionMode } from "./boardDrop.logic";
import { BoardMarkdown } from "./BoardMarkdown";
import { BoardPaneHeader, useObservedWidth } from "./BoardSplitLayout";
import type { BoardSplitMode } from "./boardSplit.logic";
import type { BoardDrawerMode } from "./boardUiState";
import {
  DEFAULT_COMMENT_ACTOR,
  prepareCommentActor,
  prepareCommentText,
} from "./commentForm.logic";
import { buildFocusGraph, snapAvailableWidth } from "./mapView.logic";
import { MapView } from "./MapView";
import { normalizeTagInput, unusedBoardTags } from "./tagForm.logic";

function RelationMap({
  issues,
  centreId,
  onFocusIssue,
}: {
  readonly issues: ReadonlyArray<TodoBoardIssue>;
  readonly centreId: string;
  readonly onFocusIssue: (issueId: string) => void;
}) {
  const { width, observe } = useObservedWidth(snapAvailableWidth);
  const resolve = useMessages();
  const graph = buildFocusGraph(issues, centreId, width, resolve);
  return (
    <div ref={observe}>
      {graph.nodes.length > 0 ? <MapView graph={graph} onFocusIssue={onFocusIssue} /> : null}
    </div>
  );
}

export function BoardIssuePane({
  issue,
  body,
  bodyError,
  splitMode,
  drawerMode,
  statusOptions,
  boardTags,
  dispatchInFlight,
  viewDiff,
  issues,
  onFocusIssue,
  onDrawerModeChange,
  onStatusChange,
  onDispatch,
  onComment,
  onTagAdd,
  onTagRemove,
  onViewDiff,
  onClose,
}: {
  readonly issue: TodoBoardIssue;
  readonly body: string | null;
  readonly bodyError: string | null;
  readonly splitMode: BoardSplitMode;
  readonly drawerMode: BoardDrawerMode;
  readonly statusOptions: ReadonlyArray<string>;
  readonly boardTags: ReadonlyArray<string>;
  readonly dispatchInFlight: boolean;
  readonly viewDiff: { readonly threadMissing: boolean } | null;
  readonly issues: ReadonlyArray<TodoBoardIssue> | null;
  readonly onFocusIssue: (issueId: string) => void;
  readonly onDrawerModeChange: (mode: BoardDrawerMode) => void;
  readonly onStatusChange: (issue: TodoBoardIssue, status: string) => void;
  readonly onDispatch: (issue: TodoBoardIssue, mode: BoardDropActionMode) => void;
  readonly onComment: (
    issue: TodoBoardIssue,
    text: string,
    by: string | undefined,
  ) => Promise<boolean>;
  readonly onTagAdd: (issue: TodoBoardIssue, tag: string) => void;
  readonly onTagRemove: (issue: TodoBoardIssue, tag: string) => void;
  readonly onViewDiff: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [commentText, setCommentText] = useState("");
  const [commentActor, setCommentActor] = useState(DEFAULT_COMMENT_ACTOR);
  const [submittingComment, setSubmittingComment] = useState(false);
  const [newTagText, setNewTagText] = useState("");
  const preparedComment = prepareCommentText(commentText);
  const preparedTag = normalizeTagInput(newTagText, issue.tags);
  const tagSuggestions = unusedBoardTags(boardTags, issue.tags);
  const submitComment = async () => {
    const text = preparedComment;
    if (text === null || submittingComment) return;
    setSubmittingComment(true);
    const succeeded = await onComment(issue, text, prepareCommentActor(commentActor));
    setSubmittingComment(false);
    if (succeeded) setCommentText("");
  };
  const submitNewTag = () => {
    const prepared = preparedTag;
    if (prepared === null) return;
    onTagAdd(issue, prepared.tag);
    setNewTagText("");
  };
  return (
    <>
      <BoardPaneHeader
        splitMode={splitMode}
        drawerMode={drawerMode}
        onDrawerModeChange={onDrawerModeChange}
        backLabel={gt({ context: "button label, returns to the board" })`Board`}
        backAriaLabel={gt`Back to the board`}
        onClose={onClose}
        tools={<CopyIssueIdButton issue={issue} />}
        title={issue.title}
        description={`${shortBoardId(issue.id)} - ${boardStatusLabel(issue.status)}`}
      />
      <ScrollArea scrollFade className="min-h-0 flex-1">
        <div className="flex flex-col gap-4 p-4">
          {issues !== null ? (
            <RelationMap issues={issues} centreId={issue.id} onFocusIssue={onFocusIssue} />
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Menu>
              <MenuTrigger
                render={
                  <Button size="compact" variant="outline" aria-label={gt`Change status`}>
                    {boardStatusLabel(issue.status)}
                  </Button>
                }
              />
              <MenuPopup align="start" className="min-w-40">
                <MenuRadioGroup
                  value={issue.status}
                  onValueChange={(next) => onStatusChange(issue, next as string)}
                >
                  {statusOptions.map((status) => (
                    <MenuRadioItem key={status} value={status}>
                      <span className={boardStatusColourClass(status)}>
                        {boardStatusLabel(status)}
                      </span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
            <Button
              size="compact"
              variant="outline"
              disabled={dispatchInFlight}
              aria-label={gt`Dispatch todo -read ${{ id: issue.id }}`}
              onClick={() => onDispatch(issue, "read")}
            >
              <ZapIcon className="size-3" />
              <T context="button that sends an agent to read the ticket">Read</T>
            </Button>
            <Button
              size="compact"
              variant="outline"
              disabled={dispatchInFlight}
              aria-label={gt`Dispatch todo -do ${{ id: issue.id }}`}
              onClick={() => onDispatch(issue, "doing")}
            >
              <ZapIcon className="size-3" />
              <T context="button that sends an agent to do the ticket">Do</T>
            </Button>
            {viewDiff !== null ? (
              <Tooltip>
                <TooltipTrigger render={<span className="inline-flex" />}>
                  <Button
                    size="compact"
                    variant="outline"
                    disabled={viewDiff.threadMissing}
                    aria-label={gt`View the diff of the thread recorded for this ticket`}
                    onClick={onViewDiff}
                  >
                    <GitCompareIcon className="size-3" />
                    <T>View diff</T>
                  </Button>
                </TooltipTrigger>
                <TooltipPopup>
                  {viewDiff.threadMissing
                    ? gt`The recorded thread is gone`
                    : gt`Open the recorded thread's diff`}
                </TooltipPopup>
              </Tooltip>
            ) : null}
            {issue.tags.map((tag) => (
              <span
                key={tag}
                className="flex items-center gap-0.5 rounded-sm bg-muted py-0.5 ps-1.5 pe-1 font-mono text-3xs text-muted-foreground"
              >
                {tag}
                <button
                  type="button"
                  aria-label={gt`Remove tag ${{ tag }}`}
                  className="cursor-pointer rounded-sm text-muted-foreground/50 outline-none hover:text-foreground focus-visible:text-foreground"
                  onClick={() => onTagRemove(issue, tag)}
                >
                  <XIcon className="size-2.5" />
                </button>
              </span>
            ))}
            <Menu>
              <MenuTrigger
                render={
                  <Button size="compact" variant="ghost-muted" aria-label={gt`Add a tag`}>
                    <PlusIcon className="size-3" />
                    <span>
                      <T>Add tag</T>
                    </span>
                  </Button>
                }
              />
              <MenuPopup align="start" className="min-w-40">
                {tagSuggestions.length > 0 ? (
                  tagSuggestions.map((tag) => (
                    <MenuItem key={tag} onClick={() => onTagAdd(issue, tag)}>
                      {tag}
                    </MenuItem>
                  ))
                ) : (
                  <MenuGroupLabel>
                    <T>No unused board tags</T>
                  </MenuGroupLabel>
                )}
                <MenuSeparator />
                <div
                  className="flex items-center gap-1 p-1"
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") {
                      event.stopPropagation();
                    }
                  }}
                >
                  <Input
                    size="compact"
                    className="flex-1"
                    placeholder={gt`New tag`}
                    aria-label={gt`New tag`}
                    value={newTagText}
                    onChange={(event) => setNewTagText(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        submitNewTag();
                      }
                    }}
                  />
                  <Button size="compact" disabled={preparedTag === null} onClick={submitNewTag}>
                    <T context="button that adds the typed tag">Add</T>
                  </Button>
                </div>
              </MenuPopup>
            </Menu>
            <div className="ms-auto flex items-center gap-2">
              <Button
                size="compact"
                variant="outline"
                disabled={issue.status === "done"}
                aria-label={gt`Mark ${{ id: issue.id }} done`}
                onClick={() => onStatusChange(issue, "done")}
              >
                <T context="button that marks the ticket done">Done</T>
              </Button>
              <Button
                size="compact"
                variant="outline"
                disabled={issue.status === "cancelled"}
                aria-label={gt`Mark ${{ id: issue.id }} cancelled`}
                onClick={() => onStatusChange(issue, "cancelled")}
              >
                <T context="button that marks the ticket cancelled">Cancel ticket</T>
              </Button>
            </div>
          </div>
          {bodyError !== null ? (
            <p role="alert" className="text-xs text-destructive">
              {bodyError}
            </p>
          ) : null}
          {body !== null && body.trim().length > 0 ? <BoardMarkdown body={body} /> : null}
          <div className="flex flex-col gap-2">
            <Textarea
              size="sm"
              placeholder={gt`Add a comment to the ticket log`}
              aria-label={gt`Comment text`}
              value={commentText}
              onChange={(event) => setCommentText(event.currentTarget.value)}
            />
            <div className="flex items-center gap-2">
              <Input
                size="compact"
                className="flex-1"
                placeholder={gt`Commenting as`}
                aria-label={gt`Commenting as`}
                value={commentActor}
                onChange={(event) => setCommentActor(event.currentTarget.value)}
              />
              <Button
                size="compact"
                variant="outline"
                disabled={preparedComment === null || submittingComment}
                onClick={() => void submitComment()}
              >
                <T context="button that posts the comment">Comment</T>
              </Button>
            </div>
          </div>
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            <span>
              <T>
                created <Var>{issue.created}</Var>
              </T>
            </span>
            <span>
              <T>
                updated <Var>{issue.updated}</Var>
              </T>
            </span>
            <span className="truncate font-mono">{issue.markerPath}</span>
          </div>
        </div>
      </ScrollArea>
    </>
  );
}
