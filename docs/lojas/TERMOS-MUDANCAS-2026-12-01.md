# Termos: o que mudou em 01/12/2026

O texto anterior era de 07/10/2026 e foi validado pela advogada. As mudanças
abaixo ajustam o texto ao que o app faz hoje. **Os trechos novos ainda não
passaram pela advogada**: vale mandar esta lista para ela conferir.

O texto fica em `src/lib/legalContent.ts`. A versão gravada no aceite de cada
pessoa é `LEGAL_VERSION` (hoje `2026-12-01`); trocar sempre que o texto mudar.

## Termos da Plataforma

| Seção | Antes | Agora |
|---|---|---|
| 6. Funcionamento | Pagamento "pelas opções disponibilizadas"; o serviço "poderá ser aceito" por um profissional | Pagamento por Pix ou cartão; o pedido pago é oferecido a todos os profissionais verificados e em atividade, e fica com o primeiro que aceitar; a plataforma não reserva profissional antes do aceite; sem aceite, cancelamento com reembolso integral; atendimento em Brusque/SC |
| 7. Pagamentos e Repasses | Comissão "previamente estabelecida", sem número | Pix e cartão, sem boleto e sem dinheiro; comissão padrão de 20%, menor para quem tem plano; vale a comissão do momento do aceite; saldo liberado após a avaliação ou em até 48 horas |

## Termos do Contratante

| Seção | Agora |
|---|---|
| 4. Solicitação | Explica que o pedido pago vai para todos os profissionais e fica com o primeiro que aceitar; destaque: enquanto ninguém aceitar, cancelamento sem multa e com reembolso integral |
| 7. Pagamentos | Pix e cartão; cartão digitado em página segura da instituição parceira; pedido não pago não é enviado aos profissionais |

## Termos do Profissional (Diarista)

| Seção | Antes | Agora |
|---|---|---|
| 4. Aceitação e Execução | Só dizia que pode aceitar ou recusar | Só recebe pedido quem tem cadastro aprovado (frente, verso e selfie) e abriu o app nos últimos 30 dias; pedido vai para todos ao mesmo tempo; não pode aceitar dois serviços no mesmo dia e horário; nome e endereço da cliente aparecem só depois do aceite; telefone não é mostrado a nenhum dos lados, o contato é pelo chat do app |
| 6. Pagamentos e Remuneração | "A remuneração será definida pelo Profissional dentro das faixas de preço" (o app não faz isso) | O preço é o da plataforma; a diarista vê quanto recebe antes de aceitar; comissão padrão de 20% e planos opcionais que reduzem; saque por Pix após a avaliação ou em até 48 horas |

## Política de Cancelamento

- Novo destaque na seção 3: pedido ainda sem profissional pode ser cancelado sempre sem custo, com reembolso integral.

## Pontos para a advogada decidir

1. **Reembolso quando ninguém aceita.** Decidido pelo Almir em 01/12/2026 e já automático: sem aceite em 24 horas após o pagamento, ou até a hora marcada do serviço (o que vier primeiro), o pedido é cancelado e o valor volta inteiro pelo Asaas. Conferir a redação nos três lugares (Plataforma 6, Contratante 4, Cancelamento 3).
2. **Regra dos 30 dias sem abrir o app.** Conferir se a redação preserva a autonomia da diarista (não é punição, ela volta a receber ao abrir o app).
3. **Percentuais dos planos.** O texto cita só os 20% e remete à tela de Planos, para não precisar mudar o termo a cada ajuste de plano.
4. **Política de Privacidade.** Não foi alterada. Ela precisa dizer que o nome e o endereço da cliente são mostrados à diarista após o aceite (telefone não é compartilhado entre cliente e diarista, decisão do Almir em 01/12/2026); a seção 5 (Compartilhamento) já prevê o compartilhamento "entre usuários, apenas dados estritamente necessários".

## Aceite

- **Cadastro da cliente:** caixinha "Aceito os termos de uso e política de privacidade" (já existia), agora abrindo os termos do contratante.
- **Cadastro da diarista:** caixinha "Li e concordo com os Termos do Profissional, a política de cancelamento e a política de privacidade". Sem marcar, o botão de criar conta fica desligado.
- **Verificação da diarista:** continua pedindo o aceite antes de enviar documentos.
- **Prova do aceite:** data e versão ficam gravadas no cadastro (`profiles.termos_aceitos_em` e `termos_versao`). Quem se cadastrou antes de 01/12/2026 não tem essa data gravada.
