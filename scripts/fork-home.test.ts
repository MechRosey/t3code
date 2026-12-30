import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { HOME_DIR_NAME, HOME_ENV_VAR } from "@t3tools/shared/forkHome";

const upstreamHomeNames = [
  /T3CODE_HOME/gu,
  /(?:~|\$HOME|\$\{home(?:Dir|Directory)?\}|\$env:USERPROFILE|%USERPROFILE%)[/\\]+\.t3(?![\w.-])/giu,
  /\}[/\\]+\.t3(?![\w.-])/gu,
];
const quotedHomeSegment = /["'`]\.t3(?=["'`/])/gu;
const keepsATreeLocalDir = [
  /^packages\/shared\/src\/devHome\.ts$/u,
  /^packages\/contracts\/src\/t3ProjectFile\.ts$/u,
  /^scripts\/setup-worktree\.ts$/u,
  /^scripts\/profile-startup\.mjs$/u,
];

const namesUpstreamHome = /\.(?:ts|tsx|js|mjs|cjs|sh|ps1)$/u;
const exempt = [
  /\.(?:test|browser)\.[cm]?[jt]sx?$/u,
  /(?:^|\/)(?:__tests__|testing|testkit|testUtils)\//u,
  /^packages\/shared\/src\/forkHome\.ts$/u,
  /^packages\/ssh\//u,
  /^apps\/server\/src\/device\/SshDeviceHost\.ts$/u,
];
const launchersThatCannotImport = [
  "scripts/npm-launcher/t3.mjs",
  "scripts/install.sh",
  "scripts/install.ps1",
];

const findUpstreamHomeNames = (source: string, file = "") => {
  const code = source.replace(/^[ \t]*(?:\/\/|\/\*|\*|#).*$/gmu, "");
  const patterns = keepsATreeLocalDir.some((pattern) => pattern.test(file))
    ? upstreamHomeNames
    : [...upstreamHomeNames, quotedHomeSegment];
  return patterns.flatMap((pattern) =>
    Array.from(code.matchAll(pattern), (match) => ({
      line: code.slice(0, match.index).split("\n").length,
      text: match[0],
    })),
  );
};

const trackedSourceFiles = Effect.fn("forkHome.trackedSourceFiles")(function* (repoRoot: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const listing = yield* spawner
    .string(
      ChildProcess.make("git", ["ls-files", "apps", "packages", "scripts"], { cwd: repoRoot }),
    )
    .pipe(Effect.map((output) => output.split("\n").map((file) => file.trim())));
  return listing.filter(
    (file) => namesUpstreamHome.test(file) && !exempt.some((pattern) => pattern.test(file)),
  );
});

it.layer(NodeServices.layer)("fork home name", (it) => {
  it("recognizes upstream's home names and leaves a worktree's own .t3", () => {
    for (const source of [
      "env.T3CODE_HOME",
      'runtime_parent="$HOME/.t3/wsl-runtime"',
      "`${T3TODO_HOME:-$HOME/.t3}`",
      "Defaults to ~/.t3/userdata.",
      'path.join(NodeOS.homedir(), ".t3")',
      'path.join(yield* HostProcess.HomeDirectory, ".t3", "userdata")',
      'path.join(userHome, ".t3")',
      "path.join(env.HOME, `.t3`)",
      "`${input.homeDirectory}/.t3`",
      "`${NodeOS.homedir()}/.t3/userdata`",
    ]) {
      assert.isNotEmpty(findUpstreamHomeNames(source), source);
    }
    for (const source of [
      "~/.t3todo/userdata",
      'path.join(userHome, ".t3todo")',
      "https://app.t3.codes",
      "// ~/.t3 -> /work/.t3",
    ]) {
      assert.isEmpty(findUpstreamHomeNames(source), source);
    }
  });

  it.effect("keeps upstream's home names out of first-party source", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repoRoot = yield* path.fromFileUrl(new URL("../", import.meta.url));
      const files = yield* trackedSourceFiles(repoRoot);
      assert.isNotEmpty(files);
      const offenders = yield* Effect.forEach(files, (file) =>
        fs
          .readFileString(path.join(repoRoot, file))
          .pipe(
            Effect.map((source) =>
              findUpstreamHomeNames(source, file).map(
                ({ line, text }) => `${file}:${line} ${text}`,
              ),
            ),
          ),
      );
      assert.deepEqual(offenders.flat(), []);
    }),
  );

  it.effect("gives the launchers that cannot import it the fork's home names", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      for (const file of launchersThatCannotImport) {
        const source = yield* fs.readFileString(
          yield* path.fromFileUrl(new URL(`../${file}`, import.meta.url)),
        );
        assert.include(source, HOME_ENV_VAR, file);
        assert.include(source, HOME_DIR_NAME, file);
      }
    }),
  );
});
