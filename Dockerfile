FROM node:22-alpine
RUN apk add --no-cache espeak-ng
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
RUN mkdir -p data && chown node:node data
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
