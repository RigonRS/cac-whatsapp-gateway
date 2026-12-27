#!/bin/bash
# ============================================================
# Guarda a chave do Claude no servidor (arquivo .env) e confere se ela funciona.
# Uso, dentro de /opt/cac-whatsapp-gateway:   bash aria/configurar.sh
# A chave não aparece na tela nem no histórico. A conferência não gasta crédito.
# ============================================================
cd "$(dirname "$0")/.." || exit 1
[ -f .env ] || { echo "Não achei o arquivo .env nesta pasta."; exit 1; }
echo "Cole a chave do Claude (começa com sk-ant-) e aperte Enter. Ela não vai aparecer:"
read -rs CHAVE
CHAVE="$(printf '%s' "$CHAVE" | tr -d '[:space:]')"
case "$CHAVE" in
  sk-ant-*) ;;
  *) echo "Isso não parece uma chave do Claude. Nada foi alterado."; exit 1 ;;
esac
CODIGO=$(printf 'header = "x-api-key: %s"\nheader = "anthropic-version: 2023-06-01"\n' "$CHAVE" \
  | curl -s -o /dev/null -w '%{http_code}' --max-time 20 --config - https://api.anthropic.com/v1/models)
case "$CODIGO" in
  200) echo "Chave conferida: funciona." ;;
  401|403) echo "O Claude recusou essa chave. Nada foi alterado."; exit 1 ;;
  *) echo "Não consegui conferir agora (código $CODIGO). Vou guardar mesmo assim." ;;
esac
TMP="$(mktemp .env.XXXXXX)" || exit 1
chmod 600 "$TMP"
grep -v '^ANTHROPIC_API_KEY=' .env > "$TMP"
[ -z "$(tail -c1 "$TMP")" ] || echo >> "$TMP"
printf 'ANTHROPIC_API_KEY=%s\n' "$CHAVE" >> "$TMP"
cat "$TMP" > .env && rm -f "$TMP"
echo "Pronto. Para valer agora, rode: docker compose up -d aria"
