# Historical M0 kickoff prompt

This prompt was used for the initial shell. Current agents should follow
`AGENTS.md` and the active milestone brief instead.

You are implementing **Momentum**, a private, single-user, cozy-RPG-inspired project/task/knowledge workspace.

Read all Markdown files in this repository before writing code. Treat `assets/prototype.html` and `assets/*.png` as approved UX references, **not** as implementation architecture.

**First assignment: M0-01 and M0-02 only.**

1. Inspect the handoff package; summarize any genuine requirement contradictions or missing prerequisites.
2. Initialize a clean maintainable TypeScript web app according to `ARCHITECTURE.md` (or write a brief ADR if a simpler equivalent is demonstrably better).
3. Implement the approved dark responsive app shell, Home/Hideout, Quests, Crew, Library, Workshop entry, four **standard camp buttons** rather than an illustration, quick capture dialog, and search dialog using fixture data.
4. Keep capture and search controls accessible, and use truthful demo labels until the backend is implemented.
5. Add tests for navigation, keyboard interactions, responsive behavior (393px and desktop), and basic accessibility. Verify no horizontal overflow.
6. Return screenshots, a test summary, modified files, and next step recommendation. Commit only the completed M0 scope.

**Do not** build the database, real AI execution, game world, recruitment economy, multi-user/auth, cloud connectors, or backend queue in this first assignment. Those belong in later milestones. Prioritize fidelity and simplicity.
