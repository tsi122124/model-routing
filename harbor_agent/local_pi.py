"""Harbor's built-in Pi agent, installed from a local bundle instead of the internet.

Harbor v0.28.0 installs Pi in every task container by downloading nvm, then Node 22, then
`npm install -g` Pi. On my connection those downloads failed again and again (curl and npm
TLS disconnects), always before any model call. This subclass changes only install(): it
uploads .cache/pi-1.8.0-node22.tgz (built by scripts/build_pi_bundle.sh from the trp-pi:1.8.0
image) and unpacks it at ~/.nvm, where Harbor's run command already looks:
". ~/.nvm/nvm.sh; pi ...". Everything else is Harbor's Pi agent unchanged.

Use with: harbor run --agent harbor_agent.local_pi:LocalPi -m <provider/model> ...
"""

from pathlib import Path
from typing import override

from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment

PI_BUNDLE = Path(__file__).resolve().parent.parent / ".cache" / "pi-1.8.0-node22.tgz"
REMOTE_BUNDLE = "/tmp/pi-bundle.tgz"


class LocalPi(Pi):
    @override
    async def install(self, environment: BaseEnvironment) -> None:
        if not PI_BUNDLE.exists():
            raise FileNotFoundError(f"{PI_BUNDLE} is missing. Build it with scripts/build_pi_bundle.sh.")
        await environment.upload_file(PI_BUNDLE, REMOTE_BUNDLE)
        await self.exec_as_agent(
            environment,
            command=(
                "set -euo pipefail; "
                f'tar -xzf {REMOTE_BUNDLE} -C "$HOME" && rm -f {REMOTE_BUNDLE} && '
                ". ~/.nvm/nvm.sh && pi --version"
            ),
        )
