# Controle Financeiro - Modo Local com Banco em Tempo Real

Este projeto contém uma versão frontend (HTML/CSS/JS) e um servidor Node.js simples que persiste transações em um banco SQLite e fornece atualizações em tempo real via Socket.IO.

O que foi adicionado
- `server.js` - servidor Express + Socket.IO + SQLite (arquivo `data.db`).
- `package.json` - dependências e script `npm start`.
- Frontend atualizado para se conectar ao servidor e receber eventos em tempo real.

Como usar (local)
1. Instale o Node.js (>= 16) se ainda não tiver.
2. No diretório do projeto, instale dependências:

   npm install

3. Inicie o servidor:

   npm start

4. Abra no navegador a URL:

   http://localhost:3000

   (Abra pelo endereço HTTP — abrir o arquivo `index.html` com `file://` não permitirá a comunicação em tempo real.)

O servidor fornece as rotas REST:
- GET /api/transacoes — retorna todas as transações persistidas
- POST /api/transacao — salva uma transação e notifica todos os clientes via websocket
- POST /api/nota — rota compatível com o frontend (recebe payload do QR)

Observações e próximas melhorias
- O servidor salva os dados em `data.db` no mesmo diretório.
- Para ambiente de produção recomendamos adicionar autenticação, validação mais forte e um backup/rota de exportação dos dados.
- Também é possível trocar SQLite por outro SGBD (Postgres, MySQL) para maior escalabilidade.

Se quiser, eu posso:
- Adicionar endpoints para filtragem/consulta por período (ex: /api/transacoes?from=...&to=...)
- Implementar paginação e índices no banco
- Adicionar testes automatizados para as funções de cálculo

