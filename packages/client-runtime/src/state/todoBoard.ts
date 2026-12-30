import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  type TodoBoardMutateInput,
  type TodoBoardOutline,
  type TodoBoardSequenceInput,
} from "@t3tools/contracts/todoBoard";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  type AtomCommandConcurrency,
} from "./runtime.ts";
import { reuseUnchangedIssues } from "./todoBoardView.ts";

export function createTodoBoardAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    read: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:todo-board:read",
      tag: WS_METHODS.todoBoardRead,
      staleTimeMs: 30_000,
      idleTtlMs: 5 * 60_000,
    }),
    subscribe: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:todo-board:subscribe",
      tag: WS_METHODS.todoBoardSubscribe,
      idleTtlMs: 5 * 60_000,
      transform: Stream.mapAccum(
        (): TodoBoardOutline | null => null,
        (previous, next: TodoBoardOutline) => {
          const outline = reuseUnchangedIssues(previous, next);
          return [outline, [outline]] as const;
        },
      ),
    }),
    issueBody: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:todo-issue-body:subscribe",
      tag: WS_METHODS.todoIssueBodySubscribe,
      idleTtlMs: 30_000,
    }),
    archive: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:todo-archive:read",
      tag: WS_METHODS.todoArchiveRead,
      staleTimeMs: 30_000,
      idleTtlMs: 5 * 60_000,
    }),
    mutate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:todo-board:mutate",
      tag: WS_METHODS.todoBoardMutate,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }: { environmentId: string; input: TodoBoardMutateInput }) =>
          JSON.stringify([environmentId, input.cwd]),
      } satisfies AtomCommandConcurrency<{
        environmentId: string;
        input: TodoBoardMutateInput;
      }>,
    }),
    sequence: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:todo-board:sequence",
      tag: WS_METHODS.todoBoardSequence,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }: { environmentId: string; input: TodoBoardSequenceInput }) =>
          JSON.stringify([environmentId, input.cwd]),
      } satisfies AtomCommandConcurrency<{
        environmentId: string;
        input: TodoBoardSequenceInput;
      }>,
    }),
    regenerate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:todo-board:regenerate",
      tag: WS_METHODS.todoBoardRegenerate,
    }),
  };
}
