# Arquitectura de AulaBot

Este documento describe la arquitectura implementada para el MVP y distingue sus límites de las etapas posteriores. El contrato de configuración y protocolo se mantiene en [protocol-and-schema.md](./protocol-and-schema.md); los flujos funcionales del MVP están en [specs/aulabot-mvp/spec.md](./specs/aulabot-mvp/spec.md).

## Objetivos y límites

- La PWA es la interfaz educativa, guía el montaje y coordina las operaciones con la placa.
- El ESP32 no sirve páginas web: ejecuta el firmware único y la configuración almacenada en `/config.json` (LittleFS).
- Formulario, bloques y código editan el mismo modelo `Config`; no hay tres formatos de automatización.
- La configuración se valida en la PWA y en el firmware antes de aplicarse.
- Toda comunicación de comandos de la PWA pasa por `DeviceTransport`: USB usa Web Serial y Wi-Fi local usa HTTP autenticado. `VirtualSerialTransport` permite probar los mismos casos de uso sin hardware.
- Una conexión tiene un único dueño, `DeviceSession`: posee el transporte, la cola de órdenes, la concesión de control, el heartbeat y la reacción a reinicios (`{"event":"boot"}`) y desconexiones. Cada orden pasa por `DeviceChannel`, que correlaciona respuestas por `requestId` y reintenta solo comandos idempotentes según el catálogo de `@aulabot/schema`. La UI no repara fallos en cada pantalla: lee el estado de la sesión.
- La PWA mantiene perfiles locales y una biblioteca aislada por perfil, incluyendo borradores incompletos; esta separación no autentica a la persona ni protege los datos del navegador.
- Los perfiles y sus avatares se guardan en el navegador; importar un proyecto lo asigna al perfil activo y exportarlo no incluye datos del perfil.
- La prueba funcional del proyecto requiere una ESP32 compatible; la PWA no ofrece un modo simulador.
- El flasheo web usa un binario versionado incluido en la PWA; requiere confirmación y no borra LittleFS por defecto.
- La lógica de protocolo que pueda probarse sin hardware permanece en `firmware/esp32-base/lib/core`, sin depender de `Arduino.h`.
- La interfaz nunca escanea ni fuerza pines. La selección de pines se valida con `checkPin` y con las reglas de seguridad del contrato.
- El proyecto no requiere un backend para el flujo local PWA–ESP32 descrito aquí.

## Componentes

El diagrama muestra los componentes actuales y los previstos. Los nodos con **(objetivo)** son responsabilidades de producto todavía no implementadas.

```mermaid
flowchart LR
    subgraph Browser["Navegador del alumno"]
        UI["PWA: biblioteca y flujo guiado"]
        STORE["Perfiles locales + bibliotecas de proyectos"]
        PERIPH["Tablero visual de circuito botón/LED"]
        EDITORS["Formulario MVP; bloques/código después"]
        APP["Casos de uso: validar, probar, sincronizar e iniciar"]
        SCHEMA["packages/schema: Config, validateConfig y checkPin"]
        TRANSPORT["DeviceTransport"]
        USB["WebSerialTransport (USB real)"]
        WIFI["WifiTransport (HTTP + HMAC)"]
        FLASH["Flasher PWA + imágenes offline"]
        UI --> APP
        UI --> STORE
        STORE --> SCHEMA
        PERIPH --> APP
        EDITORS --> APP
        APP --> SCHEMA
        APP --> TRANSPORT
        TRANSPORT --> USB
        TRANSPORT --> WIFI
        APP --> FLASH
        FLASH --> USB
    end

    subgraph Tests["Pruebas automatizadas"]
        VIRTUAL["VirtualSerialTransport (solo tests)"]
    end

    subgraph Device["ESP32"]
        LINE["Protocolo línea-JSON"]
        HTTP["API HTTP local"]
        CORE["firmware/esp32-base/lib/core"]
        FS["LittleFS: /config.json"]
        ENGINE["Runtime de automatización botón/LED"]
        IO["GPIO: botón con 50 ms antirrebote y LED (MVP)"]
        HASH["SHA-256 de Config persistida"]
        HTTP --> CORE
        LINE --> CORE
        CORE --> FS
        FS --> ENGINE
        ENGINE --> IO
        FS --> HASH
    end

    USB <-->|"USB serie, 115200 baud"| LINE
    WIFI <-->|"Wi-Fi local, HTTP + HMAC"| HTTP
    VIRTUAL -. "inyección de transporte" .-> TRANSPORT
    SCHEMA -. "contrato compartido" .-> CORE
```

### Responsabilidades

