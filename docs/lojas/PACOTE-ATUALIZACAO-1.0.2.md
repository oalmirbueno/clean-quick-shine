# Pacote de atualização 1.0.2 (01/12/2026)

O banco e o app web já estão no ar com tudo abaixo. Esta versão leva as telas
novas para quem usa o app instalado pela Play Store.

## O que muda para quem usa

| Mudança | Quem sente |
|---|---|
| Pedido pago vai para todas as diaristas em operação; a primeira que aceitar fica com ele | Cliente e diarista |
| Agenda da diarista virou calendário (serviços dela, pedidos disponíveis, quanto recebe na semana) | Diarista |
| Diarista vê os pedidos sem precisar ligar o botão "online" | Diarista |
| Tela do serviço mostra o nome da cliente; telefone não aparece para nenhum dos lados (contato só pelo chat) | Cliente e diarista |
| Pagamento segue direto depois do CPF, com Pix já marcado | Cliente |
| Pedido não pago aparece como "Falta pagar", com Pagar agora e Cancelar | Cliente |
| Data do pedido não aparece mais um dia antes | Cliente e diarista |

## Texto de "Novidades desta versão" (Play Console, até 500 caracteres)

Pedido mais rápido e agenda nova para as diaristas.
• Seu pedido pago vai para todas as diaristas verificadas da região; a primeira que aceitar fica com ele.
• Diaristas: calendário novo com seus serviços, pedidos disponíveis e quanto você recebe na semana.
• Pagamento por Pix mais direto.
• Correções de data e de avisos.

## Passo a passo

1. Codemagic → app Já Limpo → workflow **android-aab** (Android → só gerar o AAB) → branch `main` → Start new build.
2. Baixar o `.aab` dos artefatos e guardar em `Documents/JaLimpo-Lojas/builds/app-release-1.0.2-buildN.aab`.
3. Play Console (conta jalimpooficial) → Testar e lançar → Produção → Criar nova versão → enviar o `.aab` → colar o texto de novidades → Enviar para análise.

## Conferir depois que o Google aprovar

- Atualizar o app num Android e abrir a aba Agenda da diarista: tem que aparecer o calendário.
- Fazer um pedido com as contas de teste (`.env.e2e.local`) e aceitar pela diarista de teste.

## Como foi gerado de fato (01/12/2026): neste computador, sem Codemagic

Enviado ao Play Console em Produção como **4 (1.0.2)** e mandado para análise em 01/12/2026.
Cópia do pacote: `Documents/JaLimpo-Lojas/builds/app-release-1.0.2-build4.aab`.

Ferramentas em `C:\AI\android-build` (Java 21 da Adoptium em `jdk\`, SDK do Android em `sdk\`).
Para repetir numa próxima versão, no Git Bash, dentro de `app-src`:

1. Trocar `versionName` em `android/app/build.gradle`.
2. Definir `JAVA_HOME` e `ANDROID_HOME` para as pastas acima.
3. Definir `CM_KEYSTORE_PATH`, `CM_KEY_ALIAS`, `CM_KEYSTORE_PASSWORD` e `CM_KEY_PASSWORD`
   a partir de `Documents/JaLimpo-Lojas/chaves/SENHA-CHAVE-UPLOAD.txt` (só na sessão, nunca em arquivo do projeto).
4. `BUILD_NUMBER` = último número do Play + 1 e `VITE_NATIVE_PUSH=1`.
5. Copiar `chaves/google-services.json` para `android/app/` (fica fora do git).
6. `npx vite build` → `npx cap sync android` → `cd android && ./gradlew.bat bundleRelease --no-daemon`.
7. O pacote sai em `android/app/build/outputs/bundle/release/app-release.aab`.

## 1.0.3 substituiu a 1.0.2 (01/12/2026, mesma noite)

O Almir pediu para tirar o telefone entre cliente e diarista (para não combinarem por fora).
A 1.0.2 ainda estava em análise; foi enviada a **5 (1.0.3)** no lugar e a análise do Google reiniciou.
Cópia: `Documents/JaLimpo-Lojas/builds/app-release-1.0.3-build5.aab`. Próximo `BUILD_NUMBER`: 6.

## 1.0.4 (02/12/2026)

A 1.0.3 foi aprovada pelo Google no mesmo dia do envio (01/12). Em 02/12 foi enviada a **6 (1.0.4)** com
cancelamento que devolve, pedido cancelado fora da lista, senha simples e troca de senha corrigida.
Cópia: `Documents/JaLimpo-Lojas/builds/app-release-1.0.4-build6.aab`. Próximo `BUILD_NUMBER`: 7.
