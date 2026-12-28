# Contributing to Nixpkgs

Read when adding, updating, or removing a package or module in Nixpkgs, or when helping with a pull request there.

Nixpkgs changes its contribution rules at any time, so this file does not repeat them. It says where the current rules are, and it covers the work that the rules do not explain.

## Contents

- [Read the current rules first](#read-the-current-rules-first)
- [Look beyond the rules](#look-beyond-the-rules)
- [Before you package](#before-you-package)
- [Write and check the change](#write-and-check-the-change)
- [While the pull request waits](#while-the-pull-request-waits)

## Read the current rules first

Read them from `master` at the start of every contribution, even when you remember them. A local checkout can be weeks old. Fetch without changing the checked-out branch:

```sh
git fetch https://github.com/NixOS/nixpkgs master
git show FETCH_HEAD:CONTRIBUTING.md
```

Without a checkout, fetch `https://raw.githubusercontent.com/NixOS/nixpkgs/master/<path>`.

Before you write any commit message, pull request text, review, or comment, read the whole automation and AI policy in `CONTRIBUTING.md`, including its exemptions. It decides which text an agent may write and what must be disclosed. When the policy reserves text for a person and no exemption applies, give the user the facts to cover and check their draft for accuracy, but do not write wording for them to paste.

For the rest, list the headings of the file with `grep '^#'` and read the sections that match:

| Question | File on `master` |
| --- | --- |
| Which README covers the part I am changing? | `CONTRIBUTING.md`, overview |
| May an agent write this text, and what must I disclose? | `CONTRIBUTING.md`, automation and AI policy |
| Does this package belong in Nixpkgs? | `pkgs/README.md`, the questions before the steps for adding a package |
| Which base branch? How many rebuilds are too many? What can be backported? | `CONTRIBUTING.md`, branch and staging sections |
| How do I split and name commits? | `CONTRIBUTING.md`, commit conventions, and the README of the changed part |
| How do I name, version, source, patch, and describe a package? | `pkgs/README.md`, conventions |
| Where does the package file go? | `pkgs/by-name/README.md` |
| What will a reviewer check? | `pkgs/README.md` or `nixos/README.md`, the review sections |
| How do I remove or rename a package? | `pkgs/README.md`, removal steps |
| How do I add a module and its test? | `nixos/README.md` and `nixos/doc/manual/development/` |
| Does this need a release note? | `CONTRIBUTING.md`, release notes |
| How do I become a maintainer? | `maintainers/README.md` |
| What does CI check, and who can use the merge bot? | `ci/README.md` |
| What does the pull request form ask? | `.github/PULL_REQUEST_TEMPLATE.md` |
| What does this language or hook expect? | `doc/languages-frameworks/` and `doc/hooks/` |

If a file or section has moved, start again from the overview in `CONTRIBUTING.md`.

## Look beyond the rules

| Need | Source |
| --- | --- |
| What reviewers ask for today | Review comments on recently merged pull requests of the same kind, such as `init at` for the same language |
| How to express something in Nix | A recently changed package that uses the same builder. Old packages keep old patterns |
| Why something was refused or reverted | The whole discussion on that pull request and the ones it links |
| Whether a rule is about to change | Open pull requests that edit `CONTRIBUTING.md` or `pkgs/README.md`, and the development category on [Discourse](https://discourse.nixos.org/c/dev/14) |
| Where to ask for a review | `CONTRIBUTING.md`, the advice on getting a pull request merged. It links the current threads and rooms |
| Which channels contain a merged change | [Pull request tracker](https://nixpk.gs/pr-tracker.html) |

Wiki pages, blog posts, forum answers, and one reviewer's preference are leads. Confirm them on `master` before you present them as rules.

## Before you package

Do these checks before writing an expression. Each one can end the work early.

1. **Search for earlier attempts.** Include closed, merged, and reverted pull requests:

   ```sh
   gh pr list --repo NixOS/nixpkgs --state all --search '<name> in:title' --json number,title,state,url
   gh issue list --repo NixOS/nixpkgs --state all --search '<name> in:title' --json number,title,state,url
   ```

   A merged `init` does not mean that the package is still there. Look for a later `Revert` and confirm the file on `master`.
2. **Check that the package belongs in Nixpkgs.** Answer the questions in `pkgs/README.md` with evidence, such as the upstream README, release history, and users. Tell the user about a weak answer before you build anything.
3. **Confirm the latest version upstream.** Use the project's own repository, tags, or changelog. The download manifest or URL that an existing package uses can stop updating while upstream releases elsewhere.
4. **Look for the source.** Check the upstream organization, not only the download page. If only binaries exist, recheck before each review round, because source can be published later.
5. **Check every dependency on `master`,** including compilers and build tools. For a missing one, repeat step 1 with its name.

When a dependency is missing or was reverted, report the blocker. Do not vendor a compiler or toolchain inside the package to avoid it: that hides the refused package from the review it needs. The remaining choices are to wait, to contribute the dependency if it passes step 2 itself, or to keep the package in a personal flake or overlay.

## Write and check the change

- `nix-init` drafts a package from a URL, `nurl <url> <rev>` prints a fetcher call with its hash, and `nix-update <attr>` changes a version and its hashes. Review their output as you would review your own.
- Write the package with `packaging.md` and `language-builders.md`. Prove that it works with `testing.md`.
- Run the formatter and the local CI checks that `CONTRIBUTING.md` and `ci/README.md` name.
- `nixpkgs-review rev HEAD` builds the last commit and the packages that depend on it. Use `wip` for uncommitted changes and `pr <number>` for a pull request. It builds `passthru.tests` only with `--tests`.
- Test an update script by running it. Set the package back to an older version with wrong hashes, run the script, and check that it restores the current file exactly.
- Claim only the platforms, tests, and tools that you ran on the submitted commit. A matching hash does not show that a platform works.

## While the pull request waits

CI results describe the day they ran. Upstream and `master` keep changing. Before you mark a pull request ready, ask for a review, or answer a reviewer, check these points again:

- **Links.** Request the homepage, changelog, update manifest, and every platform's source URL. A cached source hides a dead link, so a passing build is not evidence. After the source has been built once, `nix-build -A <name>.src --check` downloads it again. A Nixpkgs mirror can still answer for a dead `fetchurl` link, so request the upstream URL itself too.
- **Version and source.** Repeat steps 3 and 4 above.
- **Dependencies.** Confirm that each one is still on `master`, then evaluate the package on top of current `master`.
- **Text.** Check that code comments and the description are still true, such as a comment that says no source is available.

If any check fails, tell the user and keep the pull request in draft until it is fixed.

Keep unfinished work on a pushed branch of the user's fork, because a local branch can disappear. Ask first if the user has not approved pushing. Use a separate branch when the work cannot pass yet, for example while it waits for a dependency. The pull request branch then stays reviewable. Confirm the pushed commit with `git ls-remote`.
