# Contrato PWA ↔ ESP32

Fuente de verdad para el esquema `config.json` y el protocolo de comandos entre la PWA y el ESP32.
Los tipos TypeScript equivalentes viven en `packages/schema`.

> **Estado:** el firmware admite múltiples periféricos (hasta 20), sensores analógicos, HC-SR04 y DHT11, además de LED, zumbador pasivo y servo SG90. `config.json` sigue siendo el contrato común. La PWA ofrece una receta opcional botón → alternar LED y un editor para configurar varias automatizaciones con condiciones y acciones; el firmware ejecuta las reglas válidas del mismo `config.json`. `i2c_display` se conserva por compatibilidad de esquema, pero no se ejecuta en esta fase.

## Transporte

- Una línea = un mensaje JSON UTF-8 terminado en `\n`. Por USB serie se usa baudrate `115200`; por Wi-Fi local, cada línea se envía en el cuerpo de una solicitud HTTP.
- La PWA envía **comandos** (`{"cmd": ..., "requestId": n}`); el ESP32 compatible devuelve el mismo `requestId` en la respuesta para que una respuesta tardía no se confunda con otro comando. La PWA acepta respuestas sin ese campo durante el saludo inicial con firmware anterior.
- El ESP32 puede emitir **eventos** espontáneos (`{"event": ...}`), p. ej. lecturas en streaming.
- Una respuesta `{"ok":true}` es un **acuse de orden**: confirma que la placa atendió la instrucción, pero no que un efecto físico temporizado haya terminado. `{"ok":false, ...}` comunica que la instrucción no se aceptó; el protocolo no emite una señal separada de fin de efecto.
- Líneas que no empiezan con `{` son logs de arranque del ESP32 y deben ignorarse.
- El JSON de una configuración se serializa de forma compacta en UTF-8. `configHash` es SHA-256 de los bytes exactos persistidos en `/config.json`; firmware y PWA deben calcularlo sobre los mismos bytes.

### Versión de protocolo, arranque y reintentos

- La versión del contrato de comandos es `PROTOCOL_VERSION = 2` (`packages/schema/src/protocol.ts` y `lib/core/Protocol.h`). `get_status` la informa en `protocol`; la PWA solo considera compatible un firmware con la misma versión de protocolo y de firmware. Con un firmware anterior, la PWA se limita a ofrecer la actualización.
- Al terminar de arrancar, el firmware emite `{"event":"boot","bootId":"…","resetReason":"…","fw":"…","protocol":2,"powerProtection":false}`. `bootId` es aleatorio por arranque y también aparece en `get_status`. La PWA usa este evento para detectar reinicios (brownout, botón EN, watchdog) en lugar de deducirlos por timeouts: recupera la concesión de control de inmediato y vuelve a leer el estado.
- **Protección ante brownout:** si el arranque viene de un brownout (`resetReason:"brownout"`), el firmware no reanuda las automatizaciones (`safeMode:true`), no envía pulsos a los servos y lo informa con `powerProtection:true` en el evento `boot` y en `get_status`. Así un actuador que provoca la caída de tensión al arrancar no deja la placa en un ciclo infinito de reinicios. La protección termina con una orden explícita: `safe_mode` con `enabled:false`, `set_actuator_state` o `test_actuator`.
- La PWA también reconoce el aviso del ROM aunque llegue con bytes corruptos y detecta un ciclo de reinicios (3 arranques en 10 segundos) para explicar el problema de alimentación en lugar de informar solo `timeout`.
- Todas las órdenes pasan por un único canal por conexión (`DeviceChannel`) que las serializa, descarta lo recibido antes de enviar y correlaciona la respuesta por `requestId`. Cada comando declara en el catálogo `COMMANDS` si es **idempotente** (repetirlo no tiene efectos adicionales) y si es de **solo lectura**. Ante una respuesta corrupta o un evento `boot` en medio de la orden, el canal reenvía únicamente los comandos idempotentes (hasta 2 veces); un comando no idempotente nunca se reenvía: falla con `timeout` o con `device_rebooted` y la PWA verifica el estado real (p. ej. la huella de la configuración).
- El estado de la conexión pertenece a `DeviceSession` (`apps/pwa/src/device`): un único dueño del transporte, la cola de órdenes, la concesión, el heartbeat y la reacción ante reinicios o desconexiones. La interfaz solo lee ese estado.

### Contrato ejecutable

