# Fila de emissão e envio

A seção **Emissão de NF-e** usa o prazo máximo de despacho `expected_date` de `/shipments/{id}/sla` do Mercado Livre. O antigo `lead_time.estimated_handling_limit.date` foi descontinuado em 2025. O dia é apresentado no fuso `America/Sao_Paulo`. Os próximos sete dias começam em **Hoje**. Há visões separadas para atrasados, prazos desconhecidos, datas posteriores e envios concluídos.

Os números nas abas contam **pedidos**, enquanto o Mercado Livre agrupa envios/pacotes e também mostra categorias operacionais como NF-e pendente e etiqueta. Um envio concluído é classificado como **Enviados** mesmo quando o Mercado Livre deixa de fornecer prazo. A fila inclui vendas pagas recebidas pela integração que ainda não viraram pedidos do ERP por pendências de vínculo de produto ou estoque. Elas recebem prazo pelo mesmo SLA e aparecem nos dias correspondentes, com a indicação **Pendente de integração**. A emissão consulta novamente o pedido no Mercado Livre e exige que ele continue pago; o estoque do ERP continua pendente até a integração ser resolvida.

O ERP consulta e armazena o prazo e o estado do envio, com atualização periódica. Um prazo indisponível fica visível em **Sem prazo** e não é substituído pela data da venda ou pela previsão de entrega. O estado da NF-e das 50 vendas exibidas é consultado automaticamente ao abrir a página e a cada minuto. **Não emitida** significa que o Mercado Livre respondeu sem nota para o pedido; falhas de consulta são apresentadas como erro.

A seleção fica limitada a 50 pedidos da página atual. A emissão mantém as regras existentes de conta única e carrinho completo. Etiquetas só podem ser baixadas quando o envio aparece como `ready_to_print`; vendas em `buffered` aguardam liberação. XML e DANFE continuam disponíveis para notas autorizadas. A impressão dos resumos dos pedidos será uma etapa posterior.

O filtro **Situação da etiqueta** mostra os estados recebidos do Mercado Livre em linguagem de operação: pronta para imprimir, aguardando liberação, aguardando NF-e, impressa, em separação, enviada, outro estado e a verificar. Ele atua no dia escolhido e na busca atual; não altera o estado no marketplace.

O cache privado `ml_private.fiscal_agenda` reduz consultas repetidas ao Mercado Livre. Prazos ativos ou desconhecidos são revistos a cada 15 minutos, e envios concluídos ou prazos antigos a cada 24 horas. A primeira abertura pode demorar mais enquanto os pedidos existentes são verificados. A fila do ERP é atualizada a cada cinco minutos; vendas novas são incluídas automaticamente.
