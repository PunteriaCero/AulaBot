# Contrato PWA ↔ ESP32

Fuente de verdad para el esquema `config.json` y el protocolo por línea (Serial/WLAN).
Los tipos TypeScript equivalentes viven en `packages/schema`.

> **Estado:** implementado el subconjunto del MVP: `ping`, `get_status`, `get_runtime_state`, `set_config`, `get_config`, `get_config_hash`, `read_sensor`, `test_actuator`, `safe_mode` y `format_storage` explícito. La acción `toggle_led`, triggers booleanos y la consulta de estado en vivo son aditivos y conservan `schemaVersion: "1.0"`. El firmware actual admite un botón, un LED y una regla de botón-presionado → alternar LED; los demás periféricos y `stream_sensors` todavía no se ejecutan.

## Transporte

- Una línea = un mensaje JSON UTF-8 terminado en `\n`. Baudrate USB: `115200`.
- La PWA envía **comandos** (`{"cmd": ...}`); el ESP32 responde con una línea `{"ok":true|false, ...}`.
- El ESP32 puede emitir **eventos** espontáneos (`{"event": ...}`), p. ej. lecturas en streaming.
- Líneas que no empiezan con `{` son logs de arranque del ESP32 y deben ignorarse.
- El JSON de una configuración se serializa de forma compacta en UTF-8. `configHash` es SHA-256 de los bytes exactos persistidos en `/config.json`; firmware y PWA deben calcularlo sobre los mismos bytes.

## Comandos

| cmd | Parámetros | Respuesta |
|---|---|---|
| `ping` | – | `{"ok":true,"pong":true}` |
| `get_status` | – | `{"ok":true,"fw":"0.0.2","schemaVersion":"1.0","chipFamily":"ESP32-S3",...}`; `chipFamily` indica el target del firmware (`ESP32`, `ESP32-S2`, `ESP32-S3`, `ESP32-C3` o `ESP32-C6`) |
| `get_runtime_state` | – | `{"ok":true,"buttonPressed":bool,"ledOn":bool}`; requiere una configuración cargada |
| `set_config` | `config` (objeto completo) | valida, escribe `/config.tmp` y reemplaza `/config.json` atómicamente; deja las automatizaciones pausadas hasta una acción explícita de inicio. Responde `{"ok":true,"configHash":"<sha256>"}` o `{"ok":false,"error":"<código>","detail":"..."}` |
| `get_config` | – | `{"ok":true,"config":{...}}` |
| `get_config_hash` | – | `{"ok":true,"configLoaded":true,"configHash":"<sha256>"}`; si no hay configuración, `configLoaded:false` y `configHash:null`. No devuelve el contenido de la configuración. |
| `test_actuator` | `id`, `value` | `{"ok":true}` |
| `read_sensor` | `id` | `{"ok":true,"id":"...","value":bool}` para el botón del MVP |
| `stream_sensors` | `enabled`, `periodMs` | `{"ok":true}` + eventos `{"event":"sensors","values":{id:n}}` |
| `safe_mode` | `enabled` | `true` pausa y `false` inicia/reanuda las automatizaciones cargadas |
| `format_storage` | `confirm:true` | formatea LittleFS solo cuando no se pudo montar; rechaza si ya está disponible o hay una configuración cargada |

Códigos de error: `bad_json`, `unknown_cmd`, `invalid_config`, `unknown_id`, `pin_not_allowed`, `not_implemented`, `storage_error`, `format_not_required` y `line_too_large`.

`get_config_hash` permite comparar el proyecto local con la configuración activa sin leerla desde el ESP32. El valor se calcula con SHA-256 sobre los bytes UTF-8 compactos de `/config.json`; `set_config` devuelve la misma huella tras una escritura correcta. Si no está cargada una configuración, el hash es `null`.

`get_config` devuelve la configuración persistida completa como `{"ok":true,"config":{...}}` y no modifica el dispositivo. La PWA lo consulta desde el detalle del dispositivo cuando existe una configuración cargada y también al descargarla explícitamente desde **Mis proyectos** cuando no coincide con ningún proyecto local. La descarga valida la configuración y crea un proyecto local nuevo sin sobrescribir otros. El detalle muestra todos los valores, incluidas las credenciales Wi-Fi; el historial de comunicación de la PWA redacta `device.wifi.password` en pantalla y exportaciones.

El envío de `set_config` no inicia la automatización. La PWA requiere una acción explícita para enviar y otra para iniciar (`safe_mode: false`). Una vez iniciadas, las automatizaciones continúan en el ESP32 aunque se desconecte el USB. Al reiniciar, el firmware reanuda las automatizaciones habilitadas de la última configuración válida.

**Persistencia y ejecución:** el firmware monta LittleFS sin formatearlo automáticamente. Si no puede montarlo, informa `storageReady:false`; la PWA ofrece `format_storage` tras una confirmación explícita que advierte de la pérdida de datos inaccesibles. `set_config` valida el caso MVP, escribe `/config.tmp`, conserva temporalmente `/config.bak` y reemplaza `/config.json`; ante fallo, responde `storage_error` y no cambia el estado en memoria. Al arrancar, intenta recuperar un reemplazo interrumpido, valida la configuración y reanuda las automatizaciones habilitadas. La escritura no depende de que USB siga conectado.

