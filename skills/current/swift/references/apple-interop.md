# C, Core Foundation, and Accessibility

## Status codes
Swift does not warn when an imported C function's result is ignored. Pass every status through one function that throws, so that a skipped failure does not compile:

```swift
struct AccessibilityError: Error { let code: AXError }

func check(_ code: AXError) throws {
    guard code == .success else { throw AccessibilityError(code: code) }
}
```

Wrap each C function once and call the wrapper elsewhere.

## Pointers
- Turn on `.strictMemorySafety()`. Each unsafe expression then needs the `unsafe` marker, which makes them searchable. The marker acknowledges a risk and proves nothing. Write the reason beside it.
- Keep unsafe code in one target or folder.
- Never let a pointer escape the closure that provides it.
- Prefer `Span` to `UnsafeBufferPointer`.
- C calls back through a function that captures nothing. Pass the object as `Unmanaged.passUnretained(object).toOpaque()`, and read it back with `takeUnretainedValue()`. Keep a strong reference until the callback is unregistered.

## Dispatch sources
- Close a file descriptor only in or after the cancel handler of every `DispatchSource` that watches it. `cancel()` is asynchronous. Closing right after it usually works, and sometimes crashes the program.
- Resume a suspended source, or its cancel handler never runs.

## Core Foundation
- Swift manages objects from annotated APIs. Do not call `CFRelease` for them.
- Convert an `Unmanaged<T>` at once. Use `takeRetainedValue()` for a function with "Create" or "Copy" in its name, and `takeUnretainedValue()` for "Get". Check the header, because some APIs break the rule.
- `as?` to a Core Foundation type always succeeds, and the compiler rejects it. Compare `CFGetTypeID(value)` with the type's ID, then use `as!` below a `// swift-format-ignore: NeverForceUnwrap` comment.

## Accessibility
- Swift 6 rejects the global `kAXTrustedCheckOptionPrompt` because it is mutable. Use the string `"AXTrustedCheckOptionPrompt"`.
- Set `AXUIElementSetMessagingTimeout`. Another app can hang, and the call waits for it.
- From macOS 27.3, a user can allow control of only some apps. `AXIsProcessTrusted()` can return true when only one app is allowed. Ask about specific apps with `kAXTrustedCheckOptionTargetBundleIdentifier`.
- Treat the answer as advice and do not cache it. Handle `kAXErrorAPIDisabled` for each request.
- System Settings names this permission **System & App Protection Override** from 27.3 for apps without Apple's assistive-technology entitlement.
- The permission is tied to the code signature. Sign development builds with a stable identity.
- `AXObserver` callbacks arrive on the run loop where its source was added. Add it to the main run loop for main-actor state.

## AppKit
- `NSApplication`, windows, and status items belong to the main actor.
- For a menu bar program without a Dock icon, use `.accessory` activation policy and keep a strong reference to the `NSStatusItem`.
- SwiftUI has no global shortcuts. Use Carbon `RegisterEventHotKey`, and handle a registration failure.
