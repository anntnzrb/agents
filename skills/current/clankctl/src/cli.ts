import { Effect, Option } from "effect"
import { Argument, Command, Flag, CliConfig, CliOutput, GlobalFlag } from "effect/cli"

import { argumentsFor, type Args } from "./args.ts"
import {
  ACCESS_MODES,
  BACKENDS,
  DEFAULT_BACKEND,
  DEFAULT_IDLE_TIMEOUT,
  DEFAULT_RUN_TIMEOUT,
  DEFAULT_WAIT_TIMEOUT,
  EFFORTS,
  TALK_POLICIES,
} from "./domain/constants.ts"
import { type CommandFailure, fail } from "./output.ts"

const boolean = (name: string) => Flag.Boolean(name).pipe(Flag.withoutNegation, Flag.withDefault(false))
const optional = <A>(flag: Flag.Flag<A>) => flag.pipe(Flag.optional, Flag.map(Option.getOrUndefined))
const text = (name: string) => optional(Flag.String(name))
const prompt = { prompt: text("prompt"), prompt_file: text("prompt-file") }
const one = { worker_id: Argument.String("ID") }
const ids = (min: number) =>
  Argument.String("ID").pipe(
    Argument.atLeast(min),
    Argument.map((values) => [...values]),
  )
const targets = { ids: ids(0), all_workers: boolean("all") }
const fields = text("fields")
const follow = boolean("follow")
const effort = Flag.Literals("effort", EFFORTS)

export const parse = <R>(
  argv: readonly string[],
  dispatch: (args: Args) => Effect.Effect<void, CommandFailure, R>,
) => {
  const handle = (name: Args["command"]) => (input: Partial<Args>) => {
    if (
      (name === "run" || name === "send") &&
      (input.prompt === undefined) === (input.prompt_file === undefined)
    ) {
      return Effect.fail(fail("usage", "expected exactly one of --prompt and --prompt-file", 2))
    }
    return dispatch(argumentsFor(name, input))
  }
  const root = Command.make("clankctl", {}, () => Effect.fail(fail("usage", "expected a command", 2))).pipe(
    Command.withSubcommands([
      Command.make(
        "run",
        {
          ...prompt,
          backend: Flag.Literals("backend", BACKENDS).pipe(Flag.withDefault(DEFAULT_BACKEND)),
          model: text("model"),
          efforts: effort.pipe(
            Flag.atLeast(0),
            Flag.map((values) => (values.length ? [...values] : undefined)),
          ),
          cwd: Flag.String("cwd").pipe(Flag.withDefault(".")),
          name: text("name"),
          timeout: Flag.Finite("timeout").pipe(Flag.withDefault(DEFAULT_RUN_TIMEOUT)),
          idle_timeout: Flag.Finite("idle-timeout").pipe(Flag.withDefault(DEFAULT_IDLE_TIMEOUT)),
          access: Flag.Literals("access", ACCESS_MODES).pipe(Flag.withDefault("write")),
          talk: Flag.Literals("talk", TALK_POLICIES).pipe(Flag.withDefault("parent")),
          mesh: boolean("mesh"),
          allow_spawn: boolean("allow-spawn"),
        },
        handle("run"),
      ),
      Command.make("send", { ...targets, ...prompt, reply_to: text("reply-to") }, handle("send")),
      ...(["cancel", "close", "resume", "adopt"] as const).map((name) =>
        Command.make(name, targets, handle(name)),
      ),
      Command.make("set", { ids: ids(1), effort }, handle("set")),
      Command.make("retry", one, handle("retry")),
      Command.make("rm", { ids: ids(1), force: boolean("force") }, handle("rm")),
      Command.make(
        "status",
        {
          ids: ids(0),
          fields,
          output_format: Flag.Literals("format", ["json", "tsv"]).pipe(Flag.withDefault("json")),
        },
        handle("status"),
      ),
      Command.make(
        "inspect",
        { ...one, fields, events: Flag.Int("events").pipe(Flag.withDefault(20)) },
        handle("inspect"),
      ),
      Command.make(
        "watch",
        {
          ids: ids(0),
          interval: Flag.Finite("interval").pipe(Flag.withDefault(2)),
          until_done: boolean("until-done"),
        },
        handle("watch"),
      ),
      Command.make(
        "wait",
        {
          ids: ids(1),
          wait_all: boolean("all"),
          timeout: Flag.Finite("timeout").pipe(Flag.withDefault(DEFAULT_WAIT_TIMEOUT)),
        },
        handle("wait"),
      ),
      Command.make("stats", { ids: ids(0) }, handle("stats")),
      Command.make("result", { ...one, json_output: boolean("json") }, handle("result")),
      Command.make("tail", { ...one, follow, raw: boolean("raw") }, handle("tail")),
      Command.make("logs", { ...one, lines: Flag.Int("lines").pipe(Flag.withDefault(50)) }, handle("logs")),
      Command.make(
        "messages",
        { to: text("to"), from_worker: text("from"), since: optional(Flag.Finite("since")), follow },
        handle("messages"),
      ),
      Command.make(
        "doctor",
        {
          full: boolean("full"),
          backend: Flag.Literals("backend", BACKENDS).pipe(Flag.withDefault(DEFAULT_BACKEND)),
        },
        handle("doctor"),
      ),
      Command.make("schema", {}, handle("schema")),
    ]),
  )
  return Command.runWith(root, { version: "0.1.0", renderErrors: false })(argv).pipe(
    Effect.provideService(CliConfig.CliConfig, { builtIns: [GlobalFlag.Help] }),
    Effect.provideService(CliOutput.Presenter, {
      present: (event) =>
        event._tag === "Help" && event.reason === "Implicit"
          ? Effect.void
          : CliOutput.defaultPresenter.present(event),
    }),
  )
}
