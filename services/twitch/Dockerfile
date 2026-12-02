FROM node:24-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3780 DATA_DIR=/data
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY core.mjs ./core.mjs
COPY games-data.mjs ./games-data.mjs
COPY game-history-data.mjs ./game-history-data.mjs
COPY scripts/twitch-game-history.mjs ./scripts/twitch-game-history.mjs
COPY services/twitch ./services/twitch
USER node
EXPOSE 3780
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD node -e "fetch('http://127.0.0.1:3780/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "services/twitch/main.mjs"]
