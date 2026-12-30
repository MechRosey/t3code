import type { TodoBoardOpenChildrenMode } from "@t3tools/contracts/todoBoard";
import { part, plural, T, useGT, Var } from "gt-react";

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
import { shortBoardId } from "./boardCopy.logic";
import type { OpenChildrenPrompt } from "./boardOpenChildren.logic";

export function BoardOpenChildrenDialog({
  prompt,
  onChoose,
  onClose,
}: {
  readonly prompt: OpenChildrenPrompt;
  readonly onChoose: (choice: TodoBoardOpenChildrenMode) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { issueId, status, parentId, children, deeperOpenCount } = prompt;
  const issueLabel = shortBoardId(issueId);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>
              Move <Var>{issueLabel}</Var> to <Var>{status}</Var>?
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>It still has open children. Your choice applies to all of them.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3 text-xs">
            <ul className="flex flex-col gap-1" aria-label={gt`Open children`}>
              {children.map((child) => (
                <li key={child.id} className="flex min-w-0 items-baseline gap-2">
                  <span className="shrink-0 font-mono text-muted-foreground">
                    {shortBoardId(child.id)}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{child.title}</span>
                  <span className="shrink-0 text-muted-foreground">{child.status}</span>
                </li>
              ))}
            </ul>
            {deeperOpenCount > 0 ? (
              <div className="text-muted-foreground">
                {gt`${plural(
                  { count: deeperOpenCount },
                  {
                    one: part`Plus ${{ count: deeperOpenCount }} more open ticket deeper in the tree.`,
                    other: part`Plus ${{ count: deeperOpenCount }} more open tickets deeper in the tree.`,
                  },
                )}`}
              </div>
            ) : null}
            <div className="text-muted-foreground">
              <T>
                Close children cancels every open ticket under <Var>{issueLabel}</Var>.
              </T>{" "}
              {parentId === null ? (
                <T>
                  Deparent children moves each open child, with its own subtree, to the top level.
                </T>
              ) : (
                <T>
                  Deparent children moves each open child, with its own subtree, up to{" "}
                  <Var>{shortBoardId(parentId)}</Var>.
                </T>
              )}
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button size="compact" variant="ghost-muted" onClick={onClose}>
            <T>Dismiss</T>
          </Button>
          <Button size="compact" variant="outline" onClick={() => onChoose("deparent")}>
            <T>Deparent children</T>
          </Button>
          <Button size="compact" variant="destructive" onClick={() => onChoose("close")}>
            <T>Close children</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
