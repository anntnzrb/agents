# Boundary Discipline

Validate, narrow types, and handle errors where data crosses a system boundary, such as CLI args, config files, external APIs, and network protocols. Inside, trust the types and propagate errors. Do not revalidate or add redundant null checks. Parse raw data into domain types at the boundary. Do not re-export transport, storage, framework, or wire types through the public interface. Keep business logic in pure functions with no framework dependencies. The outer shell that calls them only handles input, output, and framework wiring.

Apply two tests. Is this data crossing a boundary right now? If not, the validation is redundant. Can this be a pure function the shell just calls? If yes, extract it.
