# Arquitectura de AulaBot

Este documento describe la arquitectura objetivo de AulaBot y separa explícitamente el diseño previsto de lo que ya está implementado. El contrato de configuración y protocolo se mantiene en [protocol-and-schema.md](./protocol-and-schema.md); los flujos funcionales del MVP están en [specs/aulabot-mvp/spec.md](./specs/aulabot-mvp/spec.md).

## Objetivos y límites

- La PWA es la interfaz educativa, guía el montaje y coordina las operaciones con la placa.
- El ESP32 no sirve páginas web: ejecuta el firmware único y la configuración almacenada en `/config.json` (LittleFS).
- Formulario, bloques y código editan el mismo modelo `Config`; no hay tres formatos de automatización.
- La configuración se valida en la PWA y en el firmware antes de aplicarse.
- Toda comunicación serie de la PWA pasa por `SerialTransport`, para poder usar Web Serial o una implementación simulada.
- La PWA mantiene una biblioteca local de proyectos, incluyendo borradores incompletos; enviar a la placa no modifica el proyecto local.
- El simulador funcional y el firmware implementan el mismo contrato y paridad observable para el MVP.
- El flasheo web usa un binario versionado incluido en la PWA; requiere confirmación y no borra LittleFS por defecto.
- La lógica de protocolo que pueda probarse sin hardware permanece en `firmware/esp32-base/lib/core`, sin depender de `Arduino.h`.
- La interfaz nunca escanea ni fuerza pines. La selección de pines se valida con `checkPin` y con las reglas de seguridad del contrato.
- El proyecto no requiere un backend para el flujo local PWA–ESP32 descrito aquí.

## Componentes

El diagrama muestra los componentes actuales y los previstos. Los nodos con **(objetivo)** son responsabilidades de producto todavía no implementadas.

```mermaid
flowchart LR
    subgraph Browser["Navegador del alumno"]
        UI["PWA: inicio y flujo guiado (objetivo)"]
        STORE["Biblioteca local de proyectos (objetivo)"]
        PERIPH["Catálogo y guía de periféricos (objetivo)"]
        EDITORS["Formulario MVP; bloques/código después"]
        APP["Casos de uso: conectar, probar, validar, enviar e iniciar (objetivo)"]
        SCHEMA["packages/schema: Config, validateConfig y checkPin"]
        TRANSPORT["SerialTransport"]
        USB["WebSerialTransport (USB real)"]
        VIRTUAL["Simulador funcional botón/LED (objetivo)"]
        FLASH["Flasher PWA + binario offline (objetivo)"]
        UI --> APP
        UI --> STORE
        STORE --> SCHEMA
        PERIPH --> APP
        EDITORS --> APP
        APP --> SCHEMA
        APP --> TRANSPORT
        TRANSPORT --> USB
        TRANSPORT --> VIRTUAL
        APP --> FLASH
        FLASH --> USB
    end

    subgraph Device["ESP32"]
        LINE["Protocolo línea-JSON"]
        CORE["firmware/esp32-base/lib/core"]
        FS["LittleFS: /config.json"]
        ENGINE["Intérprete de automatizaciones (objetivo)"]
        IO["GPIO: botón con 50 ms antirrebote y LED (MVP)"]
        HASH["SHA-256 de Config persistida (objetivo)"]
        LINE --> CORE
        CORE --> FS
        FS --> ENGINE
        ENGINE --> IO
        FS --> HASH
    end

    USB <-->|"USB serie, 115200 baud"| LINE
    VIRTUAL -. "paridad funcional objetivo" .-> LINE
    SCHEMA -. "contrato compartido" .-> CORE
```

### Responsabilidades

