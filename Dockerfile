# Postbox on Node: the API and the dashboard in one process, no build step. See docs/self-hosting.md ("Node and Docker").
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
# Only the runtime dependency. ponytail: npm takes the version range of package.json; add a lockfile copy if you need an exact version.
COPY package.json ./
RUN npm install --omit=dev --no-package-lock --ignore-scripts && mkdir /data && chown node:node /data
COPY lib ./lib
COPY db ./db
COPY server ./server
COPY public ./public
USER node
ENV PORT=8787
EXPOSE 8787
CMD ["node", "--disable-warning=ExperimentalWarning", "server/node.ts"]
