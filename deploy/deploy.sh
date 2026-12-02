#!/usr/bin/env bash
set -euo pipefail

# 自托管一键部署脚本（IP 模式 / 域名模式通用）
# 用法：
#   1. 把项目代码上传到服务器（如 /opt/prototype-host）
#   2. 配置 .env
#   3. 运行：bash deploy/deploy.sh

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$APP_DIR/.env"

echo "=== Prototype Host 自托管部署脚本 ==="
echo "应用目录: $APP_DIR"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "错误：找不到 .env 文件。请先创建并填写 $ENV_FILE。"
  exit 1
fi

# 检查必要命令
for cmd in docker; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "错误：缺少 $cmd，请先安装 Docker 和 Docker Compose。"
    exit 1
  fi
  echo "✓ $cmd 已安装"
done
docker compose version >/dev/null

# 生成加密密钥（如果 .env 中为空）
source "$ENV_FILE" 2>/dev/null || true
if [[ -z "${GITLAB_TOKEN_ENC_KEY:-}" ]]; then
  echo "正在生成 GITLAB_TOKEN_ENC_KEY..."
  sed -i "s|^GITLAB_TOKEN_ENC_KEY=.*|GITLAB_TOKEN_ENC_KEY=\"$(openssl rand -base64 32)\"|" "$ENV_FILE"
fi
if [[ -z "${GITLAB_OAUTH_STATE_KEY:-}" ]]; then
  echo "正在生成 GITLAB_OAUTH_STATE_KEY..."
  sed -i "s|^GITLAB_OAUTH_STATE_KEY=.*|GITLAB_OAUTH_STATE_KEY=\"$(openssl rand -base64 32)\"|" "$ENV_FILE"
fi

cd "$APP_DIR"

echo "正在构建并启动容器..."
docker compose up -d --build app

echo ""
echo "=== 部署完成 ==="
echo "应用已启动，默认监听: http://<服务器IP>:3000"
echo "如需使用 Nginx，请先将端口映射改为 127.0.0.1:3001:3000，再参考 deploy/nginx-ip.conf。"
echo ""
echo "查看日志: docker compose logs -f app"
echo "停止服务: docker compose down"
