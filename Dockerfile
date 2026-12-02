FROM node:22.23.2-bookworm-slim AS dependencies
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY prisma/ prisma/
RUN npm ci

FROM dependencies AS application
COPY . .
RUN npm run build
EXPOSE 3000
CMD ["npm", "start"]

FROM dependencies AS benchmark
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN npx --no-install playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/*
COPY . .
COPY --from=application /app/dist ./dist
CMD ["npm", "run", "benchmark"]
