# Model routing for Pi

A cost-aware model router for the [Pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) coding agent, built for TRP2 Week 1. The router picks a model and thinking level for every LLM call and every sub-task, under a readable policy file, and prices each switch before it happens.

This repository is at the **interim** stage. It holds the Sim Hours world and scenarios that describe how routing fails on a team's agent platform, plus the observation runs those scenarios rest on. The plugin itself comes with the final submission.

## What is here

| Path | Contents |
|---|---|
| `interim/world/world.yaml` | Sim Hours world: Copperline's agent platform, 36 components with owners |
| `interim/world/scenarios/` | Five scenarios where routing goes wrong, each with a public half (`scenario.yaml`), a sealed half (`sealed.yaml`) and a rubric |
| `interim/SOURCES.md` | Each fault mechanism and where it is documented or observed |
| `PREDICTIONS.md` | Probability that each scenario's failure happens in my own runs this week, with reasons |
| `experiments/OBSERVATIONS.md` | My own observations of Pi and the providers (O1 to O7) |
| `experiments/raw/` | Raw output behind every observation |
| `docker/pi.Dockerfile` | The container Pi runs in |

## Setup

Pi runs only inside a container, because Pi has no permission prompts and its extensions run with full access to the machine.

```powershell
docker build -t trp-pi:1.8.0 -f docker/pi.Dockerfile .
Copy-Item .env.example .env   # then fill in free-tier keys with no billing attached
```

## Reproduce an observation

```powershell
./experiments/run-observation.ps1 -RunName r1-baseline-flashlite -Model google/gemini-3.5-flash-lite
```

The script runs a fixed multi-step Pi session on a fixture inside the container, with `experiments/usage-logger.ts` loaded, and writes raw usage to `experiments/raw/<RunName>.jsonl`.

## Versions

- Pi `@earendil-works/pi-coding-agent` 1.8.0, in container `trp-pi:1.8.0` on `node:22-slim`

## Limitations

- The scenarios run in a simulator. Each one's simplifications are listed in `interim/SOURCES.md`.
- Only O1 and O6 are measured failure data. The other predictions reason from the plugin design.
