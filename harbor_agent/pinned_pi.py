"""Harbor's built-in Pi agent, pinned to one Google model, with the key name Pi expects.

Harbor v0.28.0 renames a Google key to the first name it knows for the provider
(`with_canonical_provider_envs` in harbor/agents/agent_auth_resolution.py), so
GEMINI_API_KEY reaches the container as GOOGLE_API_KEY. Pi 1.8.0's google provider reads
only GEMINI_API_KEY, so Pi failed with "No API key found for google" before any model call.

This subclass changes nothing else: no extension, no router. It is config A. Pi is installed
from the local bundle (see local_pi.py).

Use with: harbor run --agent harbor_agent.pinned_pi:PinnedPi -m google/<model> --ak max_turns=40 ...
"""

from typing import override

from harbor.environments.base import BaseEnvironment

from harbor_agent.local_pi import LocalPi


class PinnedPi(LocalPi):
    @override
    async def exec_as_agent(self, environment: BaseEnvironment, command: str, env: dict[str, str] | None = None, **kwargs):
        # Passed as env, not --ae, so the key stays out of the command line and the job's saved config.
        env = dict(env or {})
        value = self._get_env("GEMINI_API_KEY")
        if value:
            env.setdefault("GEMINI_API_KEY", value)
        return await super().exec_as_agent(environment, command, env=env, **kwargs)
