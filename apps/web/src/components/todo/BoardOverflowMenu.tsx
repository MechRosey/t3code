import {
  TodoBoardError,
  type TodoBoardRegenerateTarget,
  type TodoBoardIssue,
} from "@t3tools/contracts/todoBoard";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import { useState } from "react";

import { todoBoardMutate, todoBoardRegenerate } from "../../state/todoBoard";
import { useAtomCommand } from "../../state/use-atom-command";
import { shortBoardId } from "./boardCopy.logic";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import {
  boardArchiveEligibleSubtrees,
  boardArchiveSweepCandidates,
} from "@t3tools/client-runtime/state/todo-board-view";

const isTodoBoardError = Schema.is(TodoBoardError);

export interface BoardOverflowMenuProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly issues: ReadonlyArray<TodoBoardIssue>;
}

export function BoardOverflowMenu({ environmentId, cwd, issues }: BoardOverflowMenuProps) {
  const gt = useGT();
  const mutate = useAtomCommand(todoBoardMutate, { reportFailure: false });
  const regenerate = useAtomCommand(todoBoardRegenerate, { reportFailure: false });
  const [regenerating, setRegenerating] = useState<TodoBoardRegenerateTarget | null>(null);
  const eligibleSubtrees = boardArchiveEligibleSubtrees(issues);
  const sweepCandidates = boardArchiveSweepCandidates(issues);

  const toastArchiveFailure = (issue: TodoBoardIssue, failure: unknown) => {
    toastManager.add({
      type: "error",
      title: gt`Could not archive ${{ id: issue.id }}`,
      description:
        failure instanceof Error && failure.message.length > 0
          ? failure.message
          : gt`The board rejected the archive.`,
    });
  };

  const archiveSubtree = async (issue: TodoBoardIssue) => {
    const result = await mutate({
      environmentId,
      input: { action: "archive", cwd, id: issue.id },
    });
    if (result._tag !== "Failure") return;
    toastArchiveFailure(issue, squashAtomCommandFailure(result));
  };

  const archiveFinished = async () => {
    const candidates = [...sweepCandidates];
    let archived = 0;
    for (const candidate of candidates) {
      const result = await mutate({
        environmentId,
        input: { action: "archive", cwd, id: candidate.id },
      });
      if (result._tag !== "Failure") {
        archived += 1;
        continue;
      }
      const failure = squashAtomCommandFailure(result);
      if (isTodoBoardError(failure) && failure.failure === "issue_not_found") continue;
      toastArchiveFailure(candidate, failure);
    }
    if (archived > 0) {
      toastManager.add({
        type: "success",
        title: gt`${plural(
          { archived },
          {
            one: part`Archived ${{ archived }} finished subtree`,
            other: part`Archived ${{ archived }} finished subtrees`,
          },
        )}`,
      });
    }
  };

  const regenerateArtifacts = async (target: TodoBoardRegenerateTarget) => {
    setRegenerating(target);
    try {
      const result = await regenerate({ environmentId, input: { cwd, target } });
      if (result._tag !== "Failure") {
        toastManager.add({
          type: "success",
          title:
            target === "index"
              ? gt`Rebuilt INDEX.md (board.html refreshed too)`
              : gt`Regenerated board.html and board-map.html`,
        });
        return;
      }
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not regenerate the board`,
        description:
          failure instanceof Error && failure.message.length > 0
            ? failure.message
            : gt`The board rejected the rebuild.`,
      });
    } finally {
      setRegenerating(null);
    }
  };

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button size="icon-sm" variant="ghost-muted" aria-label={gt`Board archive actions`}>
            <EllipsisIcon className="size-4" />
          </Button>
        }
      />
      <MenuPopup align="end" className="min-w-48">
        <MenuItem disabled={sweepCandidates.length === 0} onClick={() => void archiveFinished()}>
          <T>Archive finished</T>
        </MenuItem>
        <MenuSub>
          <MenuSubTrigger>
            <T>Archive subtree...</T>
          </MenuSubTrigger>
          <MenuSubPopup className="max-w-64">
            {eligibleSubtrees.length === 0 ? (
              <MenuItem disabled>
                <T>No finished subtrees</T>
              </MenuItem>
            ) : (
              eligibleSubtrees.map((issue) => (
                <MenuItem key={issue.id} onClick={() => void archiveSubtree(issue)}>
                  <span className="min-w-0 truncate">
                    {shortBoardId(issue.id)} {issue.title}
                  </span>
                </MenuItem>
              ))
            )}
          </MenuSubPopup>
        </MenuSub>
        <MenuSeparator />
        <MenuItem
          disabled={regenerating !== null}
          onClick={() => void regenerateArtifacts("board")}
        >
          <T>Regenerate board.html</T>
        </MenuItem>
        <MenuItem
          disabled={regenerating !== null}
          onClick={() => void regenerateArtifacts("index")}
        >
          <T>Rebuild INDEX.md (also refreshes board.html)</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
