# Cortex server. Builds the web app, then runs the server on stock Node + ffmpeg (ffmpeg measures loudness for
# "Even out volume"). No npm packages at run time.
FROM node:24-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npx vite build

FROM node:24-alpine
RUN apk add --no-cache ffmpeg util-linux-misc tzdata
WORKDIR /app
COPY server/ server/
COPY --from=web /src/web/dist web/dist
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV PORT=4570 HOST=0.0.0.0 DB_FILE=/app/data/cortex.db WEB_DIST=/app/web/dist
EXPOSE 4570
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
