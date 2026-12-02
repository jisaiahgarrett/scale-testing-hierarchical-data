# GitHub Issues

Track issues and publish specs in `jisaiahgarrett/scale-testing-hierarchical-data` using the `gh` CLI. From this repository, `gh` resolves the tracker from the Git remote.

- Create issues and publish specs with `gh issue create --title "<title>" --body-file <file>`.
- Fetch tickets with `gh issue view <number> --comments`. Use `gh issue list` with state and label filters to find related work.
- Use `gh issue edit` to assign work or change labels, `gh issue comment` to add findings, and `gh issue close` to resolve issues.

**PRs as a request surface: no.**

## Wayfinder

- Create the map as an issue labeled `wayfinder:map`. Label child tickets `wayfinder:<type>` using `research`, `prototype`, `grilling`, or `task`.
- Link children with GitHub sub-issues. If unavailable, use a task list in the map body and add `Part of #<map>` to each child.
- Use GitHub native issue dependencies for blockers. If unavailable, add `Blocked by: #<number>` to the child body.
- Pick the first open, unassigned child without open blockers in map order. Claim it with `gh issue edit <number> --add-assignee @me`.
- Record the result on the child, close it, and add a summary and link to the map's Decisions-so-far section.
