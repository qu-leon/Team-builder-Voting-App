FROM node:24-slim

WORKDIR /app

COPY package.json server.js ./
COPY public ./public

RUN mkdir -p /data && chown -R node:node /app /data

USER node

ENV HOST=0.0.0.0 \
    PORT=3000 \
    DATABASE_PATH=/data/team.db

VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"

CMD ["node", "server.js"]
