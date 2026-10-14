FROM node:22-bookworm-slim AS build

# Build context is the repo root. Frontend sources stay at /src and shared
# is the sibling /shared, which is where the relative TypeScript imports
# (../../../shared/src/... from files under frontend/src) resolve.
WORKDIR /src

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ .
COPY shared /shared

# Vite reads these while it builds. /api stays same-origin; nginx routes it.
ARG VITE_API_BASE=/api
ARG VITE_HOLD_MINUTES=10
ENV VITE_API_BASE=$VITE_API_BASE \
    VITE_HOLD_MINUTES=$VITE_HOLD_MINUTES

RUN npm run build

FROM nginx:1.27-alpine

COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/dist /usr/share/nginx/html

EXPOSE 80