`packages/schema/contract/protocol.json` contiene el catálogo de comandos y casos de petición/respuesta. Se ejecuta contra el firmware real (`firmware/esp32-base/test/test_contract`, entorno `native`), contra el dispositivo virtual de la PWA (`VirtualDevice.contract.test.ts`) y contra el catálogo TypeScript (`protocol.test.ts`). Cualquier cambio de contrato debe actualizar ese archivo; si una implementación diverge, falla su suite.

### Wi-Fi local

La conexión Wi-Fi local es directa entre navegador y ESP32; no requiere backend. El ESP32 debe estar configurado previamente para unirse a una red Wi-Fi existente. La PWA se conecta a la IP local que informa el estado de la placa por USB, y no explora la red. La primera configuración Wi-Fi y cualquier actualización de firmware se realizan por USB serie; no hay actualización OTA.

El firmware expone `GET /api/hello` y `POST /api/command` en el puerto HTTP 80 cuando está conectado a la red. La PWA solicita permiso del navegador para acceder a la red local. Cada comando HTTP incluye un identificador de cliente, un número de secuencia creciente y una firma HMAC-SHA256 del `bootId`, cliente, secuencia y cuerpo exacto. El código de emparejamiento se obtiene únicamente por USB, se conserva en LittleFS fuera de `config.json` y no se envía por la red. El perfil del navegador conserva el código e IP para futuras conexiones; quien use un perfil compartido podrá reutilizar esas credenciales.

El HMAC autentica las solicitudes y evita su repetición dentro de un arranque, pero HTTP en la red local no cifra comandos ni respuestas. El código es individual por placa y debe tratarse como secreto. El historial y los informes de diagnóstico redactan ese código. `get_config` por Wi-Fi no incluye la contraseña de la red.

USB y Wi-Fi comparten una única concesión de controlador por placa: solo el controlador activo puede modificarla. La PWA renueva la concesión cada 10 segundos; vence a los 30 segundos sin renovación y se libera al desconectar. Si no puede renovarla, la PWA lo informa y sigue intentando recuperarla en cada heartbeat sin exigir reconectar. Un controlador USB puede tomar el control de manera explícita; una conexión Wi-Fi no puede forzar el takeover.

## Comandos

