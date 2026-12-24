# Guía para agentes

Proyecto: PWA + firmware ESP32 educativo (ver README.md). Idioma de UI y docs: español.

## Reglas de arquitectura
- El ESP32 NO sirve interfaces web; la PWA hace UI, flasheo (esptool-js) y control.
- Un solo firmware; la configuración vive en `/config.json` (LittleFS) y se actualiza por serie sin reflashear.
- Formulario, bloques y código compilan al MISMO `config.json`. Fuente de verdad: `docs/protocol-and-schema.md` y `packages/schema`. Si cambia el contrato, actualizar ambos y el firmware.
- Toda E/S serie pasa por `SerialTransport`; los tests usan `VirtualSerialTransport`.
- La conexión con la placa tiene un único dueño: `DeviceSession` (`apps/pwa/src/device`). No agregues timers, reintentos ni flags de conexión en `main.ts`; extendé la sesión o el catálogo `COMMANDS` (idempotencia) de `packages/schema`.
- Un fallo de comunicación se reproduce primero con `FaultyTransport` o una propiedad `fast-check` antes de corregirlo. Un cambio de protocolo empieza en `packages/schema/contract/protocol.json`.
- Seguridad: nunca escanear/forzar pines; validar pines con `checkPin` (6–11 prohibidos, 34–39 solo entrada).
- La lógica del firmware va en `firmware/esp32-base/lib/core` sin `Arduino.h`, para testearla en PC.

## Operaciones de GitHub
- Usa `gh` CLI para las operaciones de GitHub y la cuenta `hlavrencic` como identidad preferida.
- Antes de una operación que requiera autenticación, verifica la cuenta con `gh api user --jq .login`; si no es `hlavrencic`, cambia con `gh auth switch --hostname github.com --user hlavrencic`.
- Si `GITHUB_TOKEN` del entorno está configurado con otra cuenta, elimínalo solo del proceso actual antes de usar `gh` o hacer `git push` (PowerShell: `$env:GITHUB_TOKEN = $null`). No imprimas, copies ni guardes tokens en archivos.

## Azure CLI y Application Insights
- Antes de ejecutar cualquier comando de Azure CLI, verifica la identidad autenticada con `az account show --query user.name -o tsv`; solo continúa si devuelve exactamente `hlavrencic@outlook.com.ar`. Si no hay sesión o la cuenta no coincide, solicita al usuario iniciar sesión con `az login` usando esa cuenta y vuelve a verificar antes de continuar.
- Para investigar errores o telemetría de la PWA, puedes usar Azure CLI para consultar el recurso existente con `az monitor app-insights query`. Verifica también que la suscripción activa corresponda al recurso.
- Limita las consultas a un período corto y a los campos/resultados necesarios. Por ejemplo: `az monitor app-insights query --app <app-id-o-nombre> --resource-group <grupo> --analytics-query "exceptions | where timestamp > ago(1h) | project timestamp, type | take 50" --offset 1h --output table`.
- Usa estas consultas solo para lectura. Minimiza la exposición de datos personales o educativos; no publiques ni guardes resultados brutos en issues, commits o archivos.

## Verificación antes de terminar
`pnpm typecheck && pnpm lint && pnpm test:coverage && pnpm test:unit && pnpm test:fw:native` y, si tocaste la UI, `pnpm test:e2e`. Con placa conectada: `pnpm hw:test -- --port COMx`.
