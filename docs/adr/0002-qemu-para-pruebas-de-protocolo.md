# ADR 0002: Emular el firmware para probar el protocolo PWA–ESP32

- **Estado:** Aceptado
- **Fecha:** 2026-11-09

## Contexto

Las pruebas nativas verifican la lógica del firmware y `VirtualDevice` verifica la conducta de comandos de la PWA, pero ninguna por sí sola ejercita el transporte real de la PWA contra el firmware compilado. Las pruebas físicas no son apropiadas para cada cambio ni para cada pull request.

Se necesita una prueba local y de CI que compruebe el arranque y el protocolo sin depender de una placa ni de un servicio externo. QEMU de Espressif puede ejecutar el firmware `esp32dev` y exponer su UART por TCP, aunque no emula adecuadamente todas las capacidades y periféricos de la placa.

## Decisión

Usar QEMU de Espressif como smoke test de integración: el firmware compilado se ejecuta en QEMU y el test entrega `ping` y `get_status` a través de `sendCommand` de la PWA y una implementación TCP de `DeviceTransport`. El test espera el evento de arranque del firmware antes de enviar comandos.

La cobertura de todos los comandos se mantiene distribuida entre Vitest con `VirtualDevice` y PlatformIO `native` con el core del firmware; QEMU no pretende simular periféricos, Wi-Fi ni almacenamiento. El workflow se ejecuta en pull requests y en `main`; su resultado es visible, sin cambiar la configuración de checks obligatorios de protección de ramas.

## Consecuencias

- `pnpm test:fw:qemu` compila `esp32dev` y ejecuta el test de integración. Se requiere una distribución local de QEMU de Espressif configurada mediante `QEMU_ESP32_BINARY`; `QEMU_ESP32_DATA_DIR` permite indicar por separado los archivos ROM.
- CI descarga una versión fijada de QEMU y verifica su SHA-256 antes de ejecutarla.
- El firmware en QEMU no monta LittleFS y reporta `storageReady:false` y `safeMode:true`. El test informa esos valores; no los interpreta como prueba de persistencia ni como fallo de arranque.
- Esta integración no valida Wi-Fi, GPIO, temporización de periféricos ni seguridad eléctrica. Esas capacidades requieren pruebas de lógica, E2E o hardware-in-the-loop según corresponda.
- Si una actualización de QEMU impide ejecutar el firmware de forma fiable, se debe revisar esta decisión antes de reemplazar el test por mocks o por otro servicio.
