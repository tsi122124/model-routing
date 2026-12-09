# Pi runs here, never on the host: Pi has no permission prompts and
# extensions run with full access to whatever machine they are on.
FROM node:22-slim

ARG PI_VERSION=1.8.0

RUN apt-get update \
    && apt-get install -y --no-install-recommends git python3 ca-certificates ripgrep \
    && rm -rf /var/lib/apt/lists/*

RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent@${PI_VERSION}

USER node
WORKDIR /home/node/work

ENTRYPOINT ["pi"]
