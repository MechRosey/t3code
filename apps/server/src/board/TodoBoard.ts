import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  type TodoBoardIssue,
  type TodoBoardMutateInput,
  type TodoBoardOpenChildrenMode,
  type TodoBoardOutline,
  type TodoBoardRegenerateTarget,
  type TodoBoardSequenceInput,
  type TodoBoardSequenceResult,
  type TodoBoardSnapshot,
  type TodoIssue,
  type TodoIssueBody,
  TodoBoardError,
} from "@t3tools/contracts/todoBoard";
import type { TodoArchiveGroup, TodoArchiveReadResult } from "@t3tools/contracts/todoBoard";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { epicRootIssues } from "@t3tools/shared/todoEpics";
import { sequenceEntryIds } from "@t3tools/shared/todoSequence";

import {
  regenerationArtifacts,
  runTodoSkillRegeneration,
  todoSkillScriptPath,
} from "./regenerate.ts";
import * as ProcessRunner from "../processRunner.ts";
import { parseIssue, serializeIssue, type BoardIssue } from "./frontmatter.ts";
import {
  ensureUnchanged,
  findIssueDirName,
  isArchivedPath,
  isIssueMarkerFile,
  type IssueDirLookup,
  MarkerConflictError,
  repoDisplayName,
  makeLinkResolver,
} from "./issues.ts";
import {
  applyComment,
  applyDepthColour,
  applyLink,
  applyRollup,
  applyStatus,
  applyTag,
  assertDeparentDestinationsFree,
  assertStatusChildrenGuard,
  assertSubtreeClosed,
  BoardRuleError,
  type DeparentMove,
  openSubtreeCloseOrder,
  planDeparentMoves,
} from "./mutations.ts";
import { getSectionMap, type IssueSections } from "./sections.ts";
import {
  isClosedStatus,
  parseSequenceRefs,
  removeSequenceRef,
  resolveSequence,
  SEQUENCE_FILE,
  SEQUENCE_TEMP_FILE,
  serializeSequence,
} from "./sequence.ts";
import { canonicalStatus } from "./vocabulary.ts";

type TodoBoardFailure = TodoBoardError["failure"];

interface MarkerStat {
  readonly mtimeMs: number;
  readonly size: number;
}

interface ParsedMarker {
  readonly stat: MarkerStat;
  readonly issue: BoardIssue;
  readonly sections: TodoIssue["sections"];
  built?: TodoIssue;
}

interface IssueDir {
  readonly name: string;
  readonly rel: string;
  readonly markerRel: string;
}

interface WatchEntry {
  refCount: number;
  readonly scope: Scope.Closeable;
  readonly changes: PubSub.PubSub<{ readonly seq: number; readonly snapshot: TodoBoardSnapshot }>;
  readonly state: Ref.Ref<{ seq: number; snapshot: TodoBoardSnapshot | null }>;
  readonly refreshGate: Semaphore.Semaphore;
}

const CANCELLED_STATUS = "cancelled";
const MARKER_READ_CONCURRENCY = 32;
const POINTER_FILE = ".todo.html";
const POINTER_PATTERN = /<script\b[^>]*\bid="todo-pointer"[^>]*>([\s\S]*?)<\/script>/;

export class TodoBoard extends Context.Service<
  TodoBoard,
  {
    readonly read: (input: {
      readonly cwd: string;
    }) => Effect.Effect<TodoBoardSnapshot, TodoBoardError>;
    readonly readArchive: (input: {
      readonly cwd: string;
    }) => Effect.Effect<TodoArchiveReadResult, TodoBoardError>;
    readonly mutate: (
      input: TodoBoardMutateInput,
    ) => Effect.Effect<{ readonly issue: TodoIssue }, TodoBoardError>;
    readonly setSequence: (
      input: TodoBoardSequenceInput,
    ) => Effect.Effect<TodoBoardSequenceResult, TodoBoardError>;
    readonly regenerate: (input: {
      readonly cwd: string;
      readonly target: TodoBoardRegenerateTarget;
    }) => Effect.Effect<{ readonly artifacts: ReadonlyArray<string> }, TodoBoardError>;
    readonly stream: (input: {
      readonly cwd: string;
    }) => Stream.Stream<TodoBoardSnapshot, TodoBoardError>;
    readonly streamOutline: (input: {
      readonly cwd: string;
    }) => Stream.Stream<TodoBoardOutline, TodoBoardError>;
    readonly streamIssueBody: (input: {
      readonly cwd: string;
      readonly id: string;
    }) => Stream.Stream<TodoIssueBody, TodoBoardError>;
  }
>()("t3/board/TodoBoard") {}

const toSections = (sections: IssueSections): TodoIssue["sections"] => ({
  brief: { content: sections.brief.content, text: sections.brief.text },
  reading: { content: sections.reading.content, marker: sections.reading.marker },
  doing: { content: sections.doing.content, marker: sections.doing.marker },
  log: { content: sections.log.content },
  openQuestions: sections.openQuestions,
});

const sameRefs = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean =>
  left.length === right.length && left.every((ref, index) => ref === right[index]);

const reuseBuiltIssue = (marker: ParsedMarker, next: TodoIssue): TodoIssue => {
  const { built } = marker;
  if (
    built !== undefined &&
    built.markerPath === next.markerPath &&
    built.archived === next.archived &&
    built.parentId === next.parentId &&
    built.depth === next.depth &&
    built.rootHue === next.rootHue &&
    sameRefs(built.links.blocks, next.links.blocks) &&
    sameRefs(built.links.relates, next.links.relates)
  ) {
    return built;
  }
  marker.built = next;
  return next;
};

