# ---------- 阶段 1：构建前端静态产物 ----------
FROM node:22-alpine AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci || npm install
COPY frontend/ ./
RUN npm run build

# ---------- 阶段 2：Nginx 托管静态 + 反代 API ----------
FROM nginx:1.27-alpine

# 后端地址参数化：镜像内是模板，容器启动时由 entrypoint 做 envsubst 生成 /etc/nginx/nginx.conf。
# 部署现场只要传 API_UPSTREAM=<后端地址>:<端口> 即可，无需重建镜像。
# （默认值即本仓库 compose 里的服务名，未传时行为与之前完全一致）
ENV API_UPSTREAM=backend:3000 \
    NGINX_ENVSUBST_TEMPLATE_DIR=/etc/nginx/templates \
    NGINX_ENVSUBST_OUTPUT_DIR=/etc/nginx

COPY --from=build /app/dist /usr/share/nginx/html
COPY deploy/nginx.conf /etc/nginx/templates/nginx.conf.template
RUN printf '%s\n' \
  'proxy_set_header Host $host;' \
  'proxy_set_header X-Real-IP $remote_addr;' \
  'proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;' \
  'proxy_set_header X-Forwarded-Proto $scheme;' \
  > /etc/nginx/proxy_params
EXPOSE 80