| cmd | Parámetros | Respuesta |
|---|---|---|
| `ping` | – | `{"ok":true,"pong":true}` |
| `claim_control` | opcional `force` (solo USB) | Adquiere el control exclusivo por 30 segundos; responde `busy` con `scope:"control"` si otro controlador lo conserva. |
| `heartbeat` | – | Renueva la concesión del controlador activo; responde `control_lease_expired` si ya venció. |
| `release_control` | – | Libera la concesión del controlador que envía el comando. Si nadie la tiene, responde `{"ok":true}`; si la tiene otro controlador, `busy` con `scope:"control"`. |
| `get_pairing_code` | – (solo USB) | Devuelve el código individual de 32 caracteres hexadecimales, creándolo y guardándolo en LittleFS si aún no existe. No se puede consultar por Wi-Fi. |
| `get_status` | – | Incluye `fw`, `protocol`, `bootId`, `schemaVersion`, `chipFamily`, `boardProfileId`, `boardProfileStored`, `configLoaded`, `storageReady`, `safeMode`, `resetReason` (motivo del último arranque, por ejemplo `brownout`), `powerProtection` y `uptimeMs`. |
| `set_board_profile` | `boardProfileId` | Valida que el perfil pertenezca a la familia compilada y lo persiste fuera de `/config.json`; responde `{"ok":true,"boardProfileId":"..."}` o un error explícito. |
| `get_runtime_state` | – | Incluye `buttonPressed`, `ledOn` y `components`, un mapa de ID a valor actual: entradas físicas, lecturas de sensores, LED/zumbador booleanos y posición del servo en grados. Requiere una configuración cargada. |
| `set_config` | `config` (objeto completo) | valida, escribe `/config.tmp` y reemplaza `/config.json` atómicamente; deja las automatizaciones pausadas hasta una acción explícita de inicio, pero mantiene las lecturas físicas disponibles y conserva la configuración Wi-Fi de la placa. Responde con `configHash` y `projectConfigHash` antes de reconfigurar los pines. |
| `set_wifi_config` | `ssid`, `password`, `openNetwork` | guarda la red propia del dispositivo dentro de `/config.json`, devuelve ambas huellas e inicia la conexión; una clave vacía conserva la ya guardada solo si el SSID no cambia. Para otra red protegida se requiere una clave; `openNetwork:true` admite redes abiertas. No devuelve la clave. |
| `get_wifi_status` | – | informa `status` (`disabled`, `connecting`, `connected`, `disconnected` o `error`), `enabled`, `configuredSsid`, `hasPassword` y `openNetwork`; cuando está conectado incluye `ssid` e `ip`. Nunca devuelve la contraseña. |
| `start_wifi_scan` | – | inicia una búsqueda no bloqueante y responde `{"ok":true,"status":"scanning"}`. Si ya hay una búsqueda activa, responde `busy` con `scope:"wifi_scan"`. |
| `get_wifi_scan_status` | – | informa `status` (`idle`, `scanning`, `complete` o `error`), `total` y un código `error` si corresponde. |
| `get_wifi_scan_results` | `offset`, `limit` (1–10) | devuelve `networks` con `ssid`, `rssi` y `secured`, además de `offset` y `total`. La PWA pagina hasta presentar todas las redes detectadas, ordenadas por señal. |
| `get_config` | – | `{"ok":true,"config":{...}}` |
| `get_config_hash` | – | incluye `configHash` (SHA-256 exacto de `/config.json`) y `projectConfigHash` (huella que normaliza `device.wifi`); si no hay configuración, ambas huellas son `null`. No devuelve el contenido de la configuración. |
| `set_actuator_state` | `id`, `value` | LED: booleano; servo: ángulo entero 0–180°. Solo se acepta en pausa; mantiene el valor hasta otra orden o hasta la siguiente pausa. No modifica `config.json`. |
| `test_actuator` | `id`, `value` | LED: booleano; servo: ángulo 0–180° por un segundo; zumbador: booleano, con tono breve al activar. Solo mientras el dispositivo está pausado. |
| `read_sensor` | `id` | `{"ok":true,"id":"...","value":...}`. Botón: booleano; analógicos: lectura ADC cruda; HC-SR04: cm; DHT11: objeto `temperatureC`/`humidityPct`. |
| `stream_sensors` | `enabled`, `periodMs` | `{"ok":true,"enabled":bool}` y eventos `{"event":"sensors","values":{id:valor}}`; funciona tanto en pausa como con automatizaciones activas. Período admitido: 250–5000 ms; si hay DHT11, mínimo 1000 ms. |
| `safe_mode` | `enabled` | `true` pausa automatizaciones y apaga salidas, sin detener lecturas; `false` habilita las automatizaciones. |
| `format_storage` | `confirm:true` | formatea LittleFS solo cuando no se pudo montar; rechaza si ya está disponible o hay una configuración cargada |

Códigos de error: `bad_json`, `unknown_cmd`, `invalid_config`, `unknown_id`, `pin_not_allowed`, `not_implemented`, `storage_error`, `format_not_required`, `line_too_large`, `wifi_password_required`, `wifi_scan_not_ready`, `busy`, `control_required`, `control_lease_expired`, `pairing_required`, `pairing_invalid`, `replayed_request`, `serial_only` y `not_allowed`.

`busy` siempre indica qué recurso impide atender la orden: `{"ok":false,"error":"busy","scope":"…","retryAfterMs":n}`. `scope` es `control` (otra conexión tiene la concesión; `retryAfterMs` es lo que le queda), `automation` (control manual con el circuito activo), `wifi_scan` (búsqueda en curso) o `device` (la placa atiende otra solicitud Wi-Fi). `retryAfterMs` es opcional. El protocolo 1 usaba `control_busy` y `device_busy`; la PWA los sigue interpretando con `busyInfo` solo para diagnosticar firmware anterior.

Si recibe `busy` con `scope:"automation"` al ajustar un servo o el LED, la PWA pausa el circuito y reintenta esa orden una vez, manteniendo ambos comandos seriales juntos para evitar interferencias con otros movimientos.

`configHash` permite verificar la configuración persistida con SHA-256 sobre los bytes UTF-8 compactos de `/config.json`; `set_config` y `set_wifi_config` devuelven esa huella tras una escritura correcta. `projectConfigHash` normaliza `device.wifi` a los valores predeterminados antes de calcular la huella, de modo que cambiar la red del dispositivo no desincroniza ni reemplaza el proyecto local. La sincronización de un proyecto conserva la configuración Wi-Fi propia de la placa. Si no está cargada una configuración, ambas huellas son `null`.

