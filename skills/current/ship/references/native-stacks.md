# Native stacks

Stacks complement Ship; they are not a prerequisite. Keep ordinary PR work on its normal path without installing an extension or creating a native stack. Suggest stacks when several dependent changes would benefit from separate review, but do not make adoption a condition of delivery.

Ship owns the destination, authorized scope, readiness, and confirmation. The `github` skill owns stack discovery, setup, commands, and remote state. Read its stack references when native stacks are requested or the target already belongs to one. Ordinary dependent PRs do not imply native-stack membership.

For native merges, identify every layer the merge would include and verify that delivery authorizes them all. A request to ship one PR does not authorize extra lower layers. Route native merge and subsequent cleanup through the GitHub workflow; do not invoke the merge command on a native stack or dissolve the stack to bypass its guard. Recommend a missing official extension when useful, then continue independent ordinary work. Install only with authorization that covers setup.
