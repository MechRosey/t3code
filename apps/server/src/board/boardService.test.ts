import { it, describe, expect } from "@effect/vitest";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as TodoBoard from "./TodoBoard.ts";
import {
  type TodoBoardOutline,
  TodoBoardReadResult,
  type TodoBoardSnapshot,
} from "@t3tools/contracts/todoBoard";
import { serializeIssue, type BoardIssue } from "./frontmatter.ts";
import { ensureUnchanged } from "./issues.ts";
import { installBoard, readFixture } from "./fixtures.ts";

const TestLayer = TodoBoard.layer.pipe(Layer.provideMerge(NodeServices.layer));

interface MidFlightWrite {
  readonly path: string;
  readonly content: string;
  count: number;
}

const midFlight: { current: MidFlightWrite | null } = { current: null };

const conflictLayer = Layer.effect(
  FileSystem.FileSystem,
  Effect.map(FileSystem.FileSystem, (inner) =>
    FileSystem.make({
      ...inner,
      stat: (path) => {
        const trap = midFlight.current;
        if (trap === null || path !== trap.path) return inner.stat(path);
        trap.count += 1;
        return trap.count === 2
          ? Effect.andThen(inner.writeFileString(trap.path, trap.content), inner.stat(path))
          : inner.stat(path);
      },
    }),
  ),
).pipe(Layer.provideMerge(NodeServices.layer));

const conflictTestLayer = TodoBoard.layer.pipe(Layer.provideMerge(conflictLayer));

const sequenceRenameTrap: { failing: boolean } = { failing: false };

const sequenceRenameLayer = Layer.effect(
  FileSystem.FileSystem,
  Effect.map(FileSystem.FileSystem, (inner) =>
    FileSystem.make({
      ...inner,
      rename: (from, to) =>
        sequenceRenameTrap.failing && to.endsWith("SEQUENCE.md")
          ? Effect.fail(
              PlatformError.systemError({
                _tag: "PermissionDenied",
                module: "FileSystem",
                method: "rename",
                pathOrDescriptor: to,
                description: "EPERM",
              }),
            )
          : inner.rename(from, to),
    }),
  ),
).pipe(Layer.provideMerge(NodeServices.layer));

const sequenceRenameTestLayer = TodoBoard.layer.pipe(Layer.provideMerge(sequenceRenameLayer));

const TodoPointerContent = Schema.Struct({
  central: Schema.String,
  board: Schema.optional(Schema.String),
  created: Schema.optional(Schema.String),
});

const encodeTodoPointerContent = Schema.encodeSync(Schema.fromJsonString(TodoPointerContent));

const pointerHtml = (content: typeof TodoPointerContent.Type): string =>
  `<!doctype html><script type="application/json" id="todo-pointer">${encodeTodoPointerContent(content)}</script>`;

const encodeTodoBoardReadResult = Schema.encodeEffect(TodoBoardReadResult);

const setBoardTime = (stamp: string) =>
  Effect.sync(() => {
    const zoned = DateTime.makeZonedUnsafe(`${stamp.replace(" ", "T")}:00`, {
      adjustForTimeZone: true,
    });
    return DateTime.toEpochMillis(zoned);
  }).pipe(Effect.flatMap((millis) => TestClock.setTime(millis)));

const STALE_STAMP = "2026-01-01 00:00";

const writeIssue = Effect.fn("writeIssue")(function* (dir: string, id: string, status: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(dir, { recursive: true });
  const issue: BoardIssue = {
    fm: {
      id,
      title: id,
      status,
      created: STALE_STAMP,
      updated: STALE_STAMP,
      colour: undefined,
      epic: undefined,
      tags: [],
      links: { blocks: [], relates: [] },
    },
    body: "",
  };
  yield* fs.writeFileString(path.join(dir, `${id}.md`), serializeIssue(issue));
});

const expectSameBytes = (actual: Buffer, expected: Buffer) => {
  if (Buffer.compare(actual, expected) === 0) return;
  const a = actual.toString("utf8");
  const b = expected.toString("utf8");
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      throw new Error(
        `byte diff at ${i}: actual ${JSON.stringify(a.slice(i - 40, i + 40))} vs expected ${JSON.stringify(b.slice(i - 40, i + 40))}`,
      );
    }
  }
  throw new Error(`length diff: actual ${a.length} vs expected ${b.length}`);
};