`get_config` devuelve la configuración persistida completa como `{"ok":true,"config":{...}}` y no modifica el dispositivo. La PWA lo consulta desde el detalle del dispositivo cuando existe una configuración cargada y también al descargarla explícitamente desde **Mis proyectos** cuando no coincide con ningún proyecto local. La descarga valida la configuración y crea un proyecto local nuevo sin sobrescribir otros; normaliza `device.wifi` para que las credenciales permanezcan solo en el ESP32. El detalle del dispositivo oculta la contraseña. Por Wi-Fi, `get_config` vacía la contraseña antes de responder. El historial redacta contraseñas y códigos de emparejamiento; el informe descargable omite los campos `config` y redacta credenciales detectables.

La configuración Wi-Fi del dispositivo se guarda en `device.wifi` y se aplica al instante. Si está habilitada, el firmware intenta conectarse al arrancar y reintenta después de una desconexión. La PWA muestra el estado, SSID e IP disponibles y consulta el estado cada 3 segundos mientras el popup permanece abierto. La búsqueda se inicia explícitamente, no bloquea el procesamiento serie ni el streaming y sus resultados se transfieren en páginas de hasta 10 redes. Para redes ocultas se puede escribir el SSID manualmente. Configurar la red, consultar el código de emparejamiento y escanear redes requieren USB serie; una vez conectada, la PWA puede realizar las operaciones normales por Wi-Fi local. El firmware compatible es `0.0.9`; la versión del esquema de configuración permanece en `1.0`.

El envío de `set_config` no inicia la automatización. La PWA requiere una acción explícita para enviar y otra para iniciar (`safe_mode: false`). Las lecturas de sensores siguen disponibles mientras la automatización está pausada. Una vez iniciadas, las automatizaciones continúan en el ESP32 aunque se desconecte USB o Wi-Fi. Al reiniciar, el firmware reanuda las automatizaciones habilitadas de la última configuración válida.

**Persistencia y ejecución:** el firmware monta LittleFS sin formatearlo automáticamente. Si no puede montarlo, informa `storageReady:false`; la PWA ofrece `format_storage` tras una confirmación explícita que advierte de la pérdida de datos inaccesibles. `set_config` valida el caso MVP, escribe `/config.tmp`, conserva temporalmente `/config.bak` y reemplaza `/config.json`; ante fallo, responde `storage_error` y no cambia el estado en memoria. Al arrancar, intenta recuperar un reemplazo interrumpido, valida la configuración y reanuda las automatizaciones habilitadas. La escritura no depende de que USB siga conectado.

`set_config` deja las automatizaciones pausadas y activa las lecturas periódicas. `safe_mode` con `enabled:true` apaga las salidas, pero conserva esas lecturas; `enabled:false` habilita las automatizaciones. `set_actuator_state` permite ajustar el LED y la posición del servo solo mientras está pausado; la orden manual es temporal y no altera el proyecto guardado. `test_actuator` sigue limitado a pruebas breves; el servo de prueba vuelve al centro al expirar el segundo y el zumbador se apaga automáticamente. El botón tiene antirrebote configurable entre 1 y 1000 ms (50 ms en el asistente). `get_runtime_state` informa el estado de cada periférico junto con las lecturas estables del botón y el LED.

El flasher web detecta la familia del chip antes de escribir y selecciona su bundle de firmware. Escribe solamente bootloader, tabla de particiones, `boot_app0` e imagen de aplicación en sus direcciones conocidas; `eraseAll:false` preserva LittleFS. El empaquetado y el pipeline validan que la imagen de aplicación quepa en su partición sin invadir la siguiente. La PWA verifica el hash SHA-256 de cada artefacto antes de escribir y solicita confirmación explícita. No actualiza `config.json` ni inicia la automatización tras flashear.

El firmware compila su familia de chip y expone el perfil activo mediante `get_status`. `set_board_profile` lo guarda como metadato del dispositivo, separado de `/config.json`; LittleFS conserva el valor durante las actualizaciones que no borran almacenamiento. La pantalla Firmware permite elegir el perfil y muestra la vista previa del pinout; al conectar, la PWA adopta el perfil guardado por el ESP32. En Circuito, cada proyecto permite seleccionar su perfil de placa y muestra el pinout correspondiente; sin conexión, la selección queda como predeterminada para futuros proyectos offline. Los proyectos creados conectados usan el perfil informado por el dispositivo. Antes de sincronizar, la PWA exige que el perfil del proyecto coincida con el del ESP32 y valida los GPIO para ese pinout. Si difieren, el alumno puede alinear el proyecto explícitamente y corregir cualquier pin inválido.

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