const toBoardIssue = ({ body: _body, sections, ...issue }: TodoIssue): TodoBoardIssue => ({
  ...issue,
  sections: { ...sections, brief: { content: sections.brief.content } },
});

const toOutline = (snapshot: TodoBoardSnapshot): TodoBoardOutline => ({
  ...snapshot,
  issues: snapshot.issues.map(toBoardIssue),
});

const toError = (failure: TodoBoardFailure, message: string, cause?: unknown): TodoBoardError =>
  new TodoBoardError({
    failure,
    message,
    ...(cause !== undefined ? { cause } : {}),
  });

const fromRuleError = (error: BoardRuleError): TodoBoardError =>
  toError(error.failure, error.message);

const lookupFailure = (
  lookup: Exclude<IssueDirLookup, { tag: "found" }>,
  id: string,
): TodoBoardError =>
  lookup.tag === "ambiguous"
    ? toError("ambiguous_issue_id", `Ambiguous id '${id}' matches: ${lookup.matches.join(", ")}`)
    : toError("issue_not_found", `Issue not found: ${id}`);

const normalizeSlashes = (value: string): string => value.replace(/\\/g, "/");

const toRootHue = (colour: string | undefined): number | null => {
  if (colour === undefined || colour.trim() === "") return null;
  const value = Number(colour);
  return Number.isInteger(value) ? value : null;
};

const isBoardRuleError = Schema.is(BoardRuleError);
const isMarkerConflictError = Schema.is(MarkerConflictError);

