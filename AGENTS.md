# Guía para agentes

Proyecto: PWA + firmware ESP32 educativo (ver README.md). Idioma de UI y docs: español.

## Reglas de arquitectura
- El ESP32 NO sirve interfaces web; la PWA hace UI, flasheo (esptool-js) y control.
- Un solo firmware; la configuración vive en `/config.json` (LittleFS) y se actualiza por serie sin reflashear.
- Formulario, bloques y código compilan al MISMO `config.json`. Fuente de verdad: `docs/protocol-and-schema.md` y `packages/schema`. Si cambia el contrato, actualizar ambos y el firmware.
- Toda E/S serie pasa por `SerialTransport`; los tests usan `VirtualSerialTransport`.
- Seguridad: nunca escanear/forzar pines; validar pines con `checkPin` (6–11 prohibidos, 34–39 solo entrada).
- La lógica del firmware va en `firmware/esp32-base/lib/core` sin `Arduino.h`, para testearla en PC.

## Verificación antes de terminar
`pnpm typecheck && pnpm test:unit && pnpm test:fw:native` y, si tocaste la UI, `pnpm test:e2e`. Con placa conectada: `pnpm hw:test -- --port COMx`.
