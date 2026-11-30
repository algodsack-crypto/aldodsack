# Aviso de atualização na barra lateral

O aviso de atualização opcional deve aparecer no rodapé da barra lateral, imediatamente abaixo do botão **Sair**, sem ocupar a faixa superior do aplicativo. Ele deve mostrar a versão disponível, ações de baixar/adiar e, durante o download, a porcentagem visível. Atualizações obrigatórias continuam usando o diálogo bloqueante existente. A alteração não modifica validação de assinatura, canais, adiamento, instalação ou reinicialização.

Foi escolhida a composição pelo `AppShell`, passando o atualizador como conteúdo do rodapé da barra lateral. Posicionamento apenas por CSS foi descartado porque sobreporia a navegação e seria frágil em janelas estreitas; duplicar o componente foi descartado porque iniciaria duas verificações e dois downloads.
