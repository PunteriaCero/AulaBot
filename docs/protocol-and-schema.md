# Contrato PWA ↔ ESP32

Fuente de verdad para el esquema `config.json` y el protocolo por línea (Serial/WLAN).
Los tipos TypeScript equivalentes viven en `packages/schema`.

> **Estado:** este documento define el contrato objetivo. Hoy el firmware implementa solamente `ping` y `get_status`; los demás comandos y la acción `toggle_led` están pendientes. La implementación debe mantener `schemaVersion: "1.0"` para estas ampliaciones aditivas.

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
| `get_status` | – | `{"ok":true,"fw":"0.0.1","schemaVersion":"1.0","configLoaded":bool,"safeMode":bool,"uptimeMs":n}` |
| `set_config` | `config` (objeto completo) | valida, escribe `/config.tmp` y reemplaza `/config.json` atómicamente; deja las automatizaciones pausadas hasta una acción explícita de inicio. Responde `{"ok":true,"configHash":"<sha256>"}` o `{"ok":false,"error":"<código>","detail":"..."}` |
| `get_config` | – | `{"ok":true,"config":{...}}` |
| `get_config_hash` | – | `{"ok":true,"configLoaded":true,"configHash":"<sha256>"}`; si no hay configuración, `configLoaded:false` y `configHash:null`. No devuelve el contenido de la configuración. |
| `test_actuator` | `id`, `value` | `{"ok":true}` |
| `read_sensor` | `id` | `{"ok":true,"id":"...","value":n}` |
| `stream_sensors` | `enabled`, `periodMs` | `{"ok":true}` + eventos `{"event":"sensors","values":{id:n}}` |
| `safe_mode` | `enabled` | `true` pausa y `false` inicia/reanuda las automatizaciones cargadas |

Códigos de error: `bad_json`, `unknown_cmd`, `invalid_config`, `unknown_id`, `pin_not_allowed`, `not_implemented`.

`get_config_hash` permite comparar el proyecto local con la configuración activa sin leerla desde el ESP32. El valor se calcula con SHA-256 sobre los bytes UTF-8 compactos de `/config.json`; `set_config` devuelve la misma huella tras una escritura correcta. Si no está cargada una configuración, el hash es `null`.

El envío de `set_config` no inicia la automatización. La PWA requiere una acción explícita para enviar y otra para iniciar (`safe_mode: false`). Una vez iniciadas, las automatizaciones continúan en el ESP32 aunque se desconecte el USB. Al reiniciar, el firmware reanuda las automatizaciones habilitadas de la última configuración válida.

> **Implementación actual:** solo `ping` y `get_status` están implementados. Los demás comandos, incluida la persistencia, la huella, el modo seguro y el flasheo desde la PWA, son parte del trabajo pendiente.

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

El ejemplo muestra el contrato objetivo. En `reading_changed`, `value` puede ser numérico o booleano; para botones se usa booleano (`true` al presionar). El esquema TypeScript actual todavía acepta solo valores numéricos en ese trigger.

- `peripherals[].type` (MVP): `led`, `button`, `servo`, `ultrasonic`, `dht`, `buzzer`, `i2c_display`.
- `role`: `sensor` | `actuator`. `id` es estable; `name` es lo que ve el alumno.
- `authoringMode`: `form` | `blocks` | `code` (solo indica con qué editor reabrir la regla).
- Operadores: `lt`, `lte`, `gt`, `gte`, `eq`, `neq`. Triggers: `reading_changed` (valor numérico o booleano) y `every_ms`.
- Acciones: `set_led`, `toggle_led`, `set_servo`, `set_buzzer`, `delay` (no bloqueante en el firmware).
- `toggle_led` es una acción aditiva para el MVP; recibe `targetId` y solo admite un periférico `led` con rol `actuator`. No incrementa la versión del esquema.
- Para el botón de la actividad MVP, `activeLow:true`, `internalPullup:true` y `debounceMs:50` describen el cableado y la lectura esperados. GPIO25 y GPIO26 son sugerencias iniciales, no pines forzados: pueden cambiarse luego de validarlos.

## Reglas de pines (ESP32 clásico)

- Prohibidos: GPIO 6–11 (flash SPI).
- Strapping (advertir/evitar): 0, 2, 5, 12, 15.
- Solo entrada: 34–39 (no válidos para actuadores ni `trig`).
- Rango válido: 0–39.

## Límites

Hasta 20 periféricos y 30 automatizaciones; `config.json` ≤ 16 KB.
