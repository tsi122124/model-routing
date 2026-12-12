"""Harbor agent that runs Harbor's built-in Pi agent with the router extension loaded.

Harbor's Pi agent (harbor v0.28.0, harbor/agents/installed/pi.py) only passes its own
helper extensions to `pi --extension`. This subclass keeps Harbor's behaviour (model flags,
session capture, usage accounting), installs Pi from the local bundle (local_pi.py), and adds:

1. Upload the plugin folder and a run config into the task container.
2. Add `--extension <router.ts>` to the Pi command line.

Use with: harbor run --agent harbor_agent.routed_pi:RoutedPi -m router/auto ...
Optional request budget per model for this run, enforced by the router's quota guard:
    --ak budget_cheap=6 --ak budget_strong=30
"""

import json
import shlex
from pathlib import Path, PurePosixPath
from typing import override

from pydantic import Field

from harbor.agents.installed.pi import PiOptions
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

from harbor_agent.local_pi import LocalPi

PLUGIN_DIR = Path(__file__).resolve().parent.parent / "plugin"
REMOTE_PLUGIN_DIR = PurePosixPath("/tmp/routed-pi")
REMOTE_EXTENSION = REMOTE_PLUGIN_DIR / "router.ts"
RUN_CONFIG_FILENAME = "run-config.json"
# Keys for the providers in plugin/policy.json.
ROUTED_PROVIDER_KEYS = ("OPENROUTER_API_KEY", "GEMINI_API_KEY")


class RoutedPiOptions(PiOptions):
    """Pi's options plus the router's per-run request budget. These are not Pi CLI flags."""

    budget_cheap: int | None = Field(default=None, ge=0, description="Most requests this run may send to the cheap model.")
    budget_strong: int | None = Field(default=None, ge=0, description="Most requests this run may send to the strong model.")


class RoutedPi(LocalPi):
    options_model = RoutedPiOptions

    @override
    async def exec_as_agent(self, environment: BaseEnvironment, command: str, env: dict[str, str] | None = None, **kwargs):
        # Harbor passes Pi only the key for the model named with -m, here router/auto. The router
        # calls the real providers, so give Pi their keys from the --env-file. Passing them as env
        # (not --ae) keeps them out of the command line and the job's saved config.
        env = dict(env or {})
        for name in ROUTED_PROVIDER_KEYS:
            value = self._get_env(name)
            if value:
                env.setdefault(name, value)
        return await super().exec_as_agent(environment, command, env=env, **kwargs)

    @override
    def build_cli_flags(self) -> str:
        flags = super().build_cli_flags()
        extension_flag = f"--extension {shlex.quote(REMOTE_EXTENSION.as_posix())}"
        return f"{flags} {extension_flag}".strip()

    @override
    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        await environment.upload_dir(PLUGIN_DIR, REMOTE_PLUGIN_DIR.as_posix())
        # Traces go under Harbor's agent logs folder, which Harbor copies into the job folder.
        run_config = {
            "trace_dir": (self.environment_logs_dir / "router").as_posix(),
            "request_budget": {"cheap": self.options.budget_cheap, "strong": self.options.budget_strong},
        }
        await self._upload_config_text(
            environment,
            content=json.dumps(run_config, indent=2) + "\n",
            remote_path=(REMOTE_PLUGIN_DIR / RUN_CONFIG_FILENAME).as_posix(),
            filename=RUN_CONFIG_FILENAME,
        )
        await super().run(instruction, environment, context)
