# Minimize Reader Load

Reader load is the work a reader must do to understand code. It has two independent axes: layers to trace between the question and the answer, and hidden or mutable state to hold in the reader's head. Guard both.

- Collapse layers that only forward: wrappers with one caller, adapters with no second implementation, and pass-through methods. Inline them.
- Demand interface compression. A broad interface that hides little complexity makes readers learn both the interface and the implementation. Prefer boundaries that hide meaningful decisions.
- Shrink state scope: returns over mutations, locals over fields, fields over module state, and module state over globals. Derive values instead of synchronizing copies.
- Name an invariant once at the boundary, not in every consumer.
- Before adding a layer or a piece of state, ask whether it reduces reader load elsewhere by at least as much.

To test reader load, ask a new reader, "Where does X come from?" and "What can change X?" If either answer takes more than 30 seconds, cut layers or cut state.
