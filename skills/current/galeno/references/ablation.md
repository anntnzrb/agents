# Test whether instructions earn their place

Optional method for a cut or rewrite whose effect you cannot predict. Skip it for typo fixes, dead links, and text a check already enforces.

1. Freeze the current text as the control. Write the pass rule before running anything, for example "no behavior check gets worse on any model".
2. Pick three to six small tasks that the text should influence. Include one where the right action is to change nothing, and one where the text could over-trigger. To claim that new text fixes a failure, include a task where the control shows that failure.
3. Give each task a check that reads files, exit codes, or tool calls. Use a judge only for qualities no script can check, and hide which version produced each output. Judges prefer longer replies, so ask a judge for facts, not quality: what material content is missing, which reply is funnier, which one answers first. An overall-preference or completeness score mostly measures length.
4. Write each task as a normal user request. Do not mention a test, a comparison, or the rule under study in the prompt, file names, or directory names.
5. Run control and candidate on the same models and effort, in fresh directories, at least twice per task. Keep run conditions identical, and turn off global instruction files, skills, and other context that would reach the model beside the text under test.
6. Read the failing transcripts. Separate a behavior change from an infrastructure failure, a broken check, and ordinary variation. Call a gap within the spread of repeated runs inconclusive.
7. Apply the rule from step 1. If removing the text changes nothing, delete it. If a model gets worse, restore or reword the shared text and rerun.

Record the models, efforts, repeats, and any task that did not run. A small sample shows that a problem exists; it does not prove that none does.

The control and ablation steps are adapted from pstack `no-prose` and its eval playbook. See [NOTICE.md](../NOTICE.md).
