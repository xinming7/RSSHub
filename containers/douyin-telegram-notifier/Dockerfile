FROM node:26-trixie-slim

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    TZ=Asia/Shanghai

WORKDIR /app

COPY package.json package-lock.json /app/
RUN npm ci --omit=dev --ignore-scripts \
    && npx patchright install --with-deps chromium \
    && npm cache clean --force

COPY douyin_notify.mjs /app/douyin_notify.mjs
COPY entrypoint.sh /app/entrypoint.sh
RUN chmod 755 /app/douyin_notify.mjs /app/entrypoint.sh

ENTRYPOINT ["/app/entrypoint.sh"]