| Componente | Responsabilidad |
|---|---|
| PWA | Presentar el flujo en pasos, explicar el cableado, gestionar proyectos y mostrar estado y errores comprensibles. |
| Biblioteca local | Guardar automáticamente proyectos completos e incompletos por perfil, importarlos y exportarlos sin una nube. |
| Perfiles locales | Organizar proyectos y avatar en el navegador, sin autenticación, sincronización ni protección de acceso. |
| Editores | El tablero visual configura periféricos; el formulario implementa la regla MVP. Bloques y código posteriores modificarán el mismo `Config`. |
| `packages/schema` | Definir tipos y validaciones compartidas para configuración, referencias, límites y pines. |
| `DeviceTransport` | Abstraer comandos y respuestas JSON para que los casos de uso sean independientes del medio de conexión. |
| `WebSerialTransport` | Conectar con el puerto USB autorizado por el usuario desde un navegador compatible. |
| `WifiTransport` | Enviar comandos HTTP firmados al ESP32 en la red local; valida IP y usa un código de emparejamiento individual. |
| `VirtualSerialTransport` | Transporte en memoria usado solo por pruebas automatizadas; no se ofrece como placa o simulador en la PWA. |
| Flasher PWA | Verificar integridad, escribir las imágenes ESP32 empaquetadas offline mediante Web Serial, reportar progreso y guiar el modo BOOT. |
| Firmware | Recibir comandos por USB serie o por la API HTTP local, validar/persistir la configuración, calcular la huella SHA-256, ejecutar reglas y operar GPIO. |
| API HTTP local | Exponer comandos JSON en la red Wi-Fi del ESP32 y autenticar solicitudes sin enviar el código de emparejamiento. |
| LittleFS | Mantener `/config.json`, el código de emparejamiento y otros metadatos separados para que sobrevivan al reinicio sin reflashear firmware. |

## Configuración y editores

`Config` es el modelo compartido entre la interfaz y el firmware. Contiene la información del dispositivo, la lista de periféricos con sus pines y parámetros, y las automatizaciones. `authoringMode` identifica el editor con el que se creó o reabrió una regla; no cambia su significado ni su estructura.

```mermaid
flowchart TB
    subgraph Editing["Edición de una automatización"]
        FORM["Formulario"]
        BLOCKS["Bloques"]
        CODE["Código"]
    end
    FORM --> CONFIG["Config: periféricos + automatizaciones"]
    BLOCKS --> CONFIG
    CODE --> CONFIG
    CONFIG --> VALIDATE["validateConfig + validación de pines"]
    VALIDATE -->|válida| ENCODE["JSON UTF-8 terminado en salto de línea"]
    VALIDATE -->|errores| FEEDBACK["Errores asociados al campo o componente"]
    FEEDBACK --> Editing
    ENCODE --> TRANSPORT["DeviceTransport"]
    TRANSPORT --> ESP["Firmware único"]
    ESP --> STORAGE["LittleFS /config.json"]
```

La PWA debe bloquear la transferencia si la configuración es inválida y ofrecer una corrección accionable. La validación contempla, entre otros puntos, IDs duplicados, referencias a componentes inexistentes, conflictos de pines y límites del esquema. Las reglas de pines y advertencias deben mantenerse alineadas con `checkPin` y con [protocol-and-schema.md](./protocol-and-schema.md).

La biblioteca local de la PWA y `/config.json` en LittleFS son dos copias con propósitos distintos. La primera organiza proyectos editables e incompletos por perfil del navegador; la segunda es la configuración activa de una placa. Los proyectos preexistentes sin propietario se asignan al perfil anónimo inicial. Cambiar de perfil cierra el proyecto abierto, pero conserva la conexión y no modifica la placa.

Los archivos de proyecto tienen un contenedor versionado con metadatos y un `Config`; no incluyen identidad o imagen del perfil. Al importar, se asignan al perfil activo. El firmware recibe solo `Config`. `projectName` y `config.device.name` comienzan iguales, pero después pueden cambiar por separado.

## Secuencia: validar y cargar una configuración

Este flujo está implementado en la PWA y el firmware. El E2E verifica la sincronización con el dispositivo virtual; la transferencia a placa física requiere validación HIL adicional.

