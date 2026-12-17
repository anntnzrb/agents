import {
  type Backend,
  DEFAULT_BACKEND,
  DEFAULT_EFFORT,
  DEFAULT_IDLE_TIMEOUT,
  DEFAULT_RUN_TIMEOUT,
} from "./domain/constants.ts"

export interface Args {
  command: keyof typeof import("./main.ts").commands
  ids: string[]
  efforts: string[] | undefined
  cwd: string
  name: string | undefined
  timeout: number
  idle_timeout: number
  prompt: string | undefined
  prompt_file: string | undefined
  worker_id: string
  wait_all: boolean
  json_output: boolean
  follow: boolean
  raw: boolean
  force: boolean
  full: boolean
  all_workers: boolean
  reply_to: string | undefined
  events: number
  lines: number
  interval: number
  until_done: boolean
  fields: string | undefined
  output_format: string
  effort: string
  backend: Backend
  model: string | undefined
  access: string
  talk: string
  mesh: boolean
  allow_spawn: boolean
  since: number | undefined
  to: string | undefined
  from_worker: string | undefined
}

export const argumentsFor = (command: Args["command"], input: Partial<Args>): Args => ({
  command,
  ids: [],
  efforts: undefined,
  cwd: ".",
  name: undefined,
  timeout: DEFAULT_RUN_TIMEOUT,
  idle_timeout: DEFAULT_IDLE_TIMEOUT,
  prompt: undefined,
  prompt_file: undefined,
  worker_id: "",
  wait_all: false,
  json_output: false,
  follow: false,
  raw: false,
  force: false,
  full: false,
  all_workers: false,
  reply_to: undefined,
  events: 20,
  lines: 50,
  interval: 2,
  until_done: false,
  fields: undefined,
  output_format: "json",
  effort: DEFAULT_EFFORT,
  backend: DEFAULT_BACKEND,
  model: undefined,
  access: "write",
  talk: "parent",
  mesh: false,
  allow_spawn: false,
  since: undefined,
  to: undefined,
  from_worker: undefined,
  ...input,
})
