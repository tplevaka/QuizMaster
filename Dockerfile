FROM node:24-bookworm-slim
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node backend/server.mjs backend/quizzes.mjs backend/database.mjs ./
COPY --chown=node:node frontend/ /app/frontend/
RUN mkdir -p /data && chown node:node /data
USER node
ENV PORT=3000 QUIZ_HOST=0.0.0.0 QUIZ_DATABASE=/data/quizmaster.sqlite NODE_ENV=production
VOLUME ["/data"]
EXPOSE 3000
CMD ["node", "server.mjs"]
