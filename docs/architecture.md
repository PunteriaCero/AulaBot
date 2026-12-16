# Arquitectura de AulaBot

Este documento describe la arquitectura implementada para el MVP y distingue sus límites de las etapas posteriores. El contrato de configuración y protocolo se mantiene en [protocol-and-schema.md](./protocol-and-schema.md); los flujos funcionales del MVP están en [specs/aulabot-mvp/spec.md](./specs/aulabot-mvp/spec.md).

## Objetivos y límites

- La PWA es la interfaz educativa, guía el montaje y coordina las operaciones con la placa.
- La interfaz se monta en React. `LegacyMarkup` conserva las vistas existentes con sus actualizaciones imperativas mientras se migran por componentes; los editores de automatización nuevos son componentes React.
- El ESP32 no sirve páginas web: ejecuta el firmware único y la configuración almacenada en `/config.json` (LittleFS).
- Formulario, Blockly y JSON editan el mismo modelo `Config`; no hay tres formatos de automatización.
- La configuración se valida en la PWA y en el firmware antes de aplicarse.
- Toda comunicación serie de la PWA pasa por `SerialTransport`; la aplicación usa Web Serial y las pruebas automatizadas inyectan un transporte virtual.
- La PWA mantiene una biblioteca local de proyectos, incluyendo borradores incompletos; enviar a la placa no modifica el proyecto local.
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
        UI["PWA: React root y flujo guiado"]
        STORE["Biblioteca local: proyectos y borradores"]
        PERIPH["Tablero visual de circuito botón/LED"]
        EDITORS["Formulario + Blockly + CodeMirror JSON"]
        LEGACY["LegacyMarkup: vistas en migración"]
        APP["Casos de uso: validar, probar, sincronizar e iniciar"]
        SCHEMA["packages/schema: Config, validateConfig y checkPin"]
        TRANSPORT["SerialTransport"]
        USB["WebSerialTransport (USB real)"]
        FLASH["Flasher PWA + imágenes offline"]
        UI --> APP
        UI --> LEGACY
        UI --> STORE
        STORE --> SCHEMA
        PERIPH --> APP
        EDITORS --> APP
        APP --> SCHEMA
        APP --> TRANSPORT
        TRANSPORT --> USB
        APP --> FLASH
        FLASH --> USB
    end

    subgraph Tests["Pruebas automatizadas"]
        VIRTUAL["VirtualSerialTransport (solo tests)"]
    end

    subgraph Device["ESP32"]
        LINE["Protocolo línea-JSON"]
        CORE["firmware/esp32-base/lib/core"]
        FS["LittleFS: /config.json"]
        ENGINE["Runtime de automatización botón/LED"]
        IO["GPIO: botón con 50 ms antirrebote y LED (MVP)"]
        HASH["SHA-256 de Config persistida"]
        LINE --> CORE
        CORE --> FS
        FS --> ENGINE
        ENGINE --> IO
        FS --> HASH
    end

    USB <-->|"USB serie, 115200 baud"| LINE
    VIRTUAL -. "inyección de transporte" .-> TRANSPORT
    SCHEMA -. "contrato compartido" .-> CORE
