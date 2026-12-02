# Explain the Number

- **Write the decision before you run.** Name the result that would change that decision and the noise floor. Stop when the run-to-run spread is larger than the effect.
- **Ask "why not double?"** Name the resource or code path that bounds the result, such as a core, a lock, the disk, the network, or the load generator itself. Get the limiter from a profile or system counters taken during a run, then map it to source. A guess from reading the code is not a limiter.
- **List what else the number could be measuring.** Rule out errors, skipped or cached work, code that never ran, an untuned side on default settings, noise, and a piece too small to matter end to end.
- **Keep the run count, the spread, and the limiter with the number.**

For a performance number, run the full procedure in [Benchmark checklist](benchmark-checklist.md). For an eval result, ask whether every run did the task, whether the gap holds across trials and models, and whether the scenario matters.
