# Contrato PWA ↔ ESP32

Fuente de verdad para el esquema `config.json` y el protocolo por línea (Serial/WLAN).
Los tipos TypeScript equivalentes viven en `packages/schema`.

## Transporte

- Una línea = un mensaje JSON UTF-8 terminado en `\n`. Baudrate USB: `115200`.
- La PWA envía **comandos** (`{"cmd": ...}`); el ESP32 responde con una línea `{"ok":true|false, ...}`.
- El ESP32 puede emitir **eventos** espontáneos (`{"event": ...}`), p. ej. lecturas en streaming.
- Líneas que no empiezan con `{` son logs de arranque del ESP32 y deben ignorarse.

## Comandos

| cmd | Parámetros | Respuesta |
|---|---|---|
| `ping` | – | `{"ok":true,"pong":true}` |
| `get_status` | – | `{"ok":true,"fw":"0.0.1","schemaVersion":"1.0","configLoaded":bool,"safeMode":bool,"uptimeMs":n}` |
| `set_config` | `config` (objeto completo) | valida, escribe `/config.tmp`, reemplazo atómico de `/config.json`; `{"ok":true}` o `{"ok":false,"error":"<código>","detail":"..."}` |
| `get_config` | – | `{"ok":true,"config":{...}}` |
| `test_actuator` | `id`, `value` | `{"ok":true}` |
| `read_sensor` | `id` | `{"ok":true,"id":"...","value":n}` |
| `stream_sensors` | `enabled`, `periodMs` | `{"ok":true}` + eventos `{"event":"sensors","values":{id:n}}` |
| `safe_mode` | `enabled` | pausa/reanuda automatizaciones |

Códigos de error: `bad_json`, `unknown_cmd`, `invalid_config`, `unknown_id`, `pin_not_allowed`, `not_implemented`.

> Estado actual: el firmware implementa `ping` y `get_status`; el resto responde `not_implemented`.

## `config.json` (schemaVersion 1.0)

```json
{
  "schemaVersion": "1.0",
  "device": { "name": "semaforo-aula", "wifi": { "enabled": false, "ssid": "", "password": "" } },
  "peripherals": [
    { "id": "led_rojo", "name": "Luz Roja", "type": "led", "role": "actuator",
      "pins": { "signal": 25 }, "config": { "activeLow": false, "pwm": false } }
  ],
  "automations": [
    { "id": "auto_1", "name": "…", "enabled": true, "authoringMode": "form",
      "trigger": { "kind": "reading_changed", "sourceId": "sensor_dist", "op": "lt", "value": 15 },
      "conditions": [{ "kind": "state_eq", "sourceId": "boton_peaton", "value": false }],
      "actions": [{ "type": "set_led", "targetId": "led_rojo", "state": true },
                  { "type": "delay", "durationMs": 2000 }],
      "cooldownMs": 500 }
  ]
}
```

- `peripherals[].type` (MVP): `led`, `button`, `servo`, `ultrasonic`, `dht`, `buzzer`, `i2c_display`.
- `role`: `sensor` | `actuator`. `id` es estable; `name` es lo que ve el alumno.
- `authoringMode`: `form` | `blocks` | `code` (solo indica con qué editor reabrir la regla).
- Operadores: `lt`, `lte`, `gt`, `gte`, `eq`, `neq`. Triggers: `reading_changed`, `every_ms`.
- Acciones: `set_led`, `set_servo`, `set_buzzer`, `delay` (no bloqueante en el firmware).

## Reglas de pines (ESP32 clásico)

- Prohibidos: GPIO 6–11 (flash SPI).
- Strapping (advertir/evitar): 0, 2, 5, 12, 15.
- Solo entrada: 34–39 (no válidos para actuadores ni `trig`).
- Rango válido: 0–39.

## Límites

Hasta 20 periféricos y 30 automatizaciones; `config.json` ≤ 16 KB.