describe("TodoBoard service", () => {
  it.layer(TestLayer)("reads", (it) => {
    it.effect("resolves a container board from a nested cwd with the export shape", () =>
      Effect.gen(function* () {
        const { cwd } = yield* installBoard("board-before");
        const board = yield* TodoBoard.TodoBoard;
        const snapshot = yield* board.read({ cwd });
        expect(snapshot.repoName).toBe("project");
        expect(snapshot.root.replace(/\\/g, "/")).toContain("project/.todo");
        expect(snapshot.issues.length).toBe(16);
        const root = snapshot.issues.find((issue) => issue.id === "0f853-board-foundation");
        expect(root).toMatchObject({
          depth: 0,
          parentId: null,
          status: "backlog",
          archived: false,
        });
        expect(typeof root?.rootHue).toBe("number");
        expect(root?.sections.brief.content).toBe(false);
        const child = snapshot.issues.find((issue) => issue.id === "6ba55-parser-fidelity");
        expect(child).toMatchObject({ depth: 1, parentId: "0f853-board-foundation" });
        expect(child?.rootHue).toBe(root?.rootHue);
        expect(child?.markerPath.replace(/\\/g, "/")).toContain(
          "0f853-board-foundation/6ba55-parser-fidelity/6ba55-parser-fidelity.md",
        );
      }),
    );

    it.effect("carries an unknown status and a non-numeric colour through the read", () =>
      Effect.gen(function* () {
        const { cwd } = yield* installBoard("board-quirks");
        const board = yield* TodoBoard.TodoBoard;
        const snapshot = yield* board.read({ cwd });
        const quirk = snapshot.issues.find((issue) => issue.id === "89c1f-quirk-carrier");
        expect(quirk?.status).toBe("wip");
        expect(quirk?.rootHue).toBeNull();
        const hue = snapshot.issues.find((issue) => issue.id === "f4028-hue-carrier");
        expect(hue?.rootHue).toBe(60);
        const encoded = yield* encodeTodoBoardReadResult(snapshot);
        expect(encoded.issues.find((issue) => issue.id === "89c1f-quirk-carrier")?.status).toBe(
          "wip",
        );
      }),
    );

    it.effect("follows a .todo.html pointer to the central board", () =>
      Effect.gen(function* () {
        const { target, boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const centralBoard = path.join(target, "central", "key", ".todo");
        yield* fs.makeDirectory(path.dirname(centralBoard), { recursive: true });
        yield* fs.copy(boardDir, centralBoard);
        yield* fs.writeFileString(
          path.join(target, "project", ".todo.html"),
          pointerHtml({ central: centralBoard, board: "key", created: "2026-09-20 12:00" }),
        );
        const board = yield* TodoBoard.TodoBoard;
        const snapshot = yield* board.read({ cwd });
        expect(snapshot.root).toBe(centralBoard);
      }),
    );

    it.effect("fails loud on a dangling pointer", () =>
      Effect.gen(function* () {
        const { target, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.writeFileString(
          path.join(target, "project", ".todo.html"),
          pointerHtml({ central: path.join(target, "missing", ".todo") }),
        );
        const board = yield* TodoBoard.TodoBoard;
        const error = yield* board.read({ cwd }).pipe(Effect.flip);
        expect(error.failure).toBe("pointer_dangling");
        expect(error.message).toBe(
          `Board pointer resolves to '${path.join(target, "missing", ".todo")}', which does not exist. The central board may have moved or been removed; re-register this repo or restore the board.`,
        );
      }),
    );

    it.effect("fails when no board resolves above the cwd", () =>
      Effect.gen(function* () {
        const { target } = yield* installBoard("board-before");
        const board = yield* TodoBoard.TodoBoard;
        const error = yield* board.read({ cwd: target }).pipe(Effect.flip);
        expect(error.failure).toBe("board_not_found");
      }),
    );

    it.effect("snapshots the planned sequence in file order, keeping only open tickets", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const board = yield* TodoBoard.TodoBoard;
        const sequencePath = path.join(boardDir, "SEQUENCE.md");
        const absent = yield* board.read({ cwd });
        expect(absent.sequence).toEqual([]);
        expect(absent.epicSequences).toEqual({ Foundation: [] });
        expect(yield* fs.exists(sequencePath)).toBe(false);

        yield* board.mutate({ action: "status", cwd, id: "e20d1-status-target", status: "doing" });
        const lines = [
          "﻿762b5",
          "",
          "6ba55",
          "762b5",
          "e20d1-status-target",
          "e",
          "e0ae5",
          "df3cf-archive-child",
          "zzzzz",
          "55041",
        ];
        const raw = `${lines.join("\r\n")}\r\n`;
        yield* fs.writeFileString(sequencePath, raw);

        const snapshot = yield* board.read({ cwd });

        expect(snapshot.sequence).toEqual([
          "762b5-comment-target",
          "6ba55-parser-fidelity",
          "e20d1-status-target",
          "55041-tag-target",
        ]);
        expect(snapshot.issues.length).toBe(16);
        expectSameBytes(Buffer.from(yield* fs.readFile(sequencePath)), Buffer.from(raw, "utf8"));

        yield* fs.writeFileString(
          path.join(boardDir, "4b42b-epic-carrier", "SEQUENCE.md"),
          "55041\r\nzzzzz\r\n6ba55\r\n762b5\r\ne0ae5\r\n",
        );
        const withEpic = yield* board.read({ cwd });
        expect(withEpic.epicSequences).toEqual({
          Foundation: ["55041-tag-target", "6ba55-parser-fidelity", "762b5-comment-target"],
        });
        expect(withEpic.sequence).toEqual(snapshot.sequence);
      }),
    );

    it.effect("reads a parallel group as one space-joined entry and normalises the rest", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const board = yield* TodoBoard.TodoBoard;
        const lines = [
          "762b5",
          "55041  6ba55\tzzzzz 762b5",
          "e0ae5 4b42b",
          "890fa 890fa",
          "67e0c",
          "890fa",
          "e0ae5 df3cf",
        ];
        yield* fs.writeFileString(path.join(boardDir, "SEQUENCE.md"), `${lines.join("\r\n")}\r\n`);

        const snapshot = yield* board.read({ cwd });

        expect(snapshot.sequence).toEqual([
          "762b5-comment-target",
          "55041-tag-target 6ba55-parser-fidelity",
          "4b42b-epic-carrier",
          "890fa-link-destination",
          "67e0c-link-target",
        ]);
      }),
    );

    it.effect("treats an unreadable SEQUENCE.md as an empty sequence", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const board = yield* TodoBoard.TodoBoard;
        yield* fs.makeDirectory(path.join(boardDir, "SEQUENCE.md"));

        const snapshot = yield* board.read({ cwd });

        expect(snapshot.sequence).toEqual([]);
        expect(snapshot.issues.length).toBe(16);

        yield* fs.makeDirectory(path.join(boardDir, "4b42b-epic-carrier", "SEQUENCE.md"));
        const epicUnreadable = yield* board.read({ cwd });
        expect(epicUnreadable.epicSequences).toEqual({ Foundation: [] });
      }),
    );

    it.effect("excludes archived subtrees from the read snapshot", () =>
      Effect.gen(function* () {
        const { cwd } = yield* installBoard("after-archive");
        const board = yield* TodoBoard.TodoBoard;
        const snapshot = yield* board.read({ cwd });
        expect(snapshot.issues.some((issue) => issue.id === "e0ae5-archive-target")).toBe(false);
        expect(snapshot.issues.some((issue) => issue.id === "df3cf-archive-child")).toBe(false);
        expect(snapshot.issues.some((issue) => issue.id === "e20d1-status-target")).toBe(true);
      }),
    );
  });

  it.layer(TestLayer)("reads the archive", (it) => {
    it.effect("reads each archived group as a whole-subtree snapshot", () =>
      Effect.gen(function* () {
        const { cwd } = yield* installBoard("after-archive");
        const board = yield* TodoBoard.TodoBoard;
        const archive = yield* board.readArchive({ cwd });
        expect(archive.repoName).toBe("project");
        expect(archive.boardRoot.replace(/\\/g, "/")).toContain("project/.todo");
        const group = archive.groups.find((entry) => entry.dirName === "e0ae5-archive-target");
        expect(group?.rootIssue).toMatchObject({
          id: "e0ae5-archive-target",
          title: "Archive target",
          status: "done",
          depth: 0,
          parentId: null,
          archived: true,
          rootHue: 270,
        });
        expect(group?.rootIssue?.markerPath.replace(/\\/g, "/")).toContain(
          "archive/e0ae5-archive-target/e0ae5-archive-target.md",
        );
        const child = group?.snapshot.issues.find((issue) => issue.id === "df3cf-archive-child");
        expect(child).toMatchObject({ archived: true, rootHue: 270 });
        expect(child?.markerPath.replace(/\\/g, "/")).toContain(
          "archive/e0ae5-archive-target/df3cf-archive-child/df3cf-archive-child.md",
        );
        expect(group?.snapshot.issues.length).toBe(2);
        expect(group?.snapshot.sequence).toEqual([]);
      }),
    );

    it.effect("keys duplicate-id groups by directory name, never issue id", () =>
      Effect.gen(function* () {
        const { cwd } = yield* installBoard("after-archive");
        const board = yield* TodoBoard.TodoBoard;
        const archive = yield* board.readArchive({ cwd });
        expect(archive.groups.map((group) => group.dirName)).toEqual([
          "9f7e2-orphan-group",
          "e0ae5-archive-target",
          "e0ae5-archive-target-2",
        ]);
        const dupes = archive.groups.filter((group) =>
          group.snapshot.issues.some((issue) => issue.id === "e0ae5-archive-target"),
        );
        expect(dupes.map((group) => group.dirName)).toEqual([
          "e0ae5-archive-target",
          "e0ae5-archive-target-2",
        ]);
        for (const group of dupes) {
          expect(group.rootIssue?.id).toBe("e0ae5-archive-target");
        }
      }),
    );

    it.effect("reports a marker-less group root as null and still reads its children", () =>
      Effect.gen(function* () {
        const { cwd } = yield* installBoard("after-archive");
        const board = yield* TodoBoard.TodoBoard;
        const archive = yield* board.readArchive({ cwd });
        const orphan = archive.groups.find((entry) => entry.dirName === "9f7e2-orphan-group");
        expect(orphan?.rootIssue).toBeNull();
        expect(orphan?.snapshot.issues.map((issue) => issue.id)).toEqual(["aa1b2-orphan-child"]);
      }),
    );

    it.effect("returns no groups for a board without an archive", () =>
      Effect.gen(function* () {
        const { cwd } = yield* installBoard("board-before");
        const board = yield* TodoBoard.TodoBoard;
        const archive = yield* board.readArchive({ cwd });
        expect(archive.groups).toEqual([]);
      }),
    );

    it.effect("keeps the archive read-only: mutations cannot reach an archived id", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("after-archive");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const markerPath = path.join(
          boardDir,
          "archive",
          "e0ae5-archive-target-2",
          "e0ae5-archive-target.md",
        );
        const before = yield* fs.readFileString(markerPath);
        const board = yield* TodoBoard.TodoBoard;
        const failure = yield* board
          .mutate({ action: "tag", cwd, id: "e0ae5-archive-target", tag: "beta" })
          .pipe(Effect.flip);
        expect(failure.failure).toBe("issue_not_found");
        expect(yield* fs.readFileString(markerPath)).toBe(before);
      }),
    );
  });

  it.layer(TestLayer)("mutates", (it) => {
    it.effect("status writes the skill's exact bytes", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        yield* setBoardTime("2026-09-20 12:00");
        const board = yield* TodoBoard.TodoBoard;
        const result = yield* board.mutate({
          action: "status",
          cwd,
          id: "e20d1-status-target",
          status: "doing",
        });
        expect(result.issue.status).toBe("doing");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const written = yield* fs.readFile(
          path.join(boardDir, "e20d1-status-target", "e20d1-status-target.md"),
        );
        expectSameBytes(
          Buffer.from(written),
          yield* readFixture("after-status/e20d1-status-target/e20d1-status-target.md"),
        );
      }),
    );

    it.effect("comment writes the skill's exact bytes", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const golden = (yield* readFixture(
          "after-comment/762b5-comment-target/762b5-comment-target.md",
        )).toString("utf8");
        const stamp = /- \*\*(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\*\*/.exec(golden)?.[1];
        expect(stamp).toBeDefined();
        yield* setBoardTime(stamp!);
        const board = yield* TodoBoard.TodoBoard;
        yield* board.mutate({
          action: "comment",
          cwd,
          id: "762b5-comment-target",
          text: "A comment lands here.",
          by: "tester",
        });
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const written = yield* fs.readFileString(
          path.join(boardDir, "762b5-comment-target", "762b5-comment-target.md"),
        );
        const expected = golden.replace("updated: 2026-09-20 12:00", `updated: ${stamp}`);
        expectSameBytes(Buffer.from(written, "utf8"), Buffer.from(expected, "utf8"));
      }),
    );

    it.effect("rollup writes the skill's exact bytes on the parent", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        yield* setBoardTime("2026-09-20 12:00");
        const board = yield* TodoBoard.TodoBoard;
        const result = yield* board.mutate({
          action: "rollup",
          cwd,
          id: "0fef4-rollup-grandchild",
          status: "done",
          text: "Resolved cleanly",
        });
        expect(result.issue.id).toBe("e594b-rollup-child");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const written = yield* fs.readFileString(
          path.join(boardDir, "e594b-rollup-child", "e594b-rollup-child.md"),
        );
        expectSameBytes(
          Buffer.from(written, "utf8"),
          yield* readFixture("after-rollup/e594b-rollup-child/e594b-rollup-child.md"),
        );
      }),
    );

    it.effect(
      "refuses to cancel a parent with open children, lets it go done, and archives only closed subtrees",
      () =>
        Effect.gen(function* () {
          const { boardDir, cwd } = yield* installBoard("board-before");
          yield* setBoardTime("2026-09-20 12:00");
          const board = yield* TodoBoard.TodoBoard;
          const guarded = yield* board
            .mutate({ action: "status", cwd, id: "e594b-rollup-child", status: "cancelled" })
            .pipe(Effect.flip);
          expect(guarded.failure).toBe("open_children");
          expect(guarded.message).toBe(
            "Cannot set e594b-rollup-child to cancelled - it has open children:\n  0fef4-rollup-grandchild [backlog]\nUse -Force to override.",
          );
          const forcedCancel = yield* board.mutate({
            action: "status",
            cwd,
            id: "e594b-rollup-child",
            status: "cancelled",
            force: true,
          });
          expect(forcedCancel.issue.status).toBe("cancelled");
          const delegated = yield* board.mutate({
            action: "status",
            cwd,
            id: "e594b-rollup-child",
            status: "done",
          });
          expect(delegated.issue.status).toBe("done");
          const openArchive = yield* board
            .mutate({ action: "archive", cwd, id: "e594b-rollup-child" })
            .pipe(Effect.flip);
          expect(openArchive.failure).toBe("subtree_open");
          expect(openArchive.message).toBe(
            "Cannot archive e594b-rollup-child - subtree has open issues:\n  0fef4-rollup-grandchild [backlog]",
          );
          yield* board.mutate({
            action: "status",
            cwd,
            id: "0fef4-rollup-grandchild",
            status: "done",
          });
          yield* board.mutate({ action: "archive", cwd, id: "e594b-rollup-child" });
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const archived = yield* fs.exists(path.join(boardDir, "archive", "e594b-rollup-child"));
          expect(archived).toBe(true);
          expect(yield* fs.exists(path.join(boardDir, "e594b-rollup-child"))).toBe(false);
        }),
    );

    it.effect("cancels the whole open subtree bottom-up with openChildren close", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        yield* setBoardTime("2026-09-20 12:00");
        const board = yield* TodoBoard.TodoBoard;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parentDir = path.join(boardDir, "0f853-board-foundation", "6ba55-parser-fidelity");
        yield* writeIssue(path.join(parentDir, "aaaaa-done-leaf"), "aaaaa-done-leaf", "done");
        yield* fs.writeFileString(
          path.join(boardDir, "SEQUENCE.md"),
          "6ba55\r\nd897a\r\n762b5\r\n",
        );

        const result = yield* board.mutate({
          action: "status",
          cwd,
          id: "0f853-board-foundation",
          status: "cancelled",
          openChildren: "close",
        });

        expect(result.issue.status).toBe("cancelled");
        const snapshot = yield* board.read({ cwd });
        const statusOf = (id: string) => snapshot.issues.find((issue) => issue.id === id)?.status;
        expect(statusOf("0f853-board-foundation")).toBe("cancelled");
        expect(statusOf("6ba55-parser-fidelity")).toBe("cancelled");
        expect(statusOf("d897a-byte-round-trip")).toBe("cancelled");
        expect(statusOf("aaaaa-done-leaf")).toBe("done");
        expect(snapshot.issues.find((issue) => issue.id === "aaaaa-done-leaf")?.updated).toBe(
          STALE_STAMP,
        );
        expect(
          yield* fs.exists(
            path.join(parentDir, "d897a-byte-round-trip", "d897a-byte-round-trip.md"),
          ),
        ).toBe(true);
        const sequenceText = yield* fs.readFileString(path.join(boardDir, "SEQUENCE.md"));
        expect(sequenceText).not.toContain("6ba55");
        expect(sequenceText).not.toContain("d897a");
        expect(sequenceText).toContain("762b5");
      }),
    );

    it.effect("moves open children up to the grandparent with openChildren deparent", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        yield* setBoardTime("2026-09-20 12:00");
        const board = yield* TodoBoard.TodoBoard;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cancelledDir = path.join(boardDir, "0f853-board-foundation", "6ba55-parser-fidelity");
        yield* writeIssue(
          path.join(cancelledDir, "bbbbb-closed-child"),
          "bbbbb-closed-child",
          "done",
        );

        const result = yield* board.mutate({
          action: "status",
          cwd,
          id: "6ba55-parser-fidelity",
          status: "cancelled",
          openChildren: "deparent",
        });

        expect(result.issue.status).toBe("cancelled");
        const snapshot = yield* board.read({ cwd });
        const find = (id: string) => snapshot.issues.find((issue) => issue.id === id);
        expect(find("d897a-byte-round-trip")).toMatchObject({
          parentId: "0f853-board-foundation",
          depth: 1,
          status: "backlog",
        });
        expect(find("d897a-byte-round-trip")?.markerPath.replace(/\\/g, "/")).toContain(
          "0f853-board-foundation/d897a-byte-round-trip/d897a-byte-round-trip.md",
        );
        expect(find("bbbbb-closed-child")).toMatchObject({
          parentId: "6ba55-parser-fidelity",
          status: "done",
        });
        expect(yield* fs.exists(path.join(cancelledDir, "d897a-byte-round-trip"))).toBe(false);
        const moved = yield* fs.readFileString(
          path.join(
            boardDir,
            "0f853-board-foundation",
            "d897a-byte-round-trip",
            "d897a-byte-round-trip.md",
          ),
        );
        expect(moved).not.toContain("colour:");
      }),
    );

    it.effect(
      "promotes open children to top level with a fresh colour when the parent is a root",
      () =>
        Effect.gen(function* () {
          const { boardDir, cwd } = yield* installBoard("board-before");
          yield* setBoardTime("2026-09-20 12:00");
          const board = yield* TodoBoard.TodoBoard;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const rootDir = path.join(boardDir, "e594b-rollup-child");
          yield* writeIssue(
            path.join(rootDir, "ccccc-closed-child"),
            "ccccc-closed-child",
            "cancelled",
          );

          yield* board.mutate({
            action: "status",
            cwd,
            id: "e594b-rollup-child",
            status: "cancelled",
            openChildren: "deparent",
          });

          const snapshot = yield* board.read({ cwd });
          const find = (id: string) => snapshot.issues.find((issue) => issue.id === id);
          expect(find("0fef4-rollup-grandchild")).toMatchObject({
            parentId: null,
            depth: 0,
            rootHue: 15,
          });
          expect(find("ccccc-closed-child")).toMatchObject({ parentId: "e594b-rollup-child" });
          expect(find("e594b-rollup-child")?.status).toBe("cancelled");
          const promoted = yield* fs.readFileString(
            path.join(boardDir, "0fef4-rollup-grandchild", "0fef4-rollup-grandchild.md"),
          );
          expect(promoted).toContain("colour: 15");
        }),
    );

    it.effect("changes nothing when a deparent destination is already taken", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        yield* setBoardTime("2026-09-20 12:00");
        const board = yield* TodoBoard.TodoBoard;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const grandparentDir = path.join(boardDir, "0f853-board-foundation");
        const cancelledDir = path.join(grandparentDir, "6ba55-parser-fidelity");
        yield* writeIssue(
          path.join(cancelledDir, "zzzzz-open-child"),
          "zzzzz-open-child",
          "backlog",
        );
        yield* fs.makeDirectory(path.join(grandparentDir, "zzzzz-open-child"));

        const error = yield* board
          .mutate({
            action: "status",
            cwd,
            id: "6ba55-parser-fidelity",
            status: "cancelled",
            openChildren: "deparent",
          })
          .pipe(Effect.flip);

        expect(error.failure).toBe("conflict");
        expect(error.message).toContain("zzzzz-open-child");
        const snapshot = yield* board.read({ cwd });
        const find = (id: string) => snapshot.issues.find((issue) => issue.id === id);
        expect(find("6ba55-parser-fidelity")?.status).toBe("backlog");
        expect(find("d897a-byte-round-trip")?.parentId).toBe("6ba55-parser-fidelity");
        expect(find("zzzzz-open-child")?.parentId).toBe("6ba55-parser-fidelity");
      }),
    );

    it.effect("migrates a drifted marker name to the canonical name on mutation", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-drift");
        yield* setBoardTime("2026-09-20 13:43");
        const board = yield* TodoBoard.TodoBoard;
        const result = yield* board.mutate({
          action: "tag",
          cwd,
          id: "a4be6-drift-target",
          tag: "beta",
        });
        expect(result.issue.markerPath.replace(/\\/g, "/")).toContain(
          "a4be6-drift-target/a4be6-drift-target.md",
        );
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const canonical = path.join(boardDir, "a4be6-drift-target", "a4be6-drift-target.md");
        expectSameBytes(
          Buffer.from(yield* fs.readFile(canonical)),
          yield* readFixture("after-tag-drift/a4be6-drift-target/a4be6-drift-target.md"),
        );
        expect(
          yield* fs.exists(
            path.join(boardDir, "a4be6-drift-target", "a4be6-drift-target-renamed.md"),
          ),
        ).toBe(false);
      }),
    );

    it.effect("reports an ambiguous id instead of picking one", () =>
      Effect.gen(function* () {
        const { cwd } = yield* installBoard("board-before");
        const board = yield* TodoBoard.TodoBoard;
        const error = yield* board
          .mutate({ action: "tag", cwd, id: "e", tag: "x" })
          .pipe(Effect.flip);
        expect(error.failure).toBe("ambiguous_issue_id");
      }),
    );

    it.effect("serializes concurrent mutations so both land", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        yield* setBoardTime("2026-09-20 12:00");
        const board = yield* TodoBoard.TodoBoard;
        yield* Effect.all(
          [
            board.mutate({ action: "tag", cwd, id: "762b5-comment-target", tag: "beta" }),
            board.mutate({
              action: "comment",
              cwd,
              id: "762b5-comment-target",
              text: "Landed while a tag was in flight.",
            }),
          ],
          { concurrency: 2 },
        );
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const written = yield* fs.readFileString(
          path.join(boardDir, "762b5-comment-target", "762b5-comment-target.md"),
        );
        expect(written).toContain("tags: [beta]");
        expect(written).toContain("Landed while a tag was in flight.");
      }),
    );

    it.effect("applies a mutation to fresh content written after the caller last read", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        yield* setBoardTime("2026-09-20 12:00");
        const board = yield* TodoBoard.TodoBoard;
        yield* board.read({ cwd });
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const markerPath = path.join(boardDir, "762b5-comment-target", "762b5-comment-target.md");
        const original = yield* fs.readFileString(markerPath);
        const external = original.replace("## Links", "## Links\n\n- hand edit by the skill");
        yield* fs.writeFileString(markerPath, external);
        yield* board.mutate({ action: "tag", cwd, id: "762b5-comment-target", tag: "beta" });
        const written = yield* fs.readFileString(markerPath);
        expect(written).toContain("hand edit by the skill");
        expect(written).toContain("tags: [beta]");
      }),
    );
  });

  it.layer(TestLayer)("sets the sequence", (it) => {
    it.effect("replaces the file wholesale with short ids and keeps only open tickets", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const board = yield* TodoBoard.TodoBoard;
        const sequencePath = path.join(boardDir, "SEQUENCE.md");
        yield* board.mutate({ action: "status", cwd, id: "e20d1-status-target", status: "doing" });
        yield* fs.writeFileString(sequencePath, "zzzzz\r\n55041\r\n");

        const result = yield* board.setSequence({
          cwd,
          ids: ["762b5", "6ba55-parser-fidelity", "762b5", "e0ae5", "df3cf", "e20d1"],
        });

        expect(result.sequence).toEqual([
          "762b5-comment-target",
          "6ba55-parser-fidelity",
          "e20d1-status-target",
        ]);
        expectSameBytes(
          Buffer.from(yield* fs.readFile(sequencePath)),
          Buffer.from("762b5\n6ba55\ne20d1\n", "utf8"),
        );
        expect(yield* fs.exists(`${sequencePath}.tmp`)).toBe(false);
        expect((yield* board.read({ cwd })).sequence).toEqual(result.sequence);
      }),
    );

    it.effect("rejects unknown and ambiguous ids and leaves the file alone", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const board = yield* TodoBoard.TodoBoard;
        const sequencePath = path.join(boardDir, "SEQUENCE.md");
        yield* fs.writeFileString(sequencePath, "762b5\n");

        const unknown = yield* board
          .setSequence({ cwd, ids: ["762b5", "zzzzz"] })
          .pipe(Effect.flip);
        const ambiguous = yield* board.setSequence({ cwd, ids: ["e"] }).pipe(Effect.flip);

        expect(unknown.failure).toBe("issue_not_found");
        expect(ambiguous.failure).toBe("ambiguous_issue_id");
        expect(yield* fs.readFileString(sequencePath)).toBe("762b5\n");
      }),
    );

    it.effect("prunes every sequence file on done and cancelled and never on doing", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const board = yield* TodoBoard.TodoBoard;
        const sequencePath = path.join(boardDir, "SEQUENCE.md");
        const epicSequencePath = path.join(boardDir, "4b42b-epic-carrier", "SEQUENCE.md");
        const setStatus = (id: string, status: string) =>
          board.mutate({ action: "status", cwd, id, status });
        yield* board.setSequence({
          cwd,
          ids: ["762b5", "e20d1", "55041", "4b42b", "67e0c", "890fa"],
        });
        yield* board.setSequence({
          cwd,
          epic: "Foundation",
          ids: ["762b5", "55041", "67e0c", "890fa"],
        });

        yield* setStatus("e20d1-status-target", "doing");
        yield* setStatus("e20d1-status-target", "read");
        yield* setStatus("4b42b-epic-carrier", "read");
        yield* setStatus("67e0c-link-target", "doing");
        yield* setStatus("67e0c-link-target", "backlog");
        expect(yield* fs.readFileString(sequencePath)).toBe(
          "762b5\ne20d1\n55041\n4b42b\n67e0c\n890fa\n",
        );
        expect(yield* fs.readFileString(epicSequencePath)).toBe("762b5\n55041\n67e0c\n890fa\n");

        yield* setStatus("762b5-comment-target", "done");
        yield* setStatus("55041-tag-target", "cancelled");

        expect(yield* fs.readFileString(sequencePath)).toBe("e20d1\n4b42b\n67e0c\n890fa\n");
        expect(yield* fs.readFileString(epicSequencePath)).toBe("67e0c\n890fa\n");
      }),
    );

    it.effect("routes an epic write to the epic root folder and leaves the no-epic file", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const board = yield* TodoBoard.TodoBoard;
        const sequencePath = path.join(boardDir, "SEQUENCE.md");
        const epicSequencePath = path.join(boardDir, "4b42b-epic-carrier", "SEQUENCE.md");
        yield* fs.writeFileString(sequencePath, "762b5\r\n");

        const result = yield* board.setSequence({
          cwd,
          epic: "Foundation",
          ids: ["55041", "e0ae5", "6ba55", "55041"],
        });

        expect(result.sequence).toEqual(["55041-tag-target", "6ba55-parser-fidelity"]);
        expect(yield* fs.readFileString(epicSequencePath)).toBe("55041\n6ba55\n");
        expect(yield* fs.readFileString(sequencePath)).toBe("762b5\r\n");
        const snapshot = yield* board.read({ cwd });
        expect(snapshot.sequence).toEqual(["762b5-comment-target"]);
        expect(snapshot.epicSequences).toEqual({ Foundation: result.sequence });

        yield* board.setSequence({ cwd, ids: ["890fa"] });
        expect(yield* fs.readFileString(epicSequencePath)).toBe("55041\n6ba55\n");
      }),
    );

    it.effect("fails an epic write with no root ticket and writes nothing", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const board = yield* TodoBoard.TodoBoard;

        const error = yield* board
          .setSequence({ cwd, epic: "Missing", ids: ["762b5"] })
          .pipe(Effect.flip);

        expect(error.failure).toBe("epic_not_found");
        expect(error.message).toContain("Missing");
        expect(yield* fs.exists(path.join(boardDir, "SEQUENCE.md"))).toBe(false);
        expect(yield* fs.exists(path.join(boardDir, "4b42b-epic-carrier", "SEQUENCE.md"))).toBe(
          false,
        );
      }),
    );

    it.effect("prunes each sequence file independently when another file cannot be used", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const board = yield* TodoBoard.TodoBoard;
        const sequencePath = path.join(boardDir, "SEQUENCE.md");
        const epicSequencePath = path.join(boardDir, "4b42b-epic-carrier", "SEQUENCE.md");
        const unrelatedMarkerPath = path.join(
          boardDir,
          "4fbef-link-remove-target",
          "4fbef-link-remove-target.md",
        );
        const setStatus = (id: string, status: string) =>
          board.mutate({ action: "status", cwd, id, status });

        yield* fs.makeDirectory(sequencePath);
        yield* fs.writeFileString(epicSequencePath, "762b5\n55041\n");
        yield* setStatus("762b5-comment-target", "done");
        expect(yield* fs.readFileString(epicSequencePath)).toBe("55041\n");

        yield* fs.remove(sequencePath, { recursive: true });
        yield* fs.remove(epicSequencePath);
        yield* fs.makeDirectory(epicSequencePath);
        yield* fs.writeFileString(sequencePath, "55041\n67e0c\n");
        yield* setStatus("55041-tag-target", "cancelled");
        expect(yield* fs.readFileString(sequencePath)).toBe("67e0c\n");

        yield* fs.remove(epicSequencePath, { recursive: true });
        yield* fs.writeFileString(epicSequencePath, "67e0c\n890fa\n");
        yield* fs.writeFileString(sequencePath, "67e0c\n890fa\n");
        yield* fs.remove(unrelatedMarkerPath);
        yield* fs.makeDirectory(unrelatedMarkerPath);
        yield* Effect.exit(setStatus("67e0c-link-target", "done"));
        expect(yield* fs.readFileString(sequencePath)).toBe("890fa\n");
        expect(yield* fs.readFileString(epicSequencePath)).toBe("890fa\n");
      }),
    );

    it.effect("prune keeps every line it cannot resolve verbatim", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const board = yield* TodoBoard.TodoBoard;
        const sequencePath = path.join(boardDir, "SEQUENCE.md");
        yield* fs.writeFileString(
          sequencePath,
          "<<<<<<< HEAD\r\n762b5\r\n=======\r\ne20d1-archived-elsewhere\r\n55041\r\n>>>>>>> branch\r\n",
        );

        yield* board.mutate({ action: "status", cwd, id: "762b5-comment-target", status: "done" });

        expect(yield* fs.readFileString(sequencePath)).toBe(
          "<<<<<<< HEAD\r\n=======\r\ne20d1-archived-elsewhere\r\n55041\r\n>>>>>>> branch\r\n",
        );
      }),
    );

    it.effect("never creates the file and never rewrites it when the ticket is absent", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const board = yield* TodoBoard.TodoBoard;
        const sequencePath = path.join(boardDir, "SEQUENCE.md");

        yield* board.mutate({ action: "status", cwd, id: "762b5-comment-target", status: "done" });
        expect(yield* fs.exists(sequencePath)).toBe(false);

        yield* fs.writeFileString(sequencePath, "55041\r\n");
        yield* board.mutate({
          action: "status",
          cwd,
          id: "890fa-link-destination",
          status: "done",
        });
        expect(yield* fs.readFileString(sequencePath)).toBe("55041\r\n");
      }),
    );

    it.effect("writes a parallel group on one line and round-trips it through a read", () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const board = yield* TodoBoard.TodoBoard;
        const sequencePath = path.join(boardDir, "SEQUENCE.md");

        const result = yield* board.setSequence({
          cwd,
          ids: ["55041 6ba55", "762b5", "e0ae5 890fa", "55041", "67e0c 67e0c"],
        });

        expect(result.sequence).toEqual([
          "55041-tag-target 6ba55-parser-fidelity",
          "762b5-comment-target",
          "890fa-link-destination",
          "67e0c-link-target",
        ]);
        expect(yield* fs.readFileString(sequencePath)).toBe("55041 6ba55\n762b5\n890fa\n67e0c\n");
        expect((yield* board.read({ cwd })).sequence).toEqual(result.sequence);
        const again = yield* board.setSequence({ cwd, ids: result.sequence });
        expect(again.sequence).toEqual(result.sequence);
        expect(yield* fs.readFileString(sequencePath)).toBe("55041 6ba55\n762b5\n890fa\n67e0c\n");

        const unknown = yield* board.setSequence({ cwd, ids: ["762b5 zzzzz"] }).pipe(Effect.flip);
        expect(unknown.failure).toBe("issue_not_found");
        expect(yield* fs.readFileString(sequencePath)).toBe("55041 6ba55\n762b5\n890fa\n67e0c\n");
      }),
    );

    it.effect(
      "removes a closed ticket from its group, collapses it, and keeps unresolved lines",
      () =>
        Effect.gen(function* () {
          const { boardDir, cwd } = yield* installBoard("board-before");
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const board = yield* TodoBoard.TodoBoard;
          const sequencePath = path.join(boardDir, "SEQUENCE.md");
          const setStatus = (id: string, status: string) =>
            board.mutate({ action: "status", cwd, id, status });
          yield* fs.writeFileString(
            sequencePath,
            "762b5 55041 6ba55\r\n67e0c 890fa\n<<<<<<< HEAD\n762b5 zzzzz\n55041 4b42b\r\n",
          );

          yield* setStatus("762b5-comment-target", "done");
          expect(yield* fs.readFileString(sequencePath)).toBe(
            "55041 6ba55\r\n67e0c 890fa\n<<<<<<< HEAD\n762b5 zzzzz\n55041 4b42b\r\n",
          );

          yield* setStatus("55041-tag-target", "cancelled");
          expect(yield* fs.readFileString(sequencePath)).toBe(
            "6ba55\r\n67e0c 890fa\n<<<<<<< HEAD\n762b5 zzzzz\n4b42b\r\n",
          );

          yield* setStatus("890fa-link-destination", "done");
          expect(yield* fs.readFileString(sequencePath)).toBe(
            "6ba55\r\n67e0c\n<<<<<<< HEAD\n762b5 zzzzz\n4b42b\r\n",
          );
        }),
    );

    it.effect("drops an archived id instead of rejecting it", () =>
      Effect.gen(function* () {
        const { cwd } = yield* installBoard("after-archive");
        const board = yield* TodoBoard.TodoBoard;

        const result = yield* board.setSequence({
          cwd,
          ids: ["e20d1", "e0ae5-archive-target"],
        });

        expect(result.sequence).toEqual(["e20d1-status-target"]);
      }),
    );
  });
});

