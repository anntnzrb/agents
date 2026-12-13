import { dlopen, FFIType, read } from "bun:ffi"
import { closeSync, constants, fsyncSync, ftruncateSync, mkdirSync, openSync, writeSync } from "node:fs"

import { Array as Arr, Context, Effect, Layer, Option, Order, Schema } from "effect"
import type { Scope } from "effect"

export class LockError extends Schema.TaggedError<LockError, { readonly brand: unique symbol }>()(
  "LockError",
  {
    path: Schema.String,
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `${this.operation} ${this.path}: ${String(this.cause)}`
  }
}

export class Lock extends Context.Service<
  Lock,
  {
    readonly tryAcquire: (path: string) => Effect.Effect<Option.Option<void>, LockError, Scope.Scope>
    readonly tryAcquireSyncLock: (
      stateDir: string,
      path: string,
    ) => Effect.Effect<Option.Option<void>, LockError, Scope.Scope>
    readonly tryAcquireAll: (
      paths: readonly string[],
    ) => Effect.Effect<Option.Option<void>, LockError, Scope.Scope>
  }
>()("agents-sync/platform/Lock") {}

// A successful acquisition owns the kernel lock until its release function closes the handle.
type Acquire = (path: string, writePid: boolean) => Option.Option<() => void>

const closeFd = (fd: number): void => {
  try {
    closeSync(fd)
  } catch {
    /* Closing is best-effort; the kernel drops the lock with the descriptor. */
  }
}

const posixAcquire = (): Acquire => {
  const library = process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6"
  const libc = dlopen(library, {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  })
  const errnoPointer =
    process.platform === "darwin"
      ? dlopen(library, { __error: { args: [], returns: FFIType.ptr } }).symbols.__error
      : dlopen(library, { __errno_location: { args: [], returns: FFIType.ptr } }).symbols.__errno_location

  return (path, writePid) => {
    const fd = openSync(path, constants.O_RDWR | (writePid ? constants.O_CREAT : 0), 0o644)
    try {
      if (libc.symbols.flock(fd, 2 | 4) !== 0) {
        const pointer = errnoPointer()
        if (pointer === null) {
          throw new Error("unable to read flock errno")
        }
        const code = read.i32(pointer, 0)
        if (code === 11 || code === 35) {
          closeFd(fd)
          return Option.none()
        }
        throw new Error(`flock failed (errno ${code})`)
      }
      if (writePid) {
        ftruncateSync(fd, 0)
        writeSync(fd, `pid=${process.pid}\n`, 0, "utf8")
        fsyncSync(fd)
      }
      const release: () => void = () => {
        closeFd(fd)
      }
      return Option.some(release)
    } catch (error) {
      closeFd(fd)
      throw error
    }
  }
}

// Share reads of the PID, but reject competing writers until the process closes or exits.
const GENERIC_WRITE = 1 << 30
const FILE_SHARE_READ = 0x1
const CREATE_ALWAYS = 2
const OPEN_EXISTING = 3
const FILE_ATTRIBUTE_NORMAL = 0x80
const ERROR_SHARING_VIOLATION = 32

const loadKernel = () =>
  dlopen("kernel32.dll", {
    GetLastError: { args: [], returns: FFIType.u32 },
    CreateFileW: {
      args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr],
      returns: FFIType.i64,
    },
    WriteFile: {
      args: [FFIType.i64, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    FlushFileBuffers: { args: [FFIType.i64], returns: FFIType.i32 },
    CloseHandle: { args: [FFIType.i64], returns: FFIType.bool },
  })

const windowsAcquire = (): Acquire => {
  const { symbols } = loadKernel()
  return (path, writePid) => {
    const handle = symbols.CreateFileW(
      Buffer.from(`${path}\0`, "utf16le"),
      GENERIC_WRITE,
      FILE_SHARE_READ,
      null,
      writePid ? CREATE_ALWAYS : OPEN_EXISTING,
      FILE_ATTRIBUTE_NORMAL,
      null,
    )
    if (handle === -1n) {
      const code = symbols.GetLastError()
      if (code === ERROR_SHARING_VIOLATION) {
        return Option.none()
      }
      throw new Error(`open ${path} failed (error ${code})`)
    }
    try {
      if (writePid) {
        const content = Buffer.from(`pid=${process.pid}\n`, "utf8")
        if (symbols.WriteFile(handle, content, content.length, new Uint32Array(1), null) === 0) {
          throw new Error(`WriteFile ${path} failed (error ${symbols.GetLastError()})`)
        }
        if (symbols.FlushFileBuffers(handle) === 0) {
          throw new Error(`FlushFileBuffers ${path} failed (error ${symbols.GetLastError()})`)
        }
      }
      const release: () => void = () => {
        symbols.CloseHandle(handle)
      }
      return Option.some(release)
    } catch (error) {
      symbols.CloseHandle(handle)
      throw error
    }
  }
}

const acquire: Acquire = process.platform === "win32" ? windowsAcquire() : posixAcquire()

const scopedAcquire = (path: string, writePid: boolean) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => acquire(path, writePid),
      catch: (cause) => LockError.make({ path, operation: "acquire", cause }),
    }),
    (result) =>
      Effect.sync(() => {
        if (Option.isSome(result)) {
          result.value()
        }
      }),
  )

const tryAcquire = Effect.fn("Lock.tryAcquire")(function* (path: string) {
  const result = yield* scopedAcquire(path, false)
  return Option.isSome(result) ? Option.some(undefined) : Option.none()
})

const tryAcquireSyncLock = Effect.fn("Lock.tryAcquireSyncLock")(function* (stateDir: string, path: string) {
  yield* Effect.try({
    try: () => mkdirSync(stateDir, { recursive: true }),
    catch: (cause) => LockError.make({ path: stateDir, operation: "mkdir", cause }),
  })
  const result = yield* scopedAcquire(path, true)
  return Option.isSome(result) ? Option.some(undefined) : Option.none()
})

const acquireAll = (paths: readonly string[]): Option.Option<readonly (() => void)[]> => {
  const held: (() => void)[] = []
  const release = (): void => {
    for (const close of held) {
      close()
    }
  }
  try {
    for (const path of Arr.sort(paths, Order.String)) {
      const lock = acquire(path, false)
      if (Option.isNone(lock)) {
        release()
        return Option.none()
      }
      held.push(lock.value)
    }
    return Option.some(held)
  } catch (error) {
    release()
    throw error
  }
}

const tryAcquireAll = Effect.fn("Lock.tryAcquireAll")(function* (paths: readonly string[]) {
  const result = yield* Effect.acquireRelease(
    Effect.try({
      try: () => acquireAll(paths),
      catch: (cause) => LockError.make({ path: Arr.join(paths, ", "), operation: "acquire all", cause }),
    }),
    (locks) =>
      Effect.sync(() => {
        if (Option.isSome(locks)) {
          for (const close of locks.value) {
            close()
          }
        }
      }),
  )
  return Option.isSome(result) ? Option.some(undefined) : Option.none()
})

export const LockPosix = Layer.succeed(Lock, Lock.of({ tryAcquire, tryAcquireSyncLock, tryAcquireAll }))