`set_config` deja el dispositivo pausado. `safe_mode` con `enabled:true` apaga el LED y pausa; `enabled:false` permite ejecutar la regla. `test_actuator` asigna directamente `value` al LED configurado y no tiene autoapagado temporizado. El botón tiene antirrebote configurable entre 1 y 1000 ms (50 ms en el asistente). `get_runtime_state` informa la lectura estable del botón y el estado lógico del LED que controla el firmware; la PWA consulta este comando mientras está sincronizada y conectada. Los errores de validación devuelven un código, no una confirmación con forma de éxito. `stream_sensors` y periféricos distintos de botón/LED responden `not_implemented`.

El flasher web detecta la familia del chip antes de escribir y selecciona su bundle de firmware. Escribe solamente bootloader, tabla de particiones, `boot_app0` e imagen de aplicación en sus direcciones conocidas; `eraseAll:false` preserva LittleFS. La PWA verifica el hash SHA-256 de cada artefacto antes de escribir y solicita confirmación explícita. No actualiza `config.json` ni inicia la automatización tras flashear.

El `chipFamily` se compila en cada target del firmware y se informa en `get_status`; la configuración persistida no incluye el perfil de placa. El perfil seleccionado se guarda como metadato del proyecto en la PWA.

## `config.json` (schemaVersion 1.0)

```json
{
  "schemaVersion": "1.0",
  "device": { "name": "boton-led", "wifi": { "enabled": false, "ssid": "", "password": "" } },
  "peripherals": [
    { "id": "boton", "name": "Botón", "type": "button", "role": "sensor",
      "pins": { "signal": 26 }, "config": { "activeLow": true, "internalPullup": true, "debounceMs": 50 } },
    { "id": "luz", "name": "LED", "type": "led", "role": "actuator",
      "pins": { "signal": 25 }, "config": { "activeLow": false, "pwm": false } }
  ],
  "automations": [
    { "id": "alternar_led", "name": "Botón alterna el LED", "enabled": true, "authoringMode": "form",
      "trigger": { "kind": "reading_changed", "sourceId": "boton", "op": "eq", "value": true },
      "conditions": [],
      "actions": [{ "type": "toggle_led", "targetId": "luz" }],
      "cooldownMs": 0 }
  ]
}
```

En `reading_changed`, `value` puede ser numérico o booleano; para botones se usa booleano (`true` al presionar). El esquema TypeScript valida referencias, roles, conflictos y pines. El firmware valida el subconjunto que ejecuta y devuelve `not_implemented` para periféricos o reglas fuera del MVP.

- `peripherals[].type` (MVP): `led`, `button`, `servo`, `ultrasonic`, `dht`, `buzzer`, `i2c_display`.
- `role`: `sensor` | `actuator`. `id` es estable; `name` es lo que ve el alumno.
- `authoringMode`: `form` | `blocks` | `code` (solo indica con qué editor reabrir la regla).
- Operadores: `lt`, `lte`, `gt`, `gte`, `eq`, `neq`. Triggers: `reading_changed` (valor numérico o booleano) y `every_ms`.
- Acciones: `set_led`, `toggle_led`, `set_servo`, `set_buzzer`, `delay` (no bloqueante en el firmware).
- `toggle_led` es una acción aditiva para el MVP; recibe `targetId` y solo admite un periférico `led` con rol `actuator`. No incrementa la versión del esquema.
- Para el botón de la actividad MVP, `activeLow:true`, `internalPullup:true` y `debounceMs:50` describen el cableado y la lectura esperados. El tablero sugiere GPIO26 para el botón y GPIO25 para el LED; pueden cambiarse conectando el terminal SIG a otro GPIO válido.

## Reglas de pines por familia

Las placas disponibles se representan por perfiles concretos en `packages/schema`. El diagrama muestra los headers en orden físico y la validación solo admite GPIO expuestos por el perfil activo.

| Familia | Restricciones |
|---|---|
| ESP32 | GPIO 6–11 prohibidos (flash SPI); GPIO 34–39 solo entrada; GPIO 0, 2, 5, 12 y 15 son strapping. |
| ESP32-S2 | GPIO 26 reservado por PSRAM; GPIO 46 solo entrada; GPIO 0 y 45 son strapping. |
| ESP32-S3 | GPIO 35–37 reservados por PSRAM octal; GPIO 46 solo entrada; GPIO 0, 45 y 46 son strapping. |
| ESP32-C3 | GPIO 2, 8 y 9 son strapping. |
| ESP32-C6 | GPIO 4, 5, 8, 9 y 15 son strapping. |

Los pines de strapping se advierten para evitar conflictos durante el arranque, pero no se bloquean automáticamente. El generador y el firmware rechazan pines no expuestos, reservados o incompatibles con entrada/salida.

## Límites

Hasta 20 periféricos y 30 automatizaciones; `config.json` ≤ 16 KB.