describe("sequence prune failure", () => {
  it.effect("still completes the status change when the prune cannot rewrite SEQUENCE.md", () =>
    Effect.gen(function* () {
      const { boardDir, cwd } = yield* installBoard("board-before");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const board = yield* TodoBoard.TodoBoard;
      const sequencePath = path.join(boardDir, "SEQUENCE.md");
      yield* fs.writeFileString(sequencePath, "762b5\n55041\n");
      sequenceRenameTrap.failing = true;

      const result = yield* board
        .mutate({ action: "status", cwd, id: "762b5-comment-target", status: "done" })
        .pipe(Effect.ensuring(Effect.sync(() => (sequenceRenameTrap.failing = false))));

      expect(result.issue.status).toBe("done");
      expect(yield* fs.readFileString(sequencePath)).toBe("762b5\n55041\n");
      expect((yield* board.read({ cwd })).sequence).toEqual(["55041-tag-target"]);
    }).pipe(Effect.provide(sequenceRenameTestLayer)),
  );
});

describe("ensureUnchanged", () => {
  it("accepts an unchanged marker file and rejects a changed one", () => {
    expect(() => ensureUnchanged({ mtimeMs: 5, size: 10 }, { mtimeMs: 5, size: 10 })).not.toThrow();
    expect(() => ensureUnchanged({ mtimeMs: 5, size: 10 }, { mtimeMs: 6, size: 10 })).toThrow();
    expect(() => ensureUnchanged({ mtimeMs: 5, size: 10 }, { mtimeMs: 5, size: 11 })).toThrow();
  });
});

