# Mapeamento de depósitos do Mercado Livre

## Intenção

Permitir que anúncios comuns do Mercado Livre vinculados ao mesmo SKU compartilhem com segurança o saldo do depósito Principal do ERP. Uma venda em qualquer anúncio reduz o saldo central e publica a nova quantidade em todos os anúncios comuns vinculados ao SKU.

## Comportamento escolhido

- O conector consulta as localizações de estoque do User Product diretamente no Mercado Livre.
- Localizações Full não podem receber escrita e ficam fora do compartilhamento de estoque local.
- Quando existir exatamente um depósito comum, ele será vinculado automaticamente ao depósito Principal.
- Quando existirem vários depósitos comuns, Integrações exibirá uma seleção obrigatória antes de qualquer escrita.
- O vínculo será salvo por conta e localização externa, sem armazenar tokens ou segredos na interface.
- Dois ou mais anúncios ligados ao mesmo SKU recebem o mesmo saldo central; as quantidades não são somadas.
- O sistema verifica a quantidade novamente no Mercado Livre depois de escrever e mostra falhas sem alterar preços, títulos, imagens ou descrições.

## Interface

Em **Integrações → Mercado Livre**, a conta conectada mostrará uma seção **Depósito de estoque** com o depósito do ERP, a localização correspondente no Mercado Livre, o estado do vínculo e uma ação compacta para salvar ou trocar o mapeamento. Full será identificado como não editável.

## Abordagens consideradas

1. **Automático com proteção (escolhida):** selecionar automaticamente apenas quando houver um único depósito comum e pedir escolha quando houver vários. É a opção mais segura.
2. Escolher o depósito que já contém estoque: mais automático, mas pode vincular a localização errada.
3. Usar sempre o primeiro depósito retornado: simples, porém inseguro e dependente da ordem da API.

## Segurança e limites

- A operação exige usuário autenticado com permissão de integração na organização.
- O backend valida conta, organização, propriedade do anúncio, User Product e localização antes de salvar.
- Somente `seller_warehouse` pode ser vinculado ao estoque local; Full permanece somente leitura.
- O escopo desta alteração é estoque. Preços e dados do anúncio não serão modificados.

## Validação

- Testes do provedor para depósito único, múltiplos depósitos, localização Full e leitura após escrita.
- Testes da interface para seleção automática e escolha manual.
- Testes de autorização e isolamento entre organizações.
- TypeScript, lint, suíte completa, implantação do backend e verificação real do anúncio `MLB5006030777`.