```

### Responsabilidades

| Componente | Responsabilidad |
|---|---|
| PWA y React | Presentar el flujo en pasos, explicar el cableado, gestionar proyectos y mostrar estado y errores comprensibles. `LegacyMarkup` monta las vistas HTML existentes dentro del ciclo de vida de React sin alterar sus actualizaciones imperativas. |
| Biblioteca local | Guardar automáticamente proyectos completos e incompletos, importarlos y exportarlos sin una nube. |
| Editores | El tablero visual configura periféricos. Cada automatización se edita con formulario, Blockly o JSON (CodeMirror 6) y modifica el mismo `Config`. |
| Borradores de autoría | El JSON en edición se conserva localmente, separado de los proyectos; solo una regla válida actualiza `Config`, y el envío se bloquea mientras haya un borrador inválido. |
| `packages/schema` | Definir tipos y validaciones compartidas para configuración, referencias, límites y pines. |
| `SerialTransport` | Abstraer la lectura y escritura de líneas para Web Serial y permitir que las pruebas automatizadas inyecten un transporte. |
| `WebSerialTransport` | Conectar con el puerto USB autorizado por el usuario desde un navegador compatible. |
| `VirtualSerialTransport` | Transporte en memoria usado solo por pruebas automatizadas; no se ofrece como placa o simulador en la PWA. |
| Flasher PWA | Verificar integridad, escribir las imágenes ESP32 empaquetadas offline mediante Web Serial, reportar progreso y guiar el modo BOOT. |
| Firmware | Recibir comandos, informar estado, validar/persistir el caso MVP, calcular la huella SHA-256, ejecutar la regla y operar GPIO. |
| LittleFS | Mantener `/config.json` en la placa para que la configuración sobreviva al reinicio sin reflashear el firmware. |

## Configuración y editores

`Config` es el modelo compartido entre la interfaz y el firmware. Contiene la información del dispositivo, la lista de periféricos con sus pines y parámetros, y las automatizaciones. `authoringMode` conserva el editor elegido para cada regla; no cambia su significado ni su estructura.

Blockly serializa las construcciones del esquema actual: disparadores `reading_changed`, comparaciones y estado, condiciones AND, acciones ordenadas, RTTTL y esperas. El editor JSON modifica solo una automatización. Valida primero su estructura y luego el `Config` completo con el perfil de placa del proyecto. Los borradores inválidos se guardan en `localStorage` aparte del proyecto; no reemplazan la última configuración válida ni se incluyen en importaciones o exportaciones.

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

Este flujo está implementado en la PWA y el firmware. El E2E verifica la sincronización con el dispositivo virtual; la transferencia a placa física requiere validación HIL adicional.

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

La escritura atómica usa `/config.tmp` y recuperación mediante `/config.bak`. El hash permite verificar la copia activa sin leer la configuración completa desde el ESP32.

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

El build genera un flasher explícito con las imágenes de firmware versionadas y empaquetadas para uso offline. Verifica los hashes de los artefactos, detecta el chip, solicita confirmación, reporta progreso y permite reintentar manualmente tras guiar al usuario para mantener BOOT. No flashea automáticamente ante incompatibilidad; la persona usuaria puede iniciar manualmente una actualización o reflashear la versión actual desde la pantalla Firmware. Usa `eraseAll:false` y no escribe en la región de LittleFS. En C3 y C6 la tabla reservaba demasiado poco espacio para una aplicación con Wi-Fi; se usa una única partición de fábrica para firmware (la actualización es por USB desde la PWA, no OTA), manteniendo intactos los offsets de LittleFS, NVS y coredump para conservar los datos existentes.

Después del flasheo la PWA reconecta y verifica versión/esquema. No envía ni inicia el proyecto automáticamente. Si la configuración existente es compatible y habilitada, el firmware la reanuda al arrancar.

## Secuencia: probar periféricos y observar el proyecto

La PWA usa `SerialTransport` para las pruebas individuales y el control manual de componentes. El MVP consulta el estado del botón bajo demanda; el streaming queda para una etapa posterior.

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
- “Conectado” debe significar claramente si el puerto está abierto, si el firmware respondió y si el protocolo/esquema son compatibles; no conviene reducir esos estados a una sola etiqueta.
- Los errores deben orientar al alumno con una acción posible, sin ocultar el código técnico útil para diagnóstico.
- Los pines se recomiendan y validan desde el esquema común; no se prueban automáticamente. Los pines prohibidos, de solo entrada y de strapping se tratan según las reglas del contrato.
- La PWA no ofrece modo de demostración ni conexión de placa virtual; los transportes mock se reservan para pruebas automatizadas.

## Estado de implementación

| Capacidad | Estado |
|---|---|
| PWA con conexión USB por Web Serial | Implementada; uso físico requiere prueba HIL |
| React root con compatibilidad de vistas | Implementado; `LegacyMarkup` conserva las vistas y actualizaciones imperativas existentes durante su migración a componentes |
| Biblioteca local, borradores, importación/exportación | Implementadas; guardado persistente en el navegador |
| Tablero visual con arrastre, conexiones GPIO y validación de pines | Implementado para botón y LED |
| Estado visual en vivo de botón y LED | Implementado mediante `get_runtime_state` por serie |
| Pruebas de componentes en ESP32 | Implementadas en PWA; validar en hardware compatible |
| Protocolo `ping`, `get_status`, configuración y pruebas de periféricos | Implementado para el caso MVP |
| `toggle_led`, `get_config_hash` y sincronización | Implementados; E2E con transporte virtual interno |
| Persistencia atómica `/config.json` y recuperación | Implementadas en firmware |
| Inicio/pausa, antirrebote y ejecución autónoma | Implementados; pruebas nativas y build ESP32 |
| Flasheo web con imágenes offline y preservación de LittleFS | Implementado; validación en placa física pendiente |
| E2E del recorrido educativo y sincronización | Implementadas; no sustituyen prueba HIL |
| Editor de automatizaciones en Blockly y JSON | Implementados por regla; validan el modelo compartido y protegen los borradores inválidos |

## Referencias

- [README del proyecto](../README.md): experiencia prevista y recorrido del alumno.
- [Contrato de protocolo y esquema](./protocol-and-schema.md): fuente de verdad para comandos, configuración y pines.
- [Especificación funcional del MVP](./specs/aulabot-mvp/spec.md): reglas y criterios de aceptación.
- [Tareas SDD del MVP](./specs/aulabot-mvp/tasks.md): desglose implementable.
- [Guía de pruebas del ESP32](./testing-esp32.md): herramientas y comandos de validación.
