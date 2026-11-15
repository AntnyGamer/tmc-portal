# Native long-running Node server; no runtime or database rewrite required.
FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app

# The project postinstall needs source files; run its checks after the copy.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

COPY . .
RUN npm run test:server && npm run build

# No database credentials or other secrets are baked into this image.
USER node
EXPOSE 3000
CMD ["node", "server.js"]