describe("mid-flight conflict", () => {
  it.effect("surfaces a mid-flight external write as a typed conflict failure", () =>
    Effect.gen(function* () {
      const { boardDir, cwd } = yield* installBoard("board-before");
      yield* setBoardTime("2026-09-20 12:00");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const markerPath = path.join(boardDir, "762b5-comment-target", "762b5-comment-target.md");
      const original = yield* fs.readFileString(markerPath);
      midFlight.current = {
        path: markerPath,
        content: original.replace("## Links", "## Links\n\n- mid-flight external edit"),
        count: 0,
      };
      const board = yield* TodoBoard.TodoBoard;
      const failure = yield* board
        .mutate({ action: "tag", cwd, id: "762b5-comment-target", tag: "beta" })
        .pipe(Effect.flip);
      expect(failure.failure).toBe("conflict");
      const written = yield* fs.readFileString(markerPath);
      expect(written).toContain("mid-flight external edit");
      expect(written).not.toContain("tags: [beta]");
    }).pipe(Effect.provide(conflictTestLayer)),
  );
});

describe("board watching", () => {
  it.live(
    "streams the snapshot first and again after every change, then releases the watcher",
    () =>
      Effect.gen(function* () {
        const { boardDir, cwd } = yield* installBoard("board-before");
        const board = yield* TodoBoard.TodoBoard;
        const seen = yield* Queue.unbounded<TodoBoardSnapshot>();
        yield* Stream.runForEach(board.stream({ cwd }), (snapshot) =>
          Queue.offer(seen, snapshot),
        ).pipe(Effect.forkScoped);

        const first = yield* Queue.take(seen);
        expect(first.issues.length).toBe(16);

        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const markerPath = path.join(boardDir, "762b5-comment-target", "762b5-comment-target.md");
        const original = yield* fs.readFileString(markerPath);
        const external = original.replace("## Links", "## Links\n\n- watcher probe edit");
        yield* fs.writeFileString(markerPath, external);

        const second = yield* Queue.take(seen);
        const changed = second.issues.find((issue) => issue.id === "762b5-comment-target");
        expect(changed?.body).toContain("watcher probe edit");
        expect(second.sequence).toEqual([]);

        yield* fs.writeFileString(path.join(boardDir, "SEQUENCE.md"), "762b5\n");

        const third = yield* Queue.take(seen);
        expect(third.sequence).toEqual(["762b5-comment-target"]);
      }).pipe(Effect.timeout("30 seconds"), Effect.scoped, Effect.provide(TestLayer)),
  );

  it.live("streams an outline without bodies, and one ticket's body only when it changes", () =>
    Effect.gen(function* () {
      const { cwd } = yield* installBoard("board-before");
      const board = yield* TodoBoard.TodoBoard;
      const outlines = yield* Queue.unbounded<TodoBoardOutline>();
      const bodies = yield* Queue.unbounded<string | null>();
      yield* Stream.runForEach(board.streamOutline({ cwd }), (outline) =>
        Queue.offer(outlines, outline),
      ).pipe(Effect.forkScoped);
      const first = yield* Queue.take(outlines);
      expect(first.issues).toHaveLength(16);
      expect(first.issues.filter((issue) => "body" in issue)).toEqual([]);
      yield* Stream.runForEach(
        board.streamIssueBody({ cwd, id: "762b5-comment-target" }),
        ({ body }) => Queue.offer(bodies, body),
      ).pipe(Effect.forkScoped);
      expect(yield* Queue.take(bodies)).not.toContain("own comment");

      yield* board.mutate({ action: "comment", cwd, id: "55041", text: "other comment" });
      yield* Queue.take(outlines);
      yield* board.mutate({ action: "comment", cwd, id: "762b5", text: "own comment" });

      const next = yield* Queue.take(bodies);
      expect(next).toContain("own comment");
      expect(next).not.toContain("other comment");
    }).pipe(Effect.timeout("30 seconds"), Effect.scoped, Effect.provide(TestLayer)),
  );
});
