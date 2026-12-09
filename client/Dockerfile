# Stage 1: build the React UI. VITE_API_URL comes from .env through docker compose (build arg); there is no default.
FROM node:20-alpine AS build
ARG VITE_API_URL
WORKDIR /ui
COPY package*.json ./
RUN npm install --no-audit --no-fund
COPY . .
RUN test -n "$VITE_API_URL" || (echo "VITE_API_URL build arg is required (set it in .env)" && exit 1)
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

# Stage 2: nginx serves the UI and proxies /api to the server.
# Files in /etc/nginx/templates/*.template are processed with envsubst at start-up.
# SERVER_PORT must be provided at run time (docker compose passes it from .env); there is no default.
FROM nginx:1.27-alpine
COPY require-env.sh /docker-entrypoint.d/05-require-env.sh
RUN chmod +x /docker-entrypoint.d/05-require-env.sh
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /ui/dist /usr/share/nginx/html
EXPOSE 80
