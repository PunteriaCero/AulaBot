# AulaBot

Plataforma educativa de robótica con ESP32 para alumnos de 8–14 años: una PWA guía el cableado de periféricos, permite probarlos y controlarlos en vivo, y graba automatizaciones (formulario / bloques / código) en el ESP32 como un `config.json` que un firmware único interpreta. Alternativa de bajo costo a LEGO Education.

Contrato de datos y protocolo: [docs/protocol-and-schema.md](docs/protocol-and-schema.md). Cómo probar: [docs/testing-esp32.md](docs/testing-esp32.md).

## Estructura

```
apps/pwa/               PWA (Vite + TS): transporte serie, flasheo (esptool-js), UI
packages/schema/        Esquema config.json (zod) + reglas de pines, compartido
firmware/esp32-base/    Firmware PlatformIO (lib/core = lógica pura testeable en PC)
scripts/                Runner de hardware por serie (hw-serial-test.mjs)
scenarios/              Escenarios Wokwi (simulación)
docs/                   Contrato y guías
```

## Requisitos (Windows)

Node ≥ 20, pnpm, Python 3.12 (`pip install platformio esptool`), MinGW-w64 g++ (`winget install BrechtSanders.WinLibs.POSIX.UCRT`), `wokwi-cli` (opcional). Luego:

```
pnpm install
pnpm --filter @aulabot/pwa exec playwright install chromium
```

## Comandos

| Comando | Qué hace |
|---|---|
| `pnpm dev` | PWA en modo desarrollo |
| `pnpm typecheck` | TypeScript en todos los paquetes |
| `pnpm test:unit` | Vitest (schema + PWA) |
| `pnpm test:e2e` | Playwright (build + preview + Chromium) |
| `pnpm test:fw:native` | Tests C++ de la lógica del firmware en el PC |
| `pnpm fw:build` / `pnpm fw:upload` | Compilar / flashear ESP32 |
| `pnpm hw:ports` | Listar puertos serie |
| `pnpm hw:test -- --port COM5` | Pruebas contra un ESP32 real (reporte JSON) |
| `pnpm hw:test:mock` | Mismo runner contra un dispositivo simulado |
| `pnpm sim:test` | Simulación Wokwi (requiere `WOKWI_CLI_TOKEN`) |

> Si PowerShell no encuentra `pio`/`python` tras instalarlos, reabrir la terminal.
