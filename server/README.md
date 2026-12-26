# Aedo Server

Convierte texto en voz con tu propia tarjeta gráfica y se lo envía a la aplicación Aedo.

```sh
aedo-server setup     # instala el motor adecuado y muestra un QR para enlazar el móvil
aedo-server pair      # otro código, para otro dispositivo
aedo-server share     # escuchar fuera de casa
aedo-server doctor    # busca problemas
```

La guía completa está en [docs/servidor.md](../docs/servidor.md).

## Desarrollo

```sh
uv sync
uv run pytest
uv run ruff check
```
