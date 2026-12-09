FROM node:20-alpine
# git + docker CLI (+buildx for BuildKit and --progress): clones repos and builds images on the host daemon via docker.sock; kubectl for Kubernetes connections
RUN apk add --no-cache git docker-cli docker-cli-buildx openssh-client ca-certificates kubectl
ENV DOCKER_BUILDKIT=1
WORKDIR /app/server
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY . .
EXPOSE 5000
CMD ["node", "src/server.js"]
