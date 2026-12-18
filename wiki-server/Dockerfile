FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY public/ ./public/
USER node
ENV HOST=0.0.0.0 PORT=8790
EXPOSE 8790
CMD ["node", "server.js"]
