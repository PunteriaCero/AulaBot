# Cómo probar el ESP32 (herramientas investigadas)

De menor a mayor fidelidad. Para iterar rápido, empezar por el nivel 1 y subir solo cuando haga falta.

| # | Nivel | Herramienta | Qué valida | Necesita placa | Estado en el repo |
|---|---|---|---|---|---|
| 1 | Lógica pura en el PC | PlatformIO `native` + Unity (g++) | Protocolo, RuleEngine, ActionRunner, validación de config | No | ✅ `pnpm test:fw:native` |
| 2 | Compilación | PlatformIO (ESP32, S2, S3, C3 y C6) | Que el firmware real compile para todas las familias soportadas | No | ✅ `pnpm fw:build` |
| 3 | Simulación del firmware real | [Wokwi](https://docs.wokwi.com/wokwi-ci/getting-started) (`wokwi-cli`, `diagram.json`, `wokwi.toml`, escenarios YAML con `wait-serial`/`write-serial`) | Firmware compilado + LED/botón/servo/HC-SR04 virtuales + serie | No (token gratuito) | ⚙️ Configurado, falta `WOKWI_CLI_TOKEN` |
| 4 | Emulación sin periféricos | QEMU de Espressif (`qemu-system-xtensa`), `pytest-embedded` | Arranque, serie, FS; sin hardware analógico | No | ➖ No instalado (complejo en Windows; alternativa a Wokwi) |
| 5 | Hardware-in-the-loop | `scripts/hw-serial-test.mjs` (Node + `serialport`) | Protocolo real por USB, reporte JSON PASS/FAIL | Sí | ✅ `pnpm hw:ports`, `pnpm hw:test -- --port COMx` |
| 6 | Flasheo | `esptool` (CLI, Python) / `esptool-js` (navegador) | Cargar firmware y verificar integridad/progreso | Sí | ✅ PWA empaqueta imágenes offline con `pnpm fw:bundle`; falta validar flasheo en placa |
| 7 | PWA unitario | Vitest | Traductores, validación, transporte | No | ✅ `pnpm test:unit` |
| 8 | PWA E2E | Playwright (Chromium) + `VirtualSerialTransport` (solo tests) | Flujos de UI, desconexión, offline y protocolo sin placa física | No | ✅ `pnpm test:e2e` |

## Notas

- **Web Serial no se automatiza**: el diálogo `requestPort()` es nativo. La PWA no incluye simulador de usuario; para automatizar los flujos, los tests inyectan `VirtualSerialTransport` (`window.__aulabot`) como infraestructura interna.
- **Wi-Fi local**: unit tests y E2E verifican el transporte, firma y flujo de UI con respuestas simuladas. La validación HIL requiere una placa configurada por USB, un navegador Chromium compatible, permiso de red local y ambos equipos en la misma red; no se escanea la LAN.
- **Flasher web**: `pnpm fw:bundle` compila el firmware, valida que cada imagen quepa en su partición de aplicación y copia bootloader, tabla de particiones, `boot_app0` e imagen de aplicación a los recursos públicos de la PWA. `pnpm fw:check-size` repite la verificación para las cinco familias y es un paso obligatorio del pipeline de Pages. El flasher usa `eraseAll:false` y no escribe en LittleFS. ESP32 clásico, C3 y C6 usan `partitions/aulabot-4mb.csv`; en ESP32 clásico, la partición `factory` ampliada reemplaza app0/app1 y conserva el offset y tamaño de NVS, otadata, LittleFS/spiffs y coredump.
- **Wokwi**: crear token en <https://wokwi.com/dashboard/ci>, exportar `WOKWI_CLI_TOKEN`, agregar `%USERPROFILE%\.wokwi\bin` al PATH, compilar (`pnpm fw:build`) y correr `pnpm sim:test`.
- **Hardware real**: ESP32 clásico (DevKit WROOM). En Windows aparece como `COMx` con driver CP210x/CH340; no hay ninguna placa conectada. La configuración inicial Wi-Fi y el flasheo se validan por USB; el control normal por Wi-Fi requiere prueba HIL adicional.
- **Seguridad eléctrica**: los tests HIL solo usan `ping`/`get_status` y, más adelante, `test_actuator` sobre pines declarados; nunca escanean pines.
