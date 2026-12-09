# Build static frontend
FROM node:22-alpine AS frontend
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY public ./public
COPY src ./src
ENV VITE_BASE=/
ENV VITE_USE_API=1
RUN npm run build

# Runtime: Express + Cloud SQL
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
ENV PUBLIC_DIR=/app/public

COPY server/package.json server/package-lock.json* ./
RUN npm install --omit=dev

COPY server ./
COPY --from=frontend /app/dist ./public

EXPOSE 8080
CMD ["node", "index.js"]