```mermaid
sequenceDiagram
    actor Alumno
    participant UI as PWA
    participant Schema as packages/schema
    participant Transport as DeviceTransport
    participant Firmware as Firmware ESP32
    participant FS as LittleFS

    Alumno->>UI: Confirma cargar el proyecto
    UI->>Schema: validateConfig(config)
    alt Configuración inválida
        Schema-->>UI: Errores de esquema, referencias o pines
        UI-->>Alumno: Mostrar correcciones necesarias
    else Configuración válida
        Schema-->>UI: Configuración validada
        UI->>Transport: Enviar set_config con Config completa
        Transport->>Firmware: Línea JSON terminada en salto de línea
        Firmware->>Firmware: Validar contrato y configuración
        alt Configuración rechazada
            Firmware-->>Transport: ok=false con código de error
            Transport-->>UI: Resultado de error
            UI-->>Alumno: Explicar el problema y conservar el borrador
        else Configuración aceptada
            Firmware->>FS: Escribir temporal y reemplazar /config.json
            FS-->>Firmware: Escritura completada
            Firmware->>Firmware: Calcular SHA-256 de bytes persistidos
            Firmware-->>Transport: ok=true + configHash
            Transport-->>UI: Confirmación
            UI->>Transport: Consultar get_config_hash
            Transport->>Firmware: Solicitar hash sin leer Config
            Firmware-->>Transport: configHash activo
            Transport-->>UI: Comparar huellas
            UI-->>Alumno: Mostrar sincronización; esperar acción Iniciar
        end
    end
```

La escritura atómica usa `/config.tmp` y recuperación mediante `/config.bak`. El hash permite verificar la copia activa sin leer la configuración completa desde el ESP32.

## Secuencia: conectar por Wi-Fi local

La conexión Wi-Fi es directa en la red local y se habilita después de configurar la placa por USB. La PWA usa la IP indicada por el ESP32, sin escanear la red, y el navegador solicita permiso para acceder a la dirección local.

```mermaid
sequenceDiagram
    actor Alumno
    participant UI as PWA
    participant USB as WebSerialTransport
    participant Device as ESP32
    participant API as API HTTP local

    Alumno->>UI: Configura una red Wi-Fi por USB
    UI->>USB: set_wifi_config
    USB->>Device: Comando JSON
    Device-->>USB: SSID e IP cuando conecte
    Alumno->>UI: Obtiene código de emparejamiento por USB
    UI->>USB: get_pairing_code
    Device-->>UI: Código individual
    Note over UI: Guarda IP y código en el perfil local del navegador
    Alumno->>UI: Conecta por Wi-Fi
    UI->>API: GET /api/hello
    API-->>UI: bootId
    UI->>API: POST /api/command + secuencia y firma HMAC-SHA256
    API->>Device: Verifica firma y concesión del controlador
    Device-->>UI: Respuesta JSON
```

USB y Wi-Fi usan una sola concesión de controlador de 30 segundos, renovada cada 10 segundos. El flasheo permanece exclusivamente en Web Serial. La conexión HTTP no cifra el tráfico; el código no se envía, y los historiales e informes lo redactan.

## Ciclo de vida y ejecución autónoma

`set_config` solo valida y persiste; deja el firmware pausado. La PWA muestra un botón separado para iniciar y otro para pausar mediante `safe_mode`. Una vez iniciado, el firmware opera sin mantener una conexión USB o Wi-Fi. Tras reiniciar, carga la última configuración válida y reanuda las automatizaciones habilitadas.

```mermaid
sequenceDiagram
    actor Alumno
    participant UI as PWA
    participant Transport as DeviceTransport
    participant Firmware as Firmware ESP32

    Alumno->>UI: Elige Iniciar
    UI->>Transport: safe_mode enabled=false
    Transport->>Firmware: Comando JSON
    Firmware-->>Transport: ok=true
    Transport-->>UI: Confirmación
    Note over Firmware: Ejecuta Config de forma autónoma
    opt Se pierde el enlace USB o Wi-Fi
        UI-->>Alumno: Monitoreo no disponible
        Note over Firmware: La automatización continúa
    end
    opt Se reinicia el ESP32
        Firmware->>Firmware: Cargar última Config válida
        Firmware->>Firmware: Reanudar automatizaciones habilitadas
    end
```

## Flasheo desde la PWA

El build genera un flasher explícito con las imágenes de firmware versionadas y empaquetadas para uso offline. Verifica los hashes de los artefactos, detecta el chip, solicita confirmación, reporta progreso y permite reintentar manualmente tras guiar al usuario para mantener BOOT. No flashea automáticamente ante incompatibilidad; la persona usuaria puede iniciar manualmente una actualización o reflashear la versión actual desde la pantalla Firmware. Usa `eraseAll:false` y no escribe en la región de LittleFS. En C3 y C6 la tabla reservaba demasiado poco espacio para una aplicación con Wi-Fi; se usa una única partición de fábrica para firmware (la actualización es por USB desde la PWA, no OTA), manteniendo intactos los offsets de LittleFS, NVS y coredump para conservar los datos existentes.