| Componente | Responsabilidad |
|---|---|
| PWA | Presentar el flujo en pasos, explicar el cableado, gestionar proyectos y mostrar estado y errores comprensibles. |
| Biblioteca local | Guardar automáticamente proyectos completos e incompletos, importarlos y exportarlos sin una nube. |
| Editores | El formulario implementa el MVP; bloques y código posteriores modificarán el mismo `Config`. |
| `packages/schema` | Definir tipos y validaciones compartidas para configuración, referencias, límites y pines. |
| `SerialTransport` | Abstraer la lectura y escritura de líneas para que los casos de uso no dependan del navegador ni de un ESP32 físico. |
| `WebSerialTransport` | Conectar con el puerto USB autorizado por el usuario desde un navegador compatible. |
| Simulador | Ejecutar la actividad botón/LED con el mismo `Config` y comportamiento observable que el dispositivo. La demo actual solo simula comandos básicos. |
| Flasher PWA | Escribir el firmware versionado empaquetado offline mediante Web Serial y guiar el modo BOOT cuando haga falta. |
| Firmware | Recibir comandos, informar estado, validar/persistir configuración, calcular la huella, ejecutar automatizaciones y operar GPIO. |
| LittleFS | Mantener `/config.json` en la placa para que la configuración sobreviva al reinicio sin reflashear el firmware. |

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
    ENCODE --> SERIAL["SerialTransport"]
    SERIAL --> ESP["Firmware único"]
    ESP --> STORAGE["LittleFS /config.json"]
```

La PWA debe bloquear la transferencia si la configuración es inválida y ofrecer una corrección accionable. La validación contempla, entre otros puntos, IDs duplicados, referencias a componentes inexistentes, conflictos de pines y límites del esquema. Las reglas de pines y advertencias deben mantenerse alineadas con `checkPin` y con [protocol-and-schema.md](./protocol-and-schema.md).

La biblioteca local de la PWA y `/config.json` en LittleFS son dos copias con propósitos distintos. La primera es editable, guarda varios proyectos y admite borradores incompletos; la segunda es la configuración activa de una placa. El envío no modifica la biblioteca local.

Los archivos de proyecto tienen un contenedor versionado con metadatos y un `Config`. El firmware recibe solo `Config`. `projectName` y `config.device.name` comienzan iguales, pero después pueden cambiar por separado.

## Secuencia: validar y cargar una configuración

Este es el comportamiento objetivo al enviar cambios al ESP32. `set_config` y `get_config_hash` están definidos, pero **todavía no están implementados en el firmware**.

```mermaid
sequenceDiagram
    actor Alumno
    participant UI as PWA
    participant Schema as packages/schema
    participant Transport as SerialTransport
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

La escritura atómica mediante `/config.tmp`, la huella y `get_config_hash` deben implementarse antes de que este flujo sea funcional. La PWA no lee ni importa el contenido completo del ESP32.

## Ciclo de vida y ejecución autónoma

`set_config` solo valida y persiste; deja el firmware pausado. La PWA muestra un botón separado para iniciar y otro para pausar mediante `safe_mode`. Una vez iniciado, el firmware opera sin mantener el USB conectado. Tras reiniciar, carga la última configuración válida y reanuda las automatizaciones habilitadas.

```mermaid
sequenceDiagram
    actor Alumno
    participant UI as PWA
    participant Transport as SerialTransport
    participant Firmware as Firmware ESP32

    Alumno->>UI: Elige Iniciar
    UI->>Transport: safe_mode enabled=false
    Transport->>Firmware: Comando JSON
    Firmware-->>Transport: ok=true
    Transport-->>UI: Confirmación
    Note over Firmware: Ejecuta Config de forma autónoma
    opt Se desconecta el USB
        UI-->>Alumno: Monitoreo no disponible
        Note over Firmware: La automatización continúa
    end
    opt Se reinicia el ESP32
        Firmware->>Firmware: Cargar última Config válida
        Firmware->>Firmware: Reanudar automatizaciones habilitadas
    end
```

## Flasheo desde la PWA

