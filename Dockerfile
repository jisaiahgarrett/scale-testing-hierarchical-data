FROM node:22.23.2-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY prisma/ prisma/
RUN npm ci
COPY . .
RUN npm run build

FROM build AS application
EXPOSE 3000
CMD ["npm", "start"]

FROM build AS benchmark
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN npx --no-install playwright install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/*
CMD ["npm", "run", "benchmark"]