Después del flasheo la PWA reconecta y verifica versión/esquema. No envía ni inicia el proyecto automáticamente. Si la configuración existente es compatible y habilitada, el firmware la reanuda al arrancar.

## Secuencia: probar periféricos y observar el proyecto

La PWA usa `DeviceTransport` para las pruebas individuales y el control manual de componentes. Las lecturas y los cambios de actuadores siguen el mismo contrato JSON tanto por USB como por Wi-Fi local.

```mermaid
sequenceDiagram
    actor Alumno
    participant UI as PWA
    participant Transport as DeviceTransport
    participant Firmware as Firmware ESP32
    participant Peripheral as Sensor o actuador

    Alumno->>UI: Solicita probar un componente
    UI->>Transport: read_sensor o test_actuator
    Transport->>Firmware: Comando JSON
    Firmware->>Peripheral: Leer o aplicar valor
    Peripheral-->>Firmware: Lectura o estado
    Firmware-->>Transport: Respuesta JSON
    Transport-->>UI: Resultado
    UI-->>Alumno: Mostrar lectura o confirmar acción

    loop Mientras esté conectado y sincronizado
        UI->>Transport: get_runtime_state
        Transport->>Firmware: Consultar botón estable y salida lógica del LED
        Firmware-->>Transport: buttonPressed + ledOn
        Transport-->>UI: Actualizar tablero visual
        UI-->>Alumno: Mostrar estado de botón y LED
    end
```

`set_config`, `get_config_hash`, `test_actuator`, `read_sensor`, `get_runtime_state` y `safe_mode` están implementados para el botón y el LED. `stream_sensors` y los periféricos posteriores todavía no están implementados.

## Errores, seguridad y estado visible

- La PWA distingue entre permiso denegado, navegador sin Web Serial, puerto no disponible, desconexión, timeout, respuesta inválida y error del firmware.
- La conexión Wi-Fi local valida IPv4 privada, requiere el permiso del navegador y firma los comandos; no cifra el tráfico HTTP ni sustituye la configuración inicial USB.
- Una única concesión de controlador evita escrituras simultáneas desde varias pestañas o conexiones; el takeover solo se admite de forma explícita por USB.
- “Conectado” debe significar claramente si el puerto está abierto, si el firmware respondió y si el protocolo/esquema son compatibles; no conviene reducir esos estados a una sola etiqueta.
- Los errores deben orientar al alumno con una acción posible, sin ocultar el código técnico útil para diagnóstico.
- Los pines se recomiendan y validan desde el esquema común; no se prueban automáticamente. Los pines prohibidos, de solo entrada y de strapping se tratan según las reglas del contrato.
- La PWA no ofrece modo de demostración ni conexión de placa virtual; los transportes mock se reservan para pruebas automatizadas.

## Estado de implementación

| Capacidad | Estado |
|---|---|
| PWA con conexión USB por Web Serial | Implementada; uso físico requiere prueba HIL |
| Comunicación normal por Wi-Fi local con emparejamiento y control exclusivo | Implementada; validar en una red local y navegador compatible |
| Biblioteca local, borradores, importación/exportación | Implementadas; guardado persistente en el navegador |
| Perfiles locales, propiedad de proyectos y edición de avatar | Implementados; sin autenticación ni sincronización |
| Tablero visual con arrastre, conexiones GPIO y validación de pines | Implementado para botón y LED |
| Estado visual en vivo de botón y LED | Implementado mediante `get_runtime_state` por serie |
| Pruebas de componentes en ESP32 | Implementadas en PWA; validar en hardware compatible |
| Protocolo `ping`, `get_status`, configuración y pruebas de periféricos | Implementado para el caso MVP |
| `toggle_led`, `get_config_hash` y sincronización | Implementados; E2E con transporte virtual interno |
| Persistencia atómica `/config.json` y recuperación | Implementadas en firmware |
| Inicio/pausa, antirrebote y ejecución autónoma | Implementados; pruebas nativas y build ESP32 |
| Flasheo web con imágenes offline y preservación de LittleFS | Implementado; validación en placa física pendiente |
| E2E del recorrido educativo y sincronización | Implementadas; no sustituyen prueba HIL |
| Editores de bloques y código | Posteriores al MVP |

## Referencias

- [README del proyecto](../README.md): experiencia prevista y recorrido del alumno.
- [Contrato de protocolo y esquema](./protocol-and-schema.md): fuente de verdad para comandos, configuración y pines.
- [Especificación funcional del MVP](./specs/aulabot-mvp/spec.md): reglas y criterios de aceptación.
- [Tareas SDD del MVP](./specs/aulabot-mvp/tasks.md): desglose implementable.
- [Guía de pruebas del ESP32](./testing-esp32.md): herramientas y comandos de validación.
