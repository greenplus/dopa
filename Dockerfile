FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0
COPY package.json server.mjs accounts.mjs ./
COPY public/ public/
COPY scripts/cpu-review.mjs scripts/
CMD ["node", "server.mjs"]