`device.wifi` contiene la configuración propia del dispositivo: SSID de hasta 32 bytes UTF-8 y contraseña de 8–64 bytes UTF-8 para redes protegidas, o contraseña vacía para una red abierta. La PWA no conserva esas credenciales en proyectos ni exportaciones.

En `reading_changed`, `value` puede ser numérico o booleano; para botones se usa booleano (`true` al presionar). Cada regla tiene un disparador de sensor, condiciones AND opcionales y acciones ordenadas. Se ejecuta al pasar de falso a verdadero y se rearma cuando la condición completa vuelve a falso. Se admiten hasta 30 reglas; los retardos no bloquean otras reglas y, si varias reglas escriben el mismo actuador, prevalece la última acción aplicada. Las lecturas que alimentan reglas se toman aunque el streaming de telemetría esté desactivado.

- `peripherals[].type`: `button`, `led`, `passive_buzzer`/`buzzer`, `servo`, `ultrasonic`, `potentiometer`, `photoresistor`, `dht11`/`dht`. `i2c_display` se acepta para preservar proyectos previos, pero aún no es ejecutable.
- `role`: `sensor` | `actuator`. `id` es estable; `name` es lo que ve el alumno.
- `authoringMode`: `form` | `blocks` | `code` es metadato de compatibilidad; la interfaz de automatizaciones utiliza formularios por componente.
- Triggers y condiciones solo pueden leer sensores del proyecto. Las lecturas DHT se seleccionan con `sourceField:"temperatureC"` o `"humidityPct"`; las comparaciones de botón son booleanas y solo admiten igual/distinto. Las condiciones se combinan con AND.
- Acciones compatibles: `set_led`/`toggle_led` sobre LED, `set_servo` sobre servo, `set_buzzer` sobre zumbador activo, `play_melody` sobre zumbador pasivo y `delay` (0–60.000 ms). Los objetivos deben ser del tipo indicado. `set_buzzer` limita la duración a 50–5000 ms.
- `play_melody` usa una cadena RTTTL; se limita a 512 caracteres, 64 notas y 10 segundos de duración total. `delay` y la reproducción de notas se planifican sin bloquear el muestreo ni otras reglas.
- El periférico heredado `i2c_display` se conserva para compatibilidad, pero no es ejecutable.
- `toggle_led` recibe `targetId` y requiere un periférico `led` con rol `actuator`. No incrementa la versión del esquema.
- El perfil de placa seleccionado valida la disponibilidad de GPIO, dirección de entrada/salida y ADC1. Los terminales de DHT11 son bidireccionales y requieren GPIO capaz de salida; las entradas analógicas solo aceptan ADC1 expuesto por el perfil.
- Para el botón, `activeLow:true`, `internalPullup:true` y `debounceMs:50` describen el cableado y la lectura esperados. El tablero sugiere GPIO26 y GPIO25 para botón y LED; pueden cambiarse conectando terminales a GPIO válidos. Se permiten combinaciones sin botón/LED y múltiples instancias, sujetas a pines libres y recursos PWM del perfil.

## Componentes y consideraciones eléctricas