El MVP incluye un flasher explícito con binario precompilado, versionado y empaquetado para uso offline. El flasher verifica la placa, solicita confirmación, reporta progreso y permite reintentar manualmente tras guiar al usuario para mantener BOOT. No flashea automáticamente ante incompatibilidad. LittleFS se preserva salvo que una operación requiera borrarlo; en ese caso se pide confirmación y la biblioteca local mantiene el proyecto para restaurarlo.

Después del flasheo la PWA reconecta y verifica versión/esquema. No envía ni inicia el proyecto automáticamente. Si la configuración existente es compatible y habilitada, el firmware la reanuda al arrancar.

## Secuencia: probar periféricos y observar el proyecto

Una vez que los comandos estén implementados, la PWA usará el mismo transporte para controlar actuadores y consultar sensores. Las lecturas de streaming serán eventos espontáneos del firmware; el cliente debe distinguirlos de las respuestas a comandos.

```mermaid
sequenceDiagram
    actor Alumno
    participant UI as PWA
    participant Transport as SerialTransport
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

    opt Monitoreo continuo
        UI->>Transport: stream_sensors enabled=true
        loop Mientras el monitoreo esté activo
            Firmware-->>Transport: event=sensors con valores
            Transport-->>UI: Evento de telemetría
            UI-->>Alumno: Actualizar lecturas
        end
    end
```

`set_config`, `get_config_hash`, `test_actuator`, `read_sensor`, `stream_sensors` y `safe_mode` están descritos en el protocolo, pero todavía no están implementados en el firmware. El monitoreo y el control real de componentes son, por tanto, parte del objetivo y no de la pantalla actual de prueba de conexión.

## Errores, seguridad y estado visible

- La PWA distingue entre permiso denegado, navegador sin Web Serial, puerto no disponible, desconexión, timeout, respuesta inválida y error del firmware.
- “Conectado” debe significar claramente si el puerto está abierto, si el firmware respondió y si el protocolo/esquema son compatibles; no conviene reducir esos estados a una sola etiqueta.
- Los errores deben orientar al alumno con una acción posible, sin ocultar el código técnico útil para diagnóstico.
- Los pines se recomiendan y validan desde el esquema común; no se prueban automáticamente. Los pines prohibidos, de solo entrada y de strapping se tratan según las reglas del contrato.
- El modo de demostración no debe presentarse como una simulación completa del circuito mientras solo responda a `ping` y `get_status`.

## Estado de implementación

| Capacidad | Estado |
|---|---|
| PWA mínima con conexión USB y transporte virtual | Implementada |
| `ping` y consulta de estado (`get_status`) | Implementados |
| Modelo y esquema compartido para periféricos y automatizaciones | Definidos en `packages/schema` |
| `toggle_led`, `get_config_hash` y sincronización | Propuestos en el contrato, pendientes de implementación |
| Biblioteca local, borradores, importación/exportación y modo offline | Propuestos |
| Asistente de botón/LED, pruebas individuales y formulario | Propuestos para el MVP |
| Simulador funcional con paridad botón/LED | Propuesto; demo actual solo responde a comandos básicos |
| Flasheo web con binario incluido, guía BOOT y conservación de LittleFS | Propuesto |
| Persistencia de configuración en `/config.json` desde `set_config` | Propuesta en el contrato, pendiente de implementación |
| Inicio/pausa, antirrebote y operación autónoma | Propuestos |
| Editores de bloques y código | Posteriores al MVP |

## Referencias

- [README del proyecto](../README.md): experiencia prevista y recorrido del alumno.
- [Contrato de protocolo y esquema](./protocol-and-schema.md): fuente de verdad para comandos, configuración y pines.
- [Especificación funcional del MVP](./specs/aulabot-mvp/spec.md): reglas y criterios de aceptación.
- [Tareas SDD del MVP](./specs/aulabot-mvp/tasks.md): desglose implementable.
- [Guía de pruebas del ESP32](./testing-esp32.md): herramientas y comandos de validación.
