# SITEBID PRO 3.1 production image. UNTESTED: the build environment had a Docker CLI but no running daemon, so this file has never been built.
# Validate with `docker build` and `docker compose up` (see docs/DEPLOYMENT_GUIDE_3.1.md) before relying on it.
# ---- stage 1: bundle the web app (needs react, d3 modules and esbuild from npm; network required at build time)
FROM node:22-bookworm-slim AS web
WORKDIR /app
COPY package.json ./
RUN npm install --no-audit --no-fund
COPY . .
RUN node scripts/build-web.mjs

# ---- stage 2: runtime. The API itself has no third-party runtime dependencies.
FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 SITEBID_DATA_DIR=/data
# postgresql-client provides pg_dump/pg_restore/psql for scripts/backup.sh and restore.sh
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client tini ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=web /app/apps /app/apps
COPY --from=web /app/packages /app/packages
COPY --from=web /app/scripts /app/scripts
COPY --from=web /app/package.json /app/package.json
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
# readiness (migrations applied, database reachable), not just liveness
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD node -e "fetch('http://127.0.0.1:8080/api/v1/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "apps/api/src/server.ts"]
