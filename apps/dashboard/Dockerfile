FROM node:24.14.0-alpine AS build
WORKDIR /app
COPY apps/dashboard/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-fund --no-audit
COPY apps/dashboard ./
RUN npm run build
FROM alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2
# Alpine verifies the signed repository index and packages with its own keyring.
RUN echo https://mirror.math.princeton.edu/pub/alpinelinux/v3.23/main > /etc/apk/repositories && \
    apk --no-cache upgrade && apk --no-cache add 'nginx~1.28.3'
COPY apps/dashboard/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /app/dist /usr/share/nginx/html
USER nginx
ENTRYPOINT ["nginx","-e","stderr","-g","daemon off;"]