- El tablero muestra los terminales estándar por componente: botón (señal amarilla/GND negro), LED (ánodo rojo/GND negro), zumbador activo o pasivo (señal roja/GND negro), servo (GND marrón/VCC rojo/señal naranja), HC-SR04 (VCC rojo/GND negro/TRIG amarillo/ECHO verde), potenciómetro/fotoresistencia/DHT11 (VCC rojo/GND negro/señal amarilla). VCC y GND son conexiones fijas; solo las señales GPIO se pueden reasignar.
- HC-SR04: `trig` y `echo` ocupan GPIO distintos; colocar un divisor con 1,5 kΩ desde ECHO a la unión y 1,8 kΩ desde la unión a GND. A 5 V, el GPIO recibe aproximadamente 2,73 V (`5 × 1,8 / (1,5 + 1,8)`); no conectar ECHO directamente. La ficha del módulo reporta 15 mA de corriente de trabajo, no un máximo garantizado.
- DHT11: un GPIO bidireccional y pull-up de 4,7 kΩ a 3,3 V para el sensor desnudo; el fabricante recomienda 5 kΩ para líneas menores a 20 m, y 4,7 kΩ es el valor comercial cercano. Los módulos que ya incluyen pull-up pueden no necesitar otro.
- Fotoresistencia: divisor con resistor fijo de 10 kΩ; potenciómetro analógico de 10 kΩ. Son elecciones de diseño para lecturas ADC, no valores universales del fabricante.
- Zumbador pasivo piezoeléctrico: manejar mediante transistor NPN y resistencia de base de 1 kΩ; son valores ilustrativos, sujetos al transistor y zumbador elegidos.
- SG90: no alimentar desde GPIO ni desde el regulador de 3,3 V de la placa. TowerPro especifica 4,8 V y alimentación externa; usar un regulador adecuado desde la fuente compartida de 5 V/2 A y unir las masas. TowerPro no publica corriente de bloqueo. Para el aviso agregado, la interfaz reserva **750 mA de entrada de 5 V por servo** (estimación de diseño que incluye margen para conversión, no un máximo verificado) y **20 mA por HC-SR04** (15 mA de corriente de trabajo en la ficha más 5 mA de margen). DHT11, potenciómetro y fotoresistencia aparecen alimentados a 3,3 V y no se suman a esa fuente. El tablero suma estos presupuestos y advierte si llegan o superan los 2000 mA; la advertencia no bloquea la configuración. La fuente de 5 V/2 A es una representación del diagrama: la PWA no detecta ni valida la fuente física. Estar por debajo del presupuesto no certifica el consumo real del servo ni la capacidad de la fuente/regulador. Medí el conjunto o usa las corrientes máximas documentadas para el modelo exacto antes de conectar.
- El diagrama es una guía simplificada, no un plano de fabricación. No conectar 5 V a entradas ESP32; compartir GND entre placa y alimentación externa.

Referencias: [TowerPro SG90](https://towerpro.com.tw/product/sg90-7/) (4,8 V, fuente externa; sin corriente publicada); [ficha HC-SR04 de ElecFreaks](https://cdn.sparkfun.com/datasheets/Sensors/Proximity/HCSR04.pdf) (5 V, 15 mA de trabajo, niveles TTL); [ficha DHT11 de Aosong](https://cdn-shop.adafruit.com/datasheets/DHT11-chinese.pdf) (3–5,5 V, pull-up 5 kΩ bajo 20 m); [datasheet ESP32 de Espressif](https://documentation.espressif.com/esp32_datasheet_en.pdf). Algunos módulos breakout incluyen resistores; verificá el modelo exacto antes de cablear. El presupuesto 750 mA/SG90 es supuesto explícito no verificado por TowerPro, por lo que la interfaz no puede certificar un diseño debajo de 2 A.

## Reglas de pines por familia

Las placas disponibles se representan por perfiles concretos en `packages/schema`. El diagrama muestra los headers en orden físico y la validación solo admite GPIO expuestos por el perfil activo.

| Familia | Restricciones |
|---|---|
| ESP32 | GPIO 6–11 prohibidos (flash SPI); GPIO 34–39 solo entrada; GPIO 0, 2, 5, 12 y 15 son strapping. |
| ESP32-S2 | GPIO 26 reservado por PSRAM; GPIO 46 solo entrada; GPIO 0 y 45 son strapping. |
| ESP32-S3 | GPIO 35–37 reservados por PSRAM octal; GPIO 46 solo entrada; GPIO 0, 45 y 46 son strapping. |
| ESP32-C3 | GPIO 2, 8 y 9 son strapping. |
| ESP32-C6 | GPIO 4, 5, 8, 9 y 15 son strapping. |

Los pines de strapping se advierten para evitar conflictos durante el arranque, pero no se bloquean automáticamente. El generador y el firmware rechazan pines no expuestos, reservados o incompatibles con entrada/salida. Los canales PWM disponibles por perfil también limitan cuántos servos/zumbadores pueden usarse simultáneamente.

| Perfil | ADC1 disponible | Canales PWM |
|---|---|---:|
| ESP32-DevKitC V4 | GPIO 32, 33, 34, 35, 36, 39 | 16 |
| ESP32-S2-DevKitM-1 V1 | GPIO 1–10 | 8 |
| ESP32-S3-DevKitC-1 v1.1 | GPIO 1–10 | 8 |
| ESP32-C3-DevKitM-1 V1 | GPIO 0–4 | 6 |
| ESP32-C6-DevKitC-1 | GPIO 0–6 | 6 |

## Límites

Hasta 20 periféricos y 30 automatizaciones en el esquema; el firmware valida y ejecuta las reglas habilitadas del archivo dentro de los límites de recursos y tamaño. `config.json` ≤ 16 KB.
