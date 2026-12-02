# Lizzart Explorer

Nuvem privada de arquivos moderna, leve e segura — feita para rodar tanto em **Home-NAS** quanto em **servidores de empresas**.

Com o Lizzart Explorer, você organiza arquivos em **Workspaces** compartilhadas, visualiza mídias direto no navegador, cria links públicos com senha e mantém tudo sob seu controle (inclusive com backup automático e Docker tudo-em-um).

---

## O que você encontra no sistema

- **Workspaces Independentes**: os arquivos pertencem aos espaços de trabalho, não a um único usuário. Se uma conta for removida, **nenhum arquivo é perdido**. Cada pessoa pode ter papel de **Gestor**, **Editor** ou **Leitor** em cada workspace.
- **Transferências Resilientes e Auto-Retomáveis**: uploads e downloads de arquivos grandes são feitos em blocos (8 MB → 20 MB), verificados por SHA-256, sincronizados com `datasync()`, retomam automaticamente ao reconectar a rede e finalizam com transação atômica e proteção contra disco cheio.
- **Visualizador, Mídias & Editor Integrados**: filtros rápidos de **Fotos**, **Vídeos** e **Áudios**, thumbnails e avatares otimizados (WebP/JPEG leve), player de vídeo/áudio, leitura de PDFs/textos/Markdown e recorte de imagens PNG sem perda de qualidade.
- **Extras & Apps Integrados**: barra lateral direita retrátil (**Extras**) com aplicativo de **Anotações** em Markdown ao vivo e gerenciamento de instâncias **Minecraft**, além do Painel Admin e Plugins.
- **Compartilhamento Flexível**: compartilhe com usuários da equipe (`@usuário`) ou gere links públicos com senha, data de expiração e limite de downloads.
- **Funciona bem no PC e no Celular**: interface responsiva com seleção múltipla, drag-and-drop compacto, modais customizados e barra de armazenamento fixa no rodapé.
- **Segurança Completa**: senhas protegidas (Argon2id), JWT Ed25519 com rotação de refresh token, autenticação em 2 fatores (2FA TOTP), sessões gerenciáveis no perfil e registro de auditoria.
- **Painel Admin & Manutenção**: gerencie usuários, workspaces, backups automáticos do banco, limpeza automática de arquivos órfãos (GC), verificação de integridade do disco e 4 perfis de desempenho.
- **Fácil de Instalar & CI/CD**: tudo empacotado em um único container Docker (Nginx + MariaDB + Bun + FFmpeg) com publicação automática no GitHub Packages (`ghcr.io`) na branch `main`.

---

## Começando em 2 Minutos

### Opção 1: Via Docker (Recomendado)

```bash
# Subir usando Docker Compose
make docker-up

# Ou construir e exportar a imagem pronta (.tar.gz)
make deploy
```

Se você já recebeu o arquivo exportado (`lizzart-explorer-allinone.tar.gz`):

```bash
docker load -i dist/lizzart-explorer-allinone.tar.gz
docker run -d \
  --name lizzart-explorer \
  -p 3000:3000 \
  -v lizzart_data:/data \
  --restart unless-stopped \
  lizzart-explorer:latest
```

### Opção 2: Rodar localmente (Desenvolvimento ou Release)

```bash
make install
cp .env.example .env
make dev       # Modo desenvolvimento (http://localhost:5173)
# ou
bun run release # Build otimizado + servidor de produção (http://localhost:3000)
```

Depois de iniciar, abra **`http://localhost:3000`** (Docker) ou **`http://localhost:5173`** (Desenvolvimento).
Na primeira vez, o sistema abrirá a tela **`/setup`** para você criar a conta do Administrador.

---

## Documentação

A documentação está dividida por objetivo para facilitar a leitura:

### Para aprender e usar o sistema
- **[Guia do Usuário](docs/GUIA-DO-USUARIO.md)** — passo a passo simples para usar workspaces, enviar/baixar arquivos, compartilhar, configurar perfil e 2FA.

### Para instalar e administrar
- **[Guia de Instalação](docs/INSTALACAO.md)** — como importar a imagem Docker, configurar HTTPS e atualizar sem perder dados.
- **[Administração, Desempenho & Backups](docs/ADMINISTRACAO-E-OPERACAO.md)** — como usar o Painel Admin, escolher o perfil de desempenho ideal e restaurar backups.

### Referência técnica (para desenvolvedores)
- **[Arquitetura & Banco de Dados](docs/ARQUITETURA.md)** — estrutura do código, pastas em disco e tabelas do MariaDB.
- **[Segurança & Criptografia](docs/SEGURANCA.md)** — detalhes de JWT Ed25519, rotação de tokens, Argon2id, AES-256-GCM e CSRF.
- **[Workspaces, Arquivos & Transferências (Detalhes Técnicos)](docs/WORKSPACES-E-ARQUIVOS.md)** — regras internas de blocos adaptativos (8 MB → 20 MB) e persistência.
