FROM node:22-bookworm-slim AS build

WORKDIR /src

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Vite reads these while it builds. /api stays same-origin; nginx routes it.
ARG VITE_API_BASE=/api
ARG VITE_HOLD_MINUTES=10
ENV VITE_API_BASE=$VITE_API_BASE \
    VITE_HOLD_MINUTES=$VITE_HOLD_MINUTES

RUN npm run build

FROM nginx:1.27-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/dist /usr/share/nginx/html

EXPOSE 80
