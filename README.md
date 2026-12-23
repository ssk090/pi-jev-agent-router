# pi-jev-agent-router

A Pi extension providing the virtual model `jev/auto`: it plans on a strong model and implements on a cheap one.

## Behavior

- Classifies each new user task into low, medium, or high complexity.
- Plans and makes the first edit on the selected planner model, then hands implementation to the cheap low tier.
- Re-escalates on new user turns, so a hard follow-up can return to planning.
- Falls back to the other subscription's model when a planner subscription is near its usage limit.
- Escalates failed requests to the next model in the tier, then the next tier, and stores the new route in session state.
- PR title and description work stays on the low tier.

Model ids and providers live in `jev/models.ts`; tiers are configured in `jev/tiers.ts`. Usage checks live in `jev/limits.ts`.

## Usage

Requires `opencode-go` credentials; Claude and Codex planning are optional.

```sh
pi -e ./jev-router.ts --model jev/auto
```

Or copy `jev-router.ts` and `jev/` into `~/.pi/agent/extensions/`.

## Tests

```sh
npm test
```