const runRule = <A>(thunk: () => A): Effect.Effect<A, TodoBoardError> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(thunk());
    } catch (error) {
      if (isBoardRuleError(error)) return Effect.fail(fromRuleError(error));
      if (isMarkerConflictError(error)) {
        return Effect.fail(
          toError("conflict", error.message, { baseline: error.baseline, current: error.current }),
        );
      }
      return Effect.die(error);
    }
  });

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const localZone = DateTime.zoneMakeLocal();
  const parsedMarkers = new Map<string, ParsedMarker>();
  const locks = yield* Ref.make(new Map<string, Semaphore.Semaphore>());
  const watchers = yield* Ref.make(new Map<string, WatchEntry>());
  const watcherGate = yield* Semaphore.make(1);

  const withLock = <A, E, R>(root: string, effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(
      Ref.modify(locks, (map) => {
        const existing = map.get(root);
        if (existing) return [existing, map] as const;
        const semaphore = Semaphore.makeUnsafe(1);
        return [semaphore, new Map(map).set(root, semaphore)] as const;
      }),
      (semaphore) => semaphore.withPermits(1)(effect),
    );

  const statInfo = (absolute: string) =>
    fs
      .stat(absolute)
      .pipe(
        Effect.mapError((cause) =>
          toError("operation_failed", `Failed to stat ${absolute}`, cause),
        ),
      );

  const markerStat = (
    absolute: string,
    info: { readonly mtime: Option.Option<Date>; readonly size: unknown },
  ): Effect.Effect<MarkerStat, TodoBoardError> =>
    Option.match(info.mtime, {
      onSome: (mtime) => Effect.succeed({ mtimeMs: mtime.getTime(), size: Number(info.size) }),
      onNone: () =>
        Effect.fail(toError("operation_failed", `Failed to stat ${absolute}: no mtime`)),
    });

  const existsDirectory = (candidate: string): Effect.Effect<boolean> =>
    Effect.map(statInfo(candidate), (info) => info.type === "Directory").pipe(
      Effect.orElseSucceed(() => false),
    );

  const readPointer = (dir: string): Effect.Effect<string | null> =>
    Effect.flatMap(fs.readFileString(path.join(dir, POINTER_FILE)), (html) => {
      const match = POINTER_PATTERN.exec(html);
      if (!match) return Effect.succeed(null);
      try {
        const parsed = JSON.parse((match[1] ?? "").trim()) as { central?: unknown };
        return Effect.succeed(typeof parsed.central === "string" ? parsed.central : null);
      } catch {
        return Effect.succeed(null);
      }
    }).pipe(Effect.orElseSucceed(() => null));

  const resolveRoot = Effect.fn("TodoBoard.resolveRoot")(function* (cwd: string) {
    if (!path.isAbsolute(cwd)) {
      return yield* toError("cwd_not_directory", `cwd must be an absolute path: ${cwd}`);
    }
    if (!(yield* existsDirectory(cwd))) {
      return yield* toError("cwd_not_directory", `cwd is not a directory: ${cwd}`);
    }
    let dir = cwd.replace(/[\\/]+$/, "");
    const separator = dir.includes("/") ? "/" : "\\";
    while (dir !== "") {
      const pointer = yield* readPointer(dir);
      if (pointer !== null) {
        if (!(yield* existsDirectory(pointer))) {
          return yield* toError(
            "pointer_dangling",
            `Board pointer resolves to '${pointer}', which does not exist. The central board may have moved or been removed; re-register this repo or restore the board.`,
          );
        }
        return pointer;
      }
      const inPlace = path.join(dir, ".todo");
      if (yield* existsDirectory(inPlace)) return inPlace;
      const index = dir.lastIndexOf(separator);
      if (index < 0) break;
      const parent = dir.slice(0, index);
      if (parent === dir) break;
      dir = parent;
    }
    return yield* toError("board_not_found", `No .todo/ found at or above ${cwd}.`);
  });

  const listIssueDirs = Effect.fn("TodoBoard.listIssueDirs")(function* (
    root: string,
    options?: { readonly looseRootMarkers?: boolean },
  ) {
    const entries = yield* fs
      .readDirectory(root, { recursive: true })
      .pipe(
        Effect.mapError((cause) => toError("operation_failed", `Failed to list ${root}`, cause)),
      );
    const files = entries
      .map((entry) => normalizeSlashes(entry))
      .filter((entry) => entry.endsWith(".md"))
      .filter((entry) => !isArchivedPath(root, `${root}/${entry}`));
    const markers = new Map<string, string>();
    for (const file of files.toSorted()) {
      const segments = file.split("/");
      const loose = segments.length === 1 && options?.looseRootMarkers === true;
      if (segments.length < 2 && !loose) continue;
      const baseName = (segments[segments.length - 1] ?? "").replace(/\.md$/, "");
      const dirName = loose ? baseName : (segments[segments.length - 2] ?? "");
      if (!isIssueMarkerFile(dirName, baseName)) continue;
      const dirRel = loose ? dirName : segments.slice(0, -1).join("/");
      if (!markers.has(dirRel)) markers.set(dirRel, file);
    }
    return [...markers.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([rel, markerRel]) => ({ name: rel.split("/").pop() ?? rel, rel, markerRel }));
  });

  const readMarker = Effect.fn("TodoBoard.readMarker")(function* (root: string, dir: IssueDir) {
    const absolute = path.join(root, dir.markerRel);
    const text = yield* fs
      .readFileString(absolute)
      .pipe(
        Effect.mapError((cause) =>
          toError("operation_failed", `Failed to read ${absolute}`, cause),
        ),
      );
    const info = yield* statInfo(absolute);
    const stat = yield* markerStat(absolute, info);
    return { text, stat };
  });

  const readParsedMarker = Effect.fnUntraced(function* (root: string, dir: IssueDir) {
    const absolute = path.join(root, dir.markerRel);
    const stat = yield* markerStat(absolute, yield* statInfo(absolute));
    const cached = parsedMarkers.get(absolute);
    if (cached?.stat.mtimeMs === stat.mtimeMs && cached.stat.size === stat.size) return cached;
    const text = yield* fs
      .readFileString(absolute)
      .pipe(
        Effect.mapError((cause) =>
          toError("operation_failed", `Failed to read ${absolute}`, cause),
        ),
      );
    const issue = parseIssue(text, dir.name);
    const parsed: ParsedMarker = { stat, issue, sections: toSections(getSectionMap(issue.body)) };
    parsedMarkers.set(absolute, parsed);
    return parsed;
  });

  const readParsedMarkers = (root: string, dirs: ReadonlyArray<IssueDir>) =>
    Effect.forEach(
      dirs,
      (dir) => Effect.map(readParsedMarker(root, dir), (parsed) => ({ dir, parsed })),
      { concurrency: MARKER_READ_CONCURRENCY },
    );

  const forgetMissingMarkers = (root: string, dirs: ReadonlyArray<IssueDir>) => {
    const live = new Set(dirs.map((dir) => path.join(root, dir.markerRel)));
    const prefix = path.join(root, path.sep);
    for (const absolute of parsedMarkers.keys()) {
      if (absolute.startsWith(prefix) && !live.has(absolute)) parsedMarkers.delete(absolute);
    }
  };

  const writeMarker = Effect.fn("TodoBoard.writeMarker")(function* (
    root: string,
    dir: IssueDir,
    next: BoardIssue,
    baseline: MarkerStat,
  ) {
    const driftedAbs = path.join(root, dir.markerRel);
    const info = yield* statInfo(driftedAbs);
    const current = yield* markerStat(driftedAbs, info);
    yield* runRule(() => ensureUnchanged(baseline, current));
    const canonicalRel = `${dir.rel}/${dir.name}.md`;
    const canonicalAbs = path.join(root, canonicalRel);
    yield* fs
      .writeFileString(canonicalAbs, serializeIssue(next))
      .pipe(
        Effect.mapError((cause) =>
          toError("operation_failed", `Failed to write ${canonicalAbs}`, cause),
        ),
      );
    if (dir.markerRel !== canonicalRel) {
      yield* fs
        .remove(driftedAbs, { force: true })
        .pipe(
          Effect.mapError((cause) =>
            toError("operation_failed", `Failed to remove ${driftedAbs}`, cause),
          ),
        );
    }
  });

  const readSequenceText = Effect.fn("TodoBoard.readSequenceText")(function* (root: string) {
    const file = path.join(root, SEQUENCE_FILE);
    const failed = (cause: unknown) => toError("operation_failed", `Failed to read ${file}`, cause);
    if (!(yield* fs.exists(file).pipe(Effect.mapError(failed)))) return "";
    return yield* fs.readFileString(file).pipe(Effect.mapError(failed));
  });

  const readSequenceRefs = Effect.fn("TodoBoard.readSequenceRefs")(function* (dir: string) {
    return parseSequenceRefs(yield* readSequenceText(dir));
  });

  const readResolvedSequence = Effect.fn("TodoBoard.readResolvedSequence")(function* (
    dir: string,
    issues: ReadonlyArray<TodoIssue>,
  ) {
    const refs = yield* readSequenceRefs(dir).pipe(Effect.orElseSucceed(() => [] as Array<string>));
    return resolveSequence(refs, issues);
  });

  const epicRootDirs = (issues: ReadonlyArray<TodoIssue>): ReadonlyMap<string, string> =>
    new Map(
      [...epicRootIssues(issues)].map(([epic, issue]) => [epic, path.dirname(issue.markerPath)]),
    );

  const readEpicSequences = Effect.fn("TodoBoard.readEpicSequences")(function* (
    issues: ReadonlyArray<TodoIssue>,
  ) {
    const sequences: Array<readonly [string, ReadonlyArray<string>]> = [];
    for (const [epic, dir] of epicRootDirs(issues)) {
      sequences.push([epic, yield* readResolvedSequence(dir, issues)]);
    }
    return Object.fromEntries(sequences);
  });

  const readBoardAt = Effect.fn("TodoBoard.readBoardAt")(function* (
    root: string,
    archived = false,
  ) {
    const dirs = yield* listIssueDirs(root, { looseRootMarkers: archived });
    if (!archived) forgetMissingMarkers(root, dirs);
    return yield* readIssueDirs(root, dirs, archived);
  });

  const readIssueDirs = Effect.fn("TodoBoard.readIssueDirs")(function* (
    root: string,
    active: ReadonlyArray<IssueDir>,
    archived = false,
  ) {
    const resolveLink = makeLinkResolver(active.map((dir) => dir.name));
    const looseRoot = archived
      ? (active.find((dir) => !dir.markerRel.includes("/")) ?? null)
      : null;
    const rootHues = new Map<string, number | null>();
    if (looseRoot !== null) {
      const { issue } = yield* readParsedMarker(root, looseRoot);
      rootHues.set(looseRoot.name, toRootHue(issue.fm.colour));
    }
    const issues: Array<TodoIssue> = [];
    for (const { dir, parsed: marker } of yield* readParsedMarkers(root, active)) {
      const parsed = marker.issue;
      const segments = dir.rel.split("/");
      const loose = dir.markerRel.split("/").length === 1;
      const depth = looseRoot === null ? segments.length - 1 : loose ? 0 : segments.length;
      const parentId = loose
        ? null
        : looseRoot !== null
          ? depth === 1
            ? (looseRoot.name ?? null)
            : (segments[depth - 2] ?? null)
          : depth >= 1
            ? (segments[depth - 1] ?? null)
            : null;
      if (looseRoot !== null ? loose : segments.length === 1) {
        rootHues.set(dir.name, toRootHue(parsed.fm.colour));
      }
      const rootId = looseRoot !== null ? (looseRoot.name ?? "") : (segments[0] ?? "");
      issues.push(
        reuseBuiltIssue(marker, {
          id: parsed.fm.id,
          title: parsed.fm.title,
          status: canonicalStatus(parsed.fm.status),
          created: parsed.fm.created,
          updated: parsed.fm.updated,
          tags: [...parsed.fm.tags],
          epic: parsed.fm.epic ?? null,
          parentId,
          depth,
          rootHue: rootHues.get(rootId) ?? null,
          markerPath: normalizeSlashes(path.join(root, dir.markerRel)),
          archived,
          sections: marker.sections,
          body: parsed.body,
          links: {
            blocks: parsed.fm.links.blocks.map(resolveLink),
            relates: parsed.fm.links.relates.map(resolveLink),
          },
        }),
      );
    }
    if (archived) return { root, repoName: repoDisplayName(root), issues, sequence: [] };
    const sequence = yield* readResolvedSequence(root, issues);
    const epicSequences = yield* readEpicSequences(issues);
    return { root, repoName: repoDisplayName(root), issues, sequence, epicSequences };
  });

  const readArchiveAt = Effect.fn("TodoBoard.readArchiveAt")(function* (root: string) {
    const archiveRoot = path.join(root, "archive");
    const groupNames = yield* fs.readDirectory(archiveRoot).pipe(
      Effect.mapError((cause) =>
        toError("operation_failed", `Failed to list ${archiveRoot}`, cause),
      ),
      Effect.orElseSucceed(() => [] as Array<string>),
    );
    const groupDirs: Array<TodoArchiveGroup> = [];
    for (const dirName of groupNames.toSorted()) {
      const groupDir = path.join(archiveRoot, dirName);
      if (!(yield* existsDirectory(groupDir))) continue;
      const snapshot = yield* readBoardAt(groupDir, true);
      const normalizedGroupDir = normalizeSlashes(groupDir);
      const rootIssue =
        snapshot.issues.find(
          (issue) => normalizeSlashes(path.dirname(issue.markerPath)) === normalizedGroupDir,
        ) ?? null;
      groupDirs.push({ dirName, rootIssue, snapshot });
    }
    return { boardRoot: root, repoName: repoDisplayName(root), groups: groupDirs };
  });

  const nowStamp = Effect.map(DateTime.now, (now) => {
    const parts = DateTime.toParts(DateTime.setZone(now, localZone));
    const pad = (value: number, width = 2) => String(value).padStart(width, "0");
    return `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hour)}:${pad(parts.minute)}`;
  });

  const findTarget = (
    dirs: ReadonlyArray<IssueDir>,
    id: string,
  ): Effect.Effect<IssueDir, TodoBoardError> => {
    const lookup = findIssueDirName(
      dirs.map((dir) => dir.name),
      id,
    );
    if (lookup.tag !== "found") return Effect.fail(lookupFailure(lookup, id));
    const target = dirs.find((dir) => dir.name === lookup.name);
    return target
      ? Effect.succeed(target)
      : Effect.fail(toError("issue_not_found", `Issue not found: ${id}`));
  };

  const publishBoard = Effect.fn("TodoBoard.publishBoard")(function* <E>(
    root: string,
    read: Effect.Effect<TodoBoardSnapshot, E>,
  ) {
    const entry = (yield* Ref.get(watchers)).get(root);
    if (entry === undefined) return yield* read;
    return yield* entry.refreshGate.withPermits(1)(
      Effect.gen(function* () {
        const snapshot = yield* read;
        const state = yield* Ref.get(entry.state);
        if (state.snapshot !== null && Equal.equals(state.snapshot, snapshot)) return snapshot;
        const seq = state.seq + 1;
        yield* Ref.set(entry.state, { seq, snapshot });
        yield* PubSub.publish(entry.changes, { seq, snapshot });
        return snapshot;
      }),
    );
  });

  const rebuildFromDisk = Effect.fn("TodoBoard.rebuildFromDisk")(function* (
    root: string,
    id: string,
    dirs: ReadonlyArray<IssueDir>,
  ) {
    const snapshot = yield* publishBoard(
      root,
      readIssueDirs(root, dirs).pipe(Effect.catch(() => readBoardAt(root))),
    );
    const issue = snapshot.issues.find((entry) => entry.id === id);
    if (!issue) {
      return yield* toError("issue_not_found", `Issue not found after mutation: ${id}`);
    }
    return issue;
  });

  const readableEpicRootDirs = Effect.fn("TodoBoard.readableEpicRootDirs")(function* (
    root: string,
    dirs: ReadonlyArray<IssueDir>,
  ) {
    const candidates: Array<{
      readonly tags: ReadonlyArray<string>;
      readonly epic: string | null;
      readonly dir: string;
    }> = [];
    const markers = yield* Effect.forEach(
      dirs,
      (dir) => Effect.option(readParsedMarker(root, dir)),
      { concurrency: MARKER_READ_CONCURRENCY },
    );
    for (const [index, dir] of dirs.entries()) {
      const marker = markers[index];
      if (marker === undefined || Option.isNone(marker)) continue;
      const markerPath = path.join(root, dir.markerRel);
      const { fm } = marker.value.issue;
      candidates.push({
        tags: fm.tags,
        epic: fm.epic ?? null,
        dir: normalizeSlashes(path.dirname(markerPath)),
      });
    }
    return new Map([...epicRootIssues(candidates)].map(([epic, issue]) => [epic, issue.dir]));
  });

  const removeFromSequence = Effect.fn("TodoBoard.removeFromSequence")(function* (
    root: string,
    dirs: ReadonlyArray<IssueDir>,
    target: IssueDir,
  ) {
    const allIds = dirs.map((dir) => dir.name);
    const pruneSequenceDir = Effect.fn("TodoBoard.pruneSequenceDir")(
      function* (sequenceDir: string) {
        const text = yield* readSequenceText(sequenceDir);
        const pruned = removeSequenceRef(text, allIds, target.name);
        if (pruned === text) return;
        yield* writeSequenceFile(sequenceDir, pruned);
      },
      (effect, sequenceDir) =>
        effect.pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Failed to prune the sequence after a status change.", {
              issueId: target.name,
              sequenceDir,
              cause,
            }),
          ),
        ),
    );
    const epicDirs = yield* readableEpicRootDirs(root, dirs);
    yield* Effect.forEach([root, ...epicDirs.values()], pruneSequenceDir, { discard: true });
  });

  const readSubtree = Effect.fn("TodoBoard.readSubtree")(function* (
    root: string,
    dirs: ReadonlyArray<IssueDir>,
    target: IssueDir,
  ) {
    const members: Array<{
      readonly dir: IssueDir;
      readonly rel: string;
      readonly status: string;
      readonly text: string;
      readonly stat: MarkerStat;
    }> = [];
    for (const dir of dirs) {
      if (!dir.rel.startsWith(`${target.rel}/`)) continue;
      const { text, stat } = yield* readMarker(root, dir);
      members.push({ dir, rel: dir.rel, status: parseIssue(text, dir.name).fm.status, text, stat });
    }
    return members;
  });

  const closeOpenSubtree = Effect.fn("TodoBoard.closeOpenSubtree")(function* (
    root: string,
    dirs: ReadonlyArray<IssueDir>,
    target: IssueDir,
    now: string,
  ) {
    const members = yield* readSubtree(root, dirs, target);
    for (const rel of openSubtreeCloseOrder(members)) {
      const member = members.find((candidate) => candidate.rel === rel);
      if (member === undefined) continue;
      const parsed = parseIssue(member.text, member.dir.name);
      const next = yield* runRule(() => applyStatus(parsed, { status: CANCELLED_STATUS }, now));
      yield* writeMarker(root, member.dir, next, member.stat);
      yield* removeFromSequence(root, dirs, member.dir);
    }
    return dirs;
  });

  const readRootHues = Effect.fn("TodoBoard.readRootHues")(function* (
    root: string,
    dirs: ReadonlyArray<IssueDir>,
  ) {
    const hues: Array<number> = [];
    for (const dir of dirs) {
      if (dir.rel.includes("/")) continue;
      const { text } = yield* readMarker(root, dir);
      const hue = toRootHue(parseIssue(text, dir.name).fm.colour);
      if (hue !== null) hues.push(hue);
    }
    return hues;
  });

  const renameIssueDir = Effect.fn("TodoBoard.renameIssueDir")(function* (
    root: string,
    move: DeparentMove,
  ) {
    yield* fs
      .rename(path.join(root, move.fromRel), path.join(root, move.toRel))
      .pipe(
        Effect.mapError((cause) =>
          toError("operation_failed", `Failed to move ${move.fromRel}`, cause),
        ),
      );
  });

  const deparentOpenChildren = Effect.fn("TodoBoard.deparentOpenChildren")(function* (
    root: string,
    dirs: ReadonlyArray<IssueDir>,
    target: IssueDir,
    now: string,
  ) {
    const members = yield* readSubtree(root, dirs, target);
    const moves = planDeparentMoves(target.rel, members);
    const occupied = new Set<string>();
    for (const move of moves) {
      if (yield* existsDirectory(path.join(root, move.toRel))) occupied.add(move.toRel);
    }
    yield* runRule(() => assertDeparentDestinationsFree(moves, occupied));
    const hues = yield* readRootHues(root, dirs);
    for (const move of moves) {
      yield* renameIssueDir(root, move);
    }
    for (const move of moves) {
      const member = members.find((candidate) => candidate.rel === move.fromRel);
      if (member === undefined) continue;
      const movedDir: IssueDir = {
        name: member.dir.name,
        rel: move.toRel,
        markerRel: `${move.toRel}${member.dir.markerRel.slice(move.fromRel.length)}`,
      };
      const { text, stat } = yield* readMarker(root, movedDir);
      const parsed = parseIssue(text, movedDir.name);
      const depth = move.toRel.split("/").length - 1;
      const next = applyDepthColour(parsed, depth, hues, now);
      if (next === parsed) continue;
      yield* writeMarker(root, movedDir, next, stat);
      const hue = toRootHue(next.fm.colour);
      if (hue !== null) hues.push(hue);
    }
    return yield* listIssueDirs(root);
  });

  const resolveOpenChildren = Effect.fn("TodoBoard.resolveOpenChildren")(function* (
    root: string,
    dirs: ReadonlyArray<IssueDir>,
    target: IssueDir,
    mode: TodoBoardOpenChildrenMode,
    now: string,
  ) {
    return mode === "close"
      ? yield* closeOpenSubtree(root, dirs, target, now)
      : yield* deparentOpenChildren(root, dirs, target, now);
  });

  const mutateAt = Effect.fn("TodoBoard.mutateAt")(function* (
    root: string,
    input: TodoBoardMutateInput,
  ) {
    const dirs = yield* listIssueDirs(root);
    const target = yield* findTarget(dirs, input.id);
    const now = yield* nowStamp;

    switch (input.action) {
      case "status": {
        const statusDirs =
          input.openChildren !== undefined && canonicalStatus(input.status) === CANCELLED_STATUS
            ? yield* resolveOpenChildren(root, dirs, target, input.openChildren, now)
            : dirs;
        const children: Array<{ id: string; status: string }> = [];
        const prefix = `${target.rel}/`;
        const childDirs = statusDirs.filter(
          (dir) => dir.rel.startsWith(prefix) && !dir.rel.slice(prefix.length).includes("/"),
        );
        for (const { parsed: child } of yield* readParsedMarkers(root, childDirs)) {
          children.push({ id: child.issue.fm.id, status: child.issue.fm.status });
        }
        yield* runRule(() =>
          assertStatusChildrenGuard(input.id, input.status, children, input.force),
        );
        const { text, stat } = yield* readMarker(root, target);
        const parsed = parseIssue(text, target.name);
        const next = yield* runRule(() => applyStatus(parsed, { status: input.status }, now));
        yield* writeMarker(root, target, next, stat);
        if (isClosedStatus(next.fm.status)) {
          yield* removeFromSequence(root, statusDirs, target);
        }
        return { issue: yield* rebuildFromDisk(root, parsed.fm.id, statusDirs) };
      }
      case "comment": {
        const { text, stat } = yield* readMarker(root, target);
        const parsed = parseIssue(text, target.name);
        const next = applyComment(
          parsed,
          { text: input.text, ...(input.by !== undefined ? { by: input.by } : {}) },
          now,
          now,
        );
        yield* writeMarker(root, target, next, stat);
        return { issue: yield* rebuildFromDisk(root, parsed.fm.id, dirs) };
      }
      case "tag": {
        const { text, stat } = yield* readMarker(root, target);
        const parsed = parseIssue(text, target.name);
        const next = applyTag(
          parsed,
          { tag: input.tag, ...(input.remove !== undefined ? { remove: input.remove } : {}) },
          now,
        );
        yield* writeMarker(root, target, next, stat);
        return { issue: yield* rebuildFromDisk(root, parsed.fm.id, dirs) };
      }
      case "link": {
        const knownIds = dirs.map((dir) => dir.name);
        let canonicalTargetId: string | undefined;
        if (!input.remove) {
          canonicalTargetId = yield* findTarget(dirs, input.target).pipe(
            Effect.map((dir) => dir.name),
          );
        }
        const { text, stat } = yield* readMarker(root, target);
        const parsed = parseIssue(text, target.name);
        const next = yield* runRule(() =>
          applyLink(
            parsed,
            {
              type: input.type,
              target: input.target,
              ...(input.remove !== undefined ? { remove: input.remove } : {}),
            },
            now,
            knownIds,
            canonicalTargetId,
          ),
        );
        yield* writeMarker(root, target, next, stat);
        return { issue: yield* rebuildFromDisk(root, parsed.fm.id, dirs) };
      }
      case "rollup": {
        const childSegments = target.rel.split("/");
        if (childSegments.length < 2) {
          return yield* toError("no_parent", `Issue ${input.id} has no parent issue.`);
        }
        const parentRel = childSegments.slice(0, -1).join("/");
        const parentDir = dirs.find((dir) => dir.rel === parentRel);
        if (!parentDir) {
          return yield* toError("no_parent", `Issue ${input.id} has no parent issue.`);
        }
        const child = yield* readMarker(root, target);
        const childParsed = parseIssue(child.text, target.name);
        const parent = yield* readMarker(root, parentDir);
        const parentParsed = parseIssue(parent.text, parentDir.name);
        const next = applyRollup(
          parentParsed,
          { id: childParsed.fm.id, title: childParsed.fm.title },
          { status: input.status, text: input.text },
          now,
        );
        yield* writeMarker(root, parentDir, next, parent.stat);
        return { issue: yield* rebuildFromDisk(root, parentParsed.fm.id, dirs) };
      }
      case "archive": {
        const subtree = dirs.filter(
          (dir) => dir.rel === target.rel || dir.rel.startsWith(`${target.rel}/`),
        );
        const members: Array<{ id: string; status: string }> = [];
        for (const { parsed: member } of yield* readParsedMarkers(root, subtree)) {
          members.push({ id: member.issue.fm.id, status: member.issue.fm.status });
        }
        yield* runRule(() => assertSubtreeClosed(input.id, members));
        const before = yield* rebuildFromDisk(root, target.name, dirs);
        const archiveRoot = path.join(root, "archive");
        yield* fs
          .makeDirectory(archiveRoot, { recursive: true })
          .pipe(
            Effect.mapError((cause) =>
              toError("operation_failed", `Failed to create ${archiveRoot}`, cause),
            ),
          );
        let dest = path.join(archiveRoot, target.name);
        let suffix = 2;
        for (;;) {
          if (!(yield* existsDirectory(dest))) break;
          dest = path.join(archiveRoot, `${target.name}-${suffix}`);
          suffix += 1;
        }
        yield* fs
          .rename(path.join(root, target.rel), dest)
          .pipe(
            Effect.mapError((cause) =>
              toError("operation_failed", `Failed to archive ${target.name}`, cause),
            ),
          );
        return {
          issue: {
            ...before,
            archived: true,
            markerPath: normalizeSlashes(path.join(dest, `${target.name}.md`)),
          },
        };
      }
    }
  });

  const archivedIssueNames = Effect.fn("TodoBoard.archivedIssueNames")(function* (root: string) {
    const archiveRoot = path.join(root, "archive");
    const groupNames = yield* fs
      .readDirectory(archiveRoot)
      .pipe(Effect.orElseSucceed(() => [] as Array<string>));
    const names: Array<string> = [];
    for (const groupName of groupNames) {
      const groupDir = path.join(archiveRoot, groupName);
      if (!(yield* existsDirectory(groupDir))) continue;
      const dirs = yield* listIssueDirs(groupDir, { looseRootMarkers: true });
      names.push(...dirs.map((dir) => dir.name));
    }
    return names;
  });

  const assertSequenceRefsKnown = Effect.fn("TodoBoard.assertSequenceRefsKnown")(function* (
    root: string,
    refs: ReadonlyArray<string>,
    ids: ReadonlyArray<string>,
  ) {
    let archivedNames: ReadonlyArray<string> | undefined;
    for (const ref of refs.flatMap(sequenceEntryIds)) {
      const lookup = findIssueDirName(ids, ref);
      if (lookup.tag === "found") continue;
      if (lookup.tag === "notFound") {
        archivedNames ??= yield* archivedIssueNames(root);
        if (findIssueDirName(archivedNames, ref).tag !== "notFound") continue;
      }
      return yield* lookupFailure(lookup, ref);
    }
  });

  const writeSequenceFile = Effect.fn("TodoBoard.writeSequenceFile")(function* (
    dir: string,
    content: string,
  ) {
    const file = path.join(dir, SEQUENCE_FILE);
    const temp = path.join(dir, SEQUENCE_TEMP_FILE);
    const failed = (cause: unknown) =>
      toError("operation_failed", `Failed to write ${file}`, cause);
    yield* fs.writeFileString(temp, content).pipe(Effect.mapError(failed));
    yield* fs.rename(temp, file).pipe(Effect.mapError(failed));
  });

  const sequenceDirFor = (
    root: string,
    issues: ReadonlyArray<TodoIssue>,
    epic: string | undefined,
  ): Effect.Effect<string, TodoBoardError> => {
    if (epic === undefined) return Effect.succeed(root);
    const epicDir = epicRootDirs(issues).get(epic);
    return epicDir === undefined
      ? Effect.fail(toError("epic_not_found", `Epic not found: ${epic}`))
      : Effect.succeed(epicDir);
  };

  const setSequenceAt = Effect.fn("TodoBoard.setSequenceAt")(function* (
    root: string,
    refs: ReadonlyArray<string>,
    epic: string | undefined,
  ) {
    const { issues } = yield* readBoardAt(root);
    const sequenceDir = yield* sequenceDirFor(root, issues, epic);
    const ids = issues.map((issue) => issue.id);
    yield* assertSequenceRefsKnown(root, refs, ids);
    const sequence = resolveSequence(refs, issues);
    yield* writeSequenceFile(sequenceDir, serializeSequence(sequence, ids));
    return { sequence };
  });

  const resolveSkillScript: Effect.Effect<string, TodoBoardError> = Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform !== "win32") {
      return yield* toError(
        "operation_failed",
        "Todo board regeneration requires a Windows host: the todo skill script is PowerShell-only.",
      );
    }
    const scriptPath = todoSkillScriptPath(yield* HostProcess.HomeDirectory);
    const info = yield* Effect.option(statInfo(scriptPath));
    if (Option.isNone(info) || info.value.type !== "File") {
      return yield* toError(
        "operation_failed",
        `Todo skill script not found at ${scriptPath}. Install the todo skill to regenerate board artifacts.`,
      );
    }
    return scriptPath;
  });

  const regenerateAt = Effect.fn("TodoBoard.regenerateAt")(function* (
    root: string,
    target: TodoBoardRegenerateTarget,
  ) {
    const scriptPath = yield* resolveSkillScript;
    yield* runTodoSkillRegeneration(processRunner, target, root, { scriptPath });
    return { artifacts: regenerationArtifacts(target) };
  });

  const startWatcher = (root: string, entry: WatchEntry) =>
    Stream.runForEach(
      fs.watch(root, { recursive: true }).pipe(Stream.debounce(Duration.millis(100))),
      () => publishBoard(root, readBoardAt(root)).pipe(Effect.ignore),
    ).pipe(Effect.ignoreCause({ log: true }), Effect.forkIn(entry.scope));

  const acquireWatch = (cwd: string) =>
    watcherGate.withPermits(1)(
      Effect.gen(function* () {
        const root = yield* resolveRoot(cwd);
        const existing = (yield* Ref.get(watchers)).get(root);
        if (existing !== undefined) {
          const entry: WatchEntry = { ...existing, refCount: existing.refCount + 1 };
          yield* Ref.update(watchers, (map) => new Map(map).set(root, entry));
          return { root, entry };
        }
        const scope = yield* Scope.make();
        const changes = yield* PubSub.sliding<{
          readonly seq: number;
          readonly snapshot: TodoBoardSnapshot;
        }>(1);
        const entry: WatchEntry = {
          refCount: 1,
          scope,
          changes,
          state: yield* Ref.make<{ seq: number; snapshot: TodoBoardSnapshot | null }>({
            seq: 0,
            snapshot: null,
          }),
          refreshGate: yield* Semaphore.make(1),
        };
        yield* Ref.update(watchers, (map) => new Map(map).set(root, entry));
        yield* startWatcher(root, entry);
        return { root, entry };
      }),
    );

  const releaseWatch = (root: string) =>
    watcherGate.withPermits(1)(
      Effect.gen(function* () {
        const current = (yield* Ref.get(watchers)).get(root);
        if (current === undefined) return;
        if (current.refCount > 1) {
          yield* Ref.update(watchers, (map) =>
            new Map(map).set(root, { ...current, refCount: current.refCount - 1 }),
          );
          return;
        }
        yield* Ref.update(watchers, (map) => {
          const next = new Map(map);
          next.delete(root);
          return next;
        });
        yield* Scope.close(current.scope, Exit.void);
      }),
    );

  const streamSnapshots = (cwd: string, { reread }: { readonly reread: boolean }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { root, entry } = yield* acquireWatch(cwd);
        yield* Effect.addFinalizer(() => releaseWatch(root));
        const subscription = yield* PubSub.subscribe(entry.changes);
        if (reread || (yield* Ref.get(entry.state)).snapshot === null) {
          yield* publishBoard(root, readBoardAt(root));
        }
        const current = yield* Ref.get(entry.state);
        return Stream.fromIterable(current.snapshot === null ? [] : [current.snapshot]).pipe(
          Stream.concat(
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((update) => update.seq > current.seq),
              Stream.map((update) => update.snapshot),
            ),
          ),
        );
      }),
    );

  return TodoBoard.of({
    read: Effect.fn("TodoBoard.read")(function* (input: { readonly cwd: string }) {
      const root = yield* resolveRoot(input.cwd);
      return yield* readBoardAt(root);
    }),
    readArchive: Effect.fn("TodoBoard.readArchive")(function* (input: { readonly cwd: string }) {
      const root = yield* resolveRoot(input.cwd);
      return yield* readArchiveAt(root);
    }),
    mutate: Effect.fn("TodoBoard.mutate")(function* (input: TodoBoardMutateInput) {
      const root = yield* resolveRoot(input.cwd);
      return yield* withLock(root, mutateAt(root, input));
    }),
    setSequence: Effect.fn("TodoBoard.setSequence")(function* (input: TodoBoardSequenceInput) {
      const root = yield* resolveRoot(input.cwd);
      return yield* withLock(root, setSequenceAt(root, input.ids, input.epic));
    }),
    regenerate: Effect.fn("TodoBoard.regenerate")(function* (input: {
      readonly cwd: string;
      readonly target: TodoBoardRegenerateTarget;
    }) {
      const root = yield* resolveRoot(input.cwd);
      return yield* withLock(root, regenerateAt(root, input.target));
    }),
    stream: (input) => streamSnapshots(input.cwd, { reread: true }),
    streamOutline: (input) =>
      streamSnapshots(input.cwd, { reread: true }).pipe(Stream.map(toOutline)),
    streamIssueBody: (input) =>
      streamSnapshots(input.cwd, { reread: false }).pipe(
        Stream.map(
          (snapshot) => snapshot.issues.find((issue) => issue.id === input.id)?.body ?? null,
        ),
        Stream.changes,
        Stream.map((body) => ({ body })),
      ),
  });
});

export const layer = Layer.effect(TodoBoard, make).pipe(Layer.provide(ProcessRunner.layer));
