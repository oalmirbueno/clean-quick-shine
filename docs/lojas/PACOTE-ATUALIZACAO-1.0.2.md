# Pacote de atualização 1.0.2 (01/12/2026)

O banco e o app web já estão no ar com tudo abaixo. Esta versão leva as telas
novas para quem usa o app instalado pela Play Store.

## O que muda para quem usa

| Mudança | Quem sente |
|---|---|
| Pedido pago vai para todas as diaristas em operação; a primeira que aceitar fica com ele | Cliente e diarista |
| Agenda da diarista virou calendário (serviços dela, pedidos disponíveis, quanto recebe na semana) | Diarista |
| Diarista vê os pedidos sem precisar ligar o botão "online" | Diarista |
| Tela do serviço mostra nome e telefone da cliente | Diarista |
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
