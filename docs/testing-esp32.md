# Cómo probar la PWA y el ESP32

Las pruebas combinan capas: lógica y comandos en PC, compilación del firmware real y un smoke test PWA→firmware emulado. Dejan la placa física para las comprobaciones eléctricas y de periféricos.

| # | Nivel | Herramienta | Qué valida | Necesita placa | Estado en el repo |
|---|---|---|---|---|---|
| 1 | Lógica del firmware en PC | PlatformIO `native` + Unity (g++) | Respuestas y efectos de comandos, protocolo, automatizaciones y validación de configuración | No | ✅ `pnpm test:fw:native` |
| 2 | Compilación | PlatformIO (ESP32, S2, S3, C3 y C6) | Que el firmware compile para todas las familias soportadas | No | ✅ `pnpm fw:build` |
| 3 | Comandos PWA simulados | Vitest + `VirtualDevice` | Respuestas y efectos de comandos en el modelo de dispositivo de la PWA | No | ✅ `pnpm test:unit` |
| 3b | Contrato compartido | `packages/schema/contract/protocol.json` en Vitest y Unity `native` | Que firmware, `VirtualDevice` y catálogo TypeScript respondan igual a los mismos casos | No | ✅ `pnpm test:unit`, `pnpm test:fw:native` |
| 3c | Robustez del canal | Vitest + `fast-check` + `FaultyTransport` | Correlación de respuestas y reintentos bajo pérdidas, corrupción, duplicados, latencia y reinicios aleatorios | No | ✅ `pnpm test:unit` |
| 4 | Firmware emulado | QEMU de Espressif + Vitest | Imagen real `esp32dev`, UART, evento `boot` y recorrido de `sendCommand` de la PWA con `ping` y `get_status` | No | ✅ `pnpm test:fw:qemu` |
| 5 | PWA E2E | Playwright (Chromium) + `VirtualSerialTransport` | Flujos de UI, desconexión, uso offline y protocolo sin placa física | No | ✅ `pnpm test:e2e` |
| 6 | Hardware-in-the-loop | `scripts/hw-serial-test.mjs` (Node + `serialport`) | Protocolo real por USB, reporte JSON PASS/FAIL | Sí | ✅ `pnpm hw:ports`, `pnpm hw:test -- --port COMx` |
| 7 | Flasheo | `esptool` (CLI, Python) / `esptool-js` (navegador) | Cargar firmware y verificar integridad/progreso | Sí | ✅ PWA empaqueta imágenes offline con `pnpm fw:bundle`; falta validar flasheo en placa |

## Notas

- **Inyección de fallos**: `apps/pwa/src/transport/testing/FaultyTransport.ts` envuelve cualquier transporte (virtual o QEMU) para perder, corromper, duplicar o demorar líneas e inyectar eventos como `{"event":"boot"}`. Antes de parchear un fallo de comunicación, reproducilo con este decorador o con una propiedad de `fast-check` en `DeviceChannel.test.ts`.
- **Contrato**: un cambio de protocolo se hace primero en `packages/schema/contract/protocol.json`; las suites de firmware y PWA fallan hasta que ambas implementaciones coinciden. `VirtualDevice` todavía completa la búsqueda Wi-Fi al instante, a diferencia del firmware; por eso ese caso no está en el contrato.
- **Cobertura de comandos**: cada comando documentado tiene pruebas de respuestas y efectos relevantes en `VirtualDevice` y en las pruebas nativas del core. QEMU agrega el recorrido vivo de `ping` y `get_status`; no reemplaza esa cobertura por comando.
- **QEMU local**: instalar una distribución de QEMU de Espressif que incluya `qemu-system-xtensa` y los datos ROM. Definir `QEMU_ESP32_BINARY` con la ruta al ejecutable; `QEMU_ESP32_DATA_DIR` es opcional si la carpeta `share/qemu` no está junto al ejecutable en la estructura habitual. Luego ejecutar `pnpm test:fw:qemu`, que compila `esp32dev`, genera la imagen flash de prueba y corre el smoke test. La versión usada por CI es `esp-develop-9.2.2-20261109`; CI valida el SHA-256 del archivo descargado antes de extraerlo.
- **Límites de QEMU**: emula el firmware real y el intercambio serie, no la placa completa. No se validan Wi-Fi, periféricos ni efectos eléctricos. En esta configuración QEMU no monta LittleFS: el firmware informa `storageReady:false` y `safeMode:true`; ese estado se reporta y no se presenta como una prueba de almacenamiento.
- **Web Serial no se automatiza**: el diálogo `requestPort()` es nativo. La PWA no incluye simulador de usuario; para automatizar los flujos, los tests inyectan `VirtualSerialTransport` (`window.__aulabot`) como infraestructura interna.
- **Wi-Fi local**: unit tests y E2E verifican el transporte, firma y flujo de UI con respuestas simuladas. La validación HIL requiere una placa configurada por USB, un navegador Chromium compatible, permiso de red local y ambos equipos en la misma red; no se escanea la LAN.
- **Flasher web**: `pnpm fw:bundle` compila el firmware, valida que cada imagen quepa en su partición de aplicación y copia bootloader, tabla de particiones, `boot_app0` e imagen de aplicación a los recursos públicos de la PWA. `pnpm fw:check-size` repite la verificación para las cinco familias y es un paso obligatorio del pipeline de Pages. El flasher usa `eraseAll:false` y no escribe en LittleFS. ESP32 clásico, C3 y C6 usan `partitions/aulabot-4mb.csv`; en ESP32 clásico, la partición `factory` ampliada reemplaza app0/app1 y conserva el offset y tamaño de NVS, otadata, LittleFS/spiffs y coredump.
- **Hardware real**: ESP32 clásico (DevKit WROOM). En Windows aparece como `COMx` con driver CP210x/CH340; no hay ninguna placa conectada. La configuración inicial Wi-Fi y el flasheo se validan por USB; el control normal por Wi-Fi requiere prueba HIL adicional.
- **Seguridad eléctrica**: los tests HIL solo usan `ping`/`get_status` y, más adelante, `test_actuator` sobre pines declarados; nunca escanean pines.
