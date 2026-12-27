#!/bin/bash
# ============================================================
# Guarda a chave do Claude no servidor (arquivo .env) e confere se ela funciona.
# Uso, dentro de /opt/cac-whatsapp-gateway:   bash aria/configurar.sh
# A chave não aparece na tela nem no histórico. A conferência não gasta crédito.
# ============================================================
cd "$(dirname "$0")/.." || exit 1
[ -f .env ] || { echo "Não achei o arquivo .env nesta pasta."; exit 1; }
# Lê letra por letra e mostra um * para cada uma: dá para ver que a colagem entrou.
ler_chave() {
  local c
  CHAVE=""
  while IFS= read -rsn1 c; do
    case "$c" in
      "") break ;;                                   # Enter
      $'\177'|$'\b') [ -n "$CHAVE" ] && { CHAVE="${CHAVE%?}"; printf '\b \b'; } ;;
      [[:print:]]) CHAVE="$CHAVE$c"; printf '*' ;;
    esac
  done
  echo
}
echo "Cole a chave do Claude (começa com sk-ant-) e aperte Enter."
echo "Para colar: botão direito do mouse e Colar, ou Ctrl+Shift+V, ou Shift+Insert."
echo "Vai aparecer um * para cada letra. Se não aparecer nenhum, a colagem não entrou."
OK=""
for VEZ in 1 2 3; do
  printf 'Chave: '
  ler_chave
  LIDAS=${#CHAVE}
  # Aproveita só a chave, mesmo que venham espaços ou aspas junto
  CHAVE="$(printf '%s' "$CHAVE" | grep -oE 'sk-ant-[A-Za-z0-9_-]+' | head -n1)"
  if [ ${#CHAVE} -ge 40 ]; then OK=1; break; fi
  if [ "$LIDAS" -eq 0 ]; then echo "Não chegou nenhuma letra. Tente colar de outro jeito."
  else echo "Chegaram $LIDAS letras, mas não é uma chave completa. Copie de novo no site e cole."; fi
done
[ -n "$OK" ] || { echo "Nada foi alterado."; exit 1; }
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
