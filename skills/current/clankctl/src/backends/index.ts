import type { Backend } from "../domain/constants.ts"
import { devin } from "./devin/index.ts"
import { pi } from "./pi/index.ts"
import type { BackendModule } from "./types.ts"

const BACKEND_MODULES: Readonly<Record<Backend, BackendModule>> = { devin, pi }

export const backendFor = (name: Backend): BackendModule => BACKEND_MODULES[name]
