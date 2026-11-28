#!/usr/bin/env bash
# Liga a criptografia de e-mail e data de nascimento no banco (cria a DATA_KEY e reinicia o app).
#   sudo bash deploy/ativar-criptografia.sh
# ANTES: o administrador precisa estar pronto para guardar uma cópia de deploy/.env FORA do servidor.
# Sem a DATA_KEY esses dados não abrem mais. A chave não é mostrada na tela.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
load_env
voka_running || { echo "O Voka não está ligado."; exit 1; }
if grep -q '^DATA_KEY=.\+' .env; then echo "A criptografia já está ligada (DATA_KEY existe)."; exit 0; fi
confirm "Ligar a criptografia de dados pessoais? Depois, guarde uma cópia de deploy/.env fora do servidor."
step "Backup verificado do banco"
bk=$(backup_now antes-cripto); echo "  $bk"
novo=$(openssl rand -hex 32)
if grep -q '^DATA_KEY=' .env; then sed -i "s|^DATA_KEY=.*|DATA_KEY=$novo|" .env
else printf '\n# Chave que criptografa e-mail e data de nascimento. NAO PERCA: sem ela esses dados nao abrem.\nDATA_KEY=%s\n' "$novo" >> .env; fi
step "Reiniciando o app com a chave"
"${DC[@]}" up -d --no-deps --force-recreate app
wait_healthy && bash smoke-test.sh --local
echo; echo "Pronto. AGORA guarde uma cópia de deploy/.env fora do servidor. A chave não foi mostrada aqui."
