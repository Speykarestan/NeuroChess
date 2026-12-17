FROM node:24.14.0-alpine AS build
WORKDIR /app
COPY apps/dashboard/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-fund --no-audit
COPY apps/dashboard ./
RUN npm run build
FROM nginx:1.28-alpine
COPY apps/dashboard/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /app/dist /usr/share/nginx/html
USER nginx
ENTRYPOINT ["nginx","-g","daemon off;"]
