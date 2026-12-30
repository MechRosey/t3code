import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { TodoBoardSequenceInput, TodoBoardSequenceResult } from "@t3tools/contracts/todoBoard";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as TodoBoard from "../../../board/TodoBoard.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ProjectService.ProjectService,
  TodoBoard.TodoBoard,
];

const projectId = Schema.optional(
  ProjectId.annotate({ description: "Project. Default: this thread's project." }),
);

const TodoTicket = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  parentId: Schema.optionalKey(Schema.String),
  epic: Schema.optionalKey(Schema.String),
  blocks: Schema.optionalKey(Schema.Array(Schema.String)),
  blockedBy: Schema.optionalKey(Schema.Array(Schema.String)),
});

const TodoBoardOverview = Schema.Struct({
  root: Schema.String,
  sequence: Schema.Array(Schema.String),
  epicSequences: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.String))),
  open: Schema.Array(TodoTicket),
});

const TodoReadTool = Tool.make("t3_todo_read", {
  description:
    "Read a project's todo board: the planned `sequence` of ticket ids for work in no epic, `epicSequences` (the planned ticket ids of each epic that has any, keyed by epic name; an entry of several ids separated by spaces is a parallel group worked at the same time), and each open ticket with status, tags, parent, epic, `blocks` and `blockedBy`.",
  parameters: Schema.Struct({ projectId }),
  success: TodoBoardOverview,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const TodoSetSequenceTool = Tool.make("t3_todo_set_sequence", {
  description:
    "Replace one planned ticket order with `ids` (todo ticket ids, short or full): the project's no-epic order, or with `epic` set, that epic's order. An entry of several ids separated by spaces is a parallel group worked at the same time. The whole order is replaced, so omitted ids leave it. Closed tickets are dropped; unknown ids and an `epic` with no root ticket fail. Returns the saved `sequence`.",
  parameters: Schema.Struct({
    projectId,
    ids: TodoBoardSequenceInput.fields.ids,
    epic: TodoBoardSequenceInput.fields.epic,
  }),
  success: TodoBoardSequenceResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true);

export const TodoToolkit = Toolkit.make(TodoReadTool, TodoSetSequenceTool);
