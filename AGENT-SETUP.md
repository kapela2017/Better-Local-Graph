# Better Local Graph — Conectar tu agente de IA al MCP

Better Local Graph incluye un **gateway MCP local multi-bóveda**. El agente conserva una sola URL y un solo token aunque abras varias bóvedas de Obsidian; el gateway descubre cuáles están activas y enruta cada llamada a la bóveda elegida.

---

## Requisitos

1. **Obsidian desktop** abierto (el MCP no funciona en móvil).
2. Plugin **Better Local Graph** instalado y activo.
3. **Node.js** disponible en el `PATH` del sistema para lanzar el gateway local. Si está instalado fuera del PATH, define `BLG_GATEWAY_NODE` con la ruta completa del ejecutable.
4. MCP habilitado en `data.json`:

```json
{
  "mcpEnabled": true,
  "mcpPort": 27125,
  "mcpToken": "un-token-por-boveda"
}
```

`mcpPort` es el puerto público del **gateway**. Los servidores internos de las bóvedas usan automáticamente el primer puerto libre posterior (`27126`, `27127`, …). No tienes que configurar esos puertos ni copiar los tokens internos.

---

## Forma rápida (recomendada)

1. Abre Obsidian con al menos una bóveda.
2. Abre la paleta de comandos (`Ctrl+P` / `Cmd+P`).
3. Ejecuta **"Better Local Graph: Copiar prompt de agente MCP"**.
4. Pega el prompt en tu agente. Contiene la URL y el token del gateway.
5. En el primer uso de una conversación, el agente mostrará **“Asimilando herramientas…”**, inicializará y listará las herramientas.

Si se abren o cierran bóvedas después, el agente debe llamar `blg_list_vaults` para refrescar el contexto. El gateway conserva la misma URL/token y responderá `vaultCount: 0` cuando no quede ninguna registrada.

---

## Datos del servidor

| Dato | Valor |
|---|---|
| URL pública | `http://127.0.0.1:27125/mcp` |
| Método | `POST` |
| Auth | `Authorization: Bearer <TOKEN_DEL_GATEWAY>` |
| Protocolo | MCP Streamable HTTP (JSON-RPC 2.0) |
| Puerto interno de bóvedas | Automático desde `27126` |

El token real se copia con el prompt. Los tokens internos por bóveda se intercambian solo entre plugin y gateway y no aparecen en `blg_list_vaults`.

---

## Herramientas disponibles

- `blg_list_vaults` — cuántas bóvedas están registradas, con `id`, nombre y ruta.
- `blg_get_current_view` — vista activa: local, tag, sewing o pinboard.
- `blg_get_active_note_relations` — nota activa y relaciones salientes.
- `blg_get_tag_graph` — grafo completo de un tag.
- `blg_get_note` — frontmatter, tags, links, costuras y contenido opcional.
- `blg_search_notes` — búsqueda por nombre.
- `blg_search_content` — búsqueda determinista en el contenido; `scope:"view"` limita a todos los nodos de la vista actual.
- `blg_list_tags` — tags y conteos.
- `blg_pin_board` — leer/manipular la pizarra (`get/open/close/pin/unpin/focus/fit`).
- `blg_sew` — coser padre → hijas.
- `blg_open_tag_view` / `blg_exit_tag_view` — abrir/cerrar la vista de tag.

Todas excepto `blg_list_vaults` aceptan `vault`:

```json
{
  "name": "blg_get_current_view",
  "arguments": {
    "vault": "vault_0123456789ab"
  }
}
```

Con una sola bóveda puede omitirse. Con varias es obligatorio usar el `id` o la ruta exacta devueltos por `blg_list_vaults`, para impedir escrituras en la bóveda equivocada.

---

## Prompt para pasar a tu agente

No copies un texto manual desactualizado: usa el comando **Copiar prompt de agente MCP**. Ese prompt se genera con el token actual del gateway e incluye:

- instrucciones de primer acceso (**Asimilando herramientas…**),
- listado completo de herramientas,
- flujo `blg_list_vaults` → selección con `vault`,
- uso de `blg_search_content` con `scope:"view"`,
- comportamiento al abrir y cerrar bóvedas.

---

## Configuración por cliente

### OpenCode

```json
{
  "mcpServers": {
    "better-local-graph": {
      "url": "http://127.0.0.1:27125/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN_DEL_GATEWAY>"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add --transport http blg http://127.0.0.1:27125/mcp \
  --header "Authorization: Bearer <TOKEN_DEL_GATEWAY>"
```

### Cursor u otro editor con soporte MCP

Usa los mismos datos:

```text
URL: http://127.0.0.1:27125/mcp
Headers: Authorization: Bearer <TOKEN_DEL_GATEWAY>
```

---

## Aviso WSL2

Si Obsidian corre en **Windows** y tu agente corre en **WSL2**, `127.0.0.1` dentro de WSL2 no apunta a Windows salvo que tengas `networkingMode=mirrored` en `.wslconfig`.

```ini
[wsl2]
networkingMode=mirrored
```

Reinicia WSL con `wsl --shutdown`. Alternativamente, usa la IP de Windows (`ipconfig`) en lugar de `127.0.0.1`.

---

## Seguridad

- El gateway y los servidores internos escuchan solo en `127.0.0.1`.
- No compartas `data.json`; contiene el token interno de esa bóveda.
- No subas `mcpToken` a Git. `.gitignore` excluye `data.json`.
- El token del gateway vive en el directorio temporal del usuario y nunca se escribe en las notas ni en el repositorio.
- Si sospechas que un token se filtró, cierra Obsidian, borra `mcpToken` de cada `data.json` y elimina `gateway-session.json` del directorio temporal; al reiniciar se generarán nuevos.
