FROM node:22-bookworm-slim

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-pip make g++ ffmpeg \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json tsconfig.base.json ./
RUN mkdir -p apps/api apps/web apps/worker packages/core packages/db
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/db/package.json packages/db/package.json

RUN npm ci
COPY apps ./apps
COPY packages ./packages
RUN python3 -m pip install --break-system-packages --no-cache-dir -r apps/worker/requirements-edge-tts.txt

EXPOSE 3001

CMD ["node", "--import", "tsx", "apps/api/src/server.ts"]
