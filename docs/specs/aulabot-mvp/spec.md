# AulaBot — Especificación funcional del MVP

**Estado:** MVP implementado; falta validación HIL del flasheo y la transferencia en una placa física.  
**Audiencia:** producto y desarrollo.  
**Producto:** PWA educativa en español para alumnos de 8–14 años; el docente facilita, sin cuenta ni rol especial en el MVP.

Esta especificación concreta el primer recorrido implementable de AulaBot. La visión ampliada y su evolución están resumidas en [README.md](../../../README.md); los límites entre PWA, esquema y ESP32 están en [architecture.md](../../architecture.md). El contrato fuente para los mensajes y `Config` está en [protocol-and-schema.md](../../protocol-and-schema.md).

## 1. Objetivo

Permitir que un alumno cree un proyecto local, arme y pruebe un circuito sencillo de botón y LED, cree una automatización con un formulario, la pruebe en un simulador o en un ESP32 compatible y, cuando use hardware real, guarde e inicie la configuración sin usar una terminal.

El proyecto local es la fuente de verdad editable. El ESP32 recibe una copia de `Config` en `/config.json` y ejecuta de forma autónoma la última configuración válida habilitada.

## 2. Estado actual y alcance

| Capacidad | Estado |
|---|---|
| Conexión Web Serial y modo virtual | Implementados; hardware real requiere prueba HIL |
| Biblioteca local, borradores e importación/exportación | Implementados |
| Asistente de circuito y formulario botón/LED | Implementados |
| Pruebas individuales por serie | Implementadas para botón y LED |
| `toggle_led`, `set_config` y `get_config_hash` | Implementados para el caso MVP |
| Simulación funcional botón/LED y antirrebote | Implementada; pruebas unitarias y E2E |
| Flasheo PWA con artefactos offline y guía BOOT | Implementado; falta verificar en placa |
| Persistencia, hash, inicio/pausa y ejecución autónoma | Implementados; build y pruebas nativas |

### Incluido en el MVP

- Biblioteca local con varios proyectos, guardado automático incluso de borradores incompletos, importación/exportación y operaciones básicas.
- Asistente para iniciar un proyecto vacío y construir una actividad de botón + LED.
- Selección editable de pines sugeridos, validación de seguridad y guía de cableado.
- Pruebas independientes de los dos periféricos.
- Un formulario guiado para crear una regla: **al presionar el botón, alternar el LED**.
- Simulador funcional y modo ESP32 físico intercambiables sin alterar el proyecto.
- Envío explícito de `Config`, indicador de sincronización, inicio y pausa separados.
- Instalación/actualización de firmware desde la PWA con un binario precompilado incluido y disponible offline.
- Uso local sin cuentas, backend ni sincronización en la nube.

### Fuera del MVP

- Periféricos distintos de botón y LED en la experiencia de autoría.
- Editor de bloques y editor de código; se planifican después del formulario.
- Priorización de la incorporación de servo, ultrasonido, DHT, buzzer y pantalla I2C.
- Lectura/importación de la configuración completa desde el ESP32.
- Cuentas, roles diferenciados, nube o colaboración entre dispositivos.
- Flasheo automático al detectar incompatibilidad; el flasheo siempre requiere una acción explícita.

## 3. Actor, principios y límites de UX

### Alumno

El alumno puede crear proyectos, seguir el asistente, conectar o simular componentes, construir una automatización y ejecutar el circuito. La interfaz usa español sencillo, pasos visibles y errores accionables. No debe requerir terminal.

### Docente

Ayuda a preparar la placa y el circuito y acompaña al alumno. El MVP no tiene autenticación, permisos diferenciados ni un panel docente.

### Principios

- Separar “puerto abierto”, “firmware compatible”, “configuración sincronizada” y “automatización en ejecución”; no resumirlos como un solo estado “Conectado”.
- No escanear ni forzar pines. Mostrar recomendaciones editables y validar cada selección con `checkPin` y el contrato de pines.
- Guardar trabajo local aunque esté incompleto; bloquear solo las acciones que requieren un `Config` válido.
- El modo simulado debe reproducir el comportamiento observable del circuito y usar el mismo contrato/configuración que el modo físico.
- Cargar una configuración y ejecutarla son acciones distintas.
- La desconexión USB detiene el monitoreo de la PWA, no la automatización que ya corre en el ESP32.

## 4. Navegación y recorrido principal

```mermaid
flowchart TD
    A["Biblioteca local"] --> B{"¿Qué quiere hacer?"}
    B -->|Crear| C["Proyecto vacío y asistente"]
    B -->|Continuar| C
    B -->|Importar| D["Validar archivo de proyecto"]
    D -->|Correcto| A
    D -->|Error| D1["Explicar error; no reemplazar proyectos"]
    C --> E["Agregar botón y LED"]
    E --> F["Elegir pines sugeridos o cambiar"]
    F --> G["Seguir diagrama de cableado"]
    G --> H["Probar botón y LED por separado"]
    H --> I["Crear regla con formulario"]
    I --> J["Validar Config"]
    J -->|Incompleto o inválido| I
    J -->|Válido| K{"¿Dónde probar?"}
    K -->|Simulador| L["Probar comportamiento botón → LED"]
    K -->|ESP32| M["Conectar y verificar firmware"]
    M -->|Incompatible| N["Paso de actualización explícita"]
    N --> O["Reiniciar y verificar firmware"]
    O --> M
    M -->|Compatible| P["Comparar configHash"]
    P --> Q["Revisar resumen y confirmar envío"]
    Q --> R["Enviar Config; placa queda pausada"]
    R --> S["Iniciar explícitamente"]
    S --> T["Observar estado y pausar"]
```

## 5. Comportamiento por pantalla

### 5.1 Biblioteca de proyectos

- Muestra los proyectos locales por nombre y permite **crear**, **continuar**, **renombrar** y **eliminar**.
- Un proyecto nuevo tiene nombre y comienza vacío; el nombre del proyecto se copia inicialmente a `config.device.name`, pero después son campos independientes.
- Los cambios se guardan automáticamente en el almacenamiento persistente del navegador, también cuando el borrador aún no pasa la validación del esquema.
- Eliminar un proyecto requiere confirmación. Solo elimina la copia local; no borra ni modifica la configuración de una placa.
- La PWA funciona offline una vez instalada/cargados sus recursos. No hay cuentas ni nube.

### 5.2 Importar y exportar

El archivo de proyecto es un contenedor versionado, distinto del objeto que recibe el firmware:

El siguiente ejemplo abrevia el contenido de `config`; un archivo real debe incluir todos los campos requeridos y validar contra el esquema.

```json
{
  "format": "aulabot-project",
  "formatVersion": 1,
  "projectId": "uuid",
  "projectName": "Botón y LED",
  "createdAt": "2026-12-13T00:00:00.000Z",
  "updatedAt": "2026-12-13T00:00:00.000Z",
  "config": {
    "schemaVersion": "1.0",
    "device": {},
    "peripherals": [],
    "automations": []
  }
}
```

- La exportación conserva el nombre, metadatos y `Config`; al ESP32 solo se envía `config`.
- La importación valida formato, versión y contenido. Los borradores incompletos se pueden importar y corregir, pero no enviar.
- Si ya existe un proyecto con el mismo nombre, se conservan ambos y se solicita o propone un nombre diferente; no se sobrescribe silenciosamente.
- El formato exacto del archivo de proyecto es independiente de `schemaVersion` del firmware.

### 5.3 Asistente de circuito

- El asistente crea un proyecto vacío y guía a agregar **un botón** y **un LED**. No precarga la automatización resuelta.
- GPIO0 es la recomendación inicial para la señal del botón (BOOT en muchas placas ESP32 DevKit/WROOM) y GPIO2 para la señal del LED integrado en placas compatibles. Se pueden cambiar por pines compatibles. Ambos son pines de arranque especiales y debe mostrarse la advertencia correspondiente; mantener GPIO0 bajo durante un reinicio puede activar el modo de programación.
- Cableado esperado: LED con resistencia en serie y botón entre GPIO y GND usando pull-up interno. El botón es activo en bajo.
- La guía actualiza el diagrama cuando cambian los pines.
- Si el pin es inválido, está ocupado o es incompatible con la dirección, se explica la corrección y no se permite validar/enviar.
- Nunca se escanean pines ni se seleccionan por fuerza. Se aplican las reglas de [protocol-and-schema.md](../../protocol-and-schema.md).

### 5.4 Prueba individual

- Antes de crear una regla, el alumno puede probar cada componente.
- Botón: mostrar visualmente cuándo está presionado.
- LED: ofrecer controles manuales para encenderlo y apagarlo.
- Simulador: el alumno pulsa un botón virtual; el LED virtual muestra su estado.
- ESP32: las pruebas usan comandos del protocolo. Un comando no implementado produce un error accionable, no una confirmación simulada.

### 5.5 Formulario de automatización

- La regla no está creada de antemano. El alumno la construye con controles guiados y opciones filtradas por los periféricos del proyecto.
- En el MVP hay una automatización editable en la UI:
  - **Cuando:** el botón pasa a presionado.
  - **Hacer:** alternar el estado del LED.
- Cada pulsación estable produce como máximo una alternancia. El LED comienza apagado después de cargar/iniciar un proyecto nuevo.
- El formulario produce la acción aditiva `toggle_led` con un destino LED válido.
- Los bloques y el código son etapas posteriores; deben editar el mismo `Config`, no crear formatos distintos.

### 5.6 Simulador funcional

- Se puede elegir el simulador para un proyecto existente y cambiar después a un ESP32 sin alterar el proyecto.
- El simulador recibe el mismo `Config` validado y mantiene la misma semántica de trigger, acción, estado inicial y antirrebote (50 ms).
- Presenta una representación interactiva del botón y el LED. No afirma que haya hardware conectado.
- Las pruebas de conformidad compartidas verifican que las mismas entradas produzcan las mismas salidas observables en simulador y firmware.

### 5.7 Conexión y compatibilidad del ESP32

- La conexión física usa Web Serial en un navegador compatible (Chrome/Edge de escritorio), mediante una acción explícita del usuario.
- Tras abrir el puerto, la PWA verifica `ping` y consulta `get_status`. Un puerto abierto no prueba que el firmware sea AulaBot.
- Si Web Serial no está disponible, se ofrece simulación con explicación.
- Si la placa no responde o informa firmware/esquema incompatible, se bloquea el envío del proyecto y se ofrece el paso **Actualizar firmware**.
- `get_config_hash` compara la configuración activa sin transferir su contenido. `get_config` no forma parte del flujo MVP.

### 5.8 Flasheo desde la PWA

- La PWA empaqueta una imagen de firmware precompilada, versionada y disponible offline.
- El flasheo se inicia solo desde una acción explícita con información de la placa y una confirmación.
- Si la conexión no entra en modo de arranque, la PWA explica cómo mantener BOOT y permite un reintento manual; no reintenta en bucle.
- No se borra LittleFS por defecto. Si una operación requiere borrarlo, se advierte y se pide confirmación; el proyecto local permanece disponible para recargar.
- Al terminar se reconecta y verifica la versión. La PWA regresa al proyecto; no envía ni inicia automáticamente su configuración.

### 5.9 Enviar, iniciar y observar

- La PWA valida estructura, pines, duplicados, límites y referencias antes de ofrecer el envío.
- Antes de reemplazar la configuración activa muestra proyecto, placa y estado de compatibilidad; exige confirmación.
- `set_config` persiste `/config.json` atómicamente y deja la ejecución pausada. Responde con `configHash`.
- La PWA consulta `get_config_hash` para mostrar **sincronizada**, **pendiente de envío** o **no verificable**. Una huella no equivale a leer/editar la configuración de la placa.
- **Iniciar** y **Pausar** son acciones explícitas y separadas. Al reiniciar, el firmware reanuda la última configuración válida con automatizaciones habilitadas.
- Si se desconecta el USB durante la ejecución, la placa continúa y la PWA marca que ya no recibe monitoreo.

## 6. Modelo de datos y protocolo del MVP

- Una biblioteca local guarda varios proyectos. Cada proyecto contiene metadatos y un `Config`.
- Formulario, bloques y código futuros editan el mismo `Config`, validado con `packages/schema`.
- La configuración enviada al firmware sigue teniendo `schemaVersion: "1.0"`.
- `toggle_led` amplía de forma aditiva las acciones existentes; solo admite un periférico LED con rol actuador.
- El trigger `reading_changed` admite lecturas numéricas y booleanas; los botones producen un evento booleano estable tras el antirrebote.
- `get_config_hash` expone una huella SHA-256 de los bytes compactos persistidos, sin devolver el contenido de `/config.json`.
- `set_config` valida y persiste atómicamente; no inicia por sí solo. `safe_mode` pausa/reanuda.
- Estos cambios aditivos de contrato están implementados y cubiertos por pruebas TypeScript/C++; la prueba de hardware no se ejecutó durante esta implementación.

## 7. Validaciones, errores y estados

| Situación | Comportamiento esperado |
|---|---|
| Proyecto incompleto | Se guarda localmente; se indican pasos pendientes y se bloquean validación/envío. |
| Pin prohibido, ocupado o incompatible | Se marca el componente/pin y se ofrece corregirlo; no se escanea ni fuerza otra opción. |
| Navegador sin Web Serial o permiso denegado | Explicar la limitación y ofrecer simulador. |
| Puerto abierto sin `ping` o sin firmware esperado | Indicar que conexión serie no equivale a firmware listo y llevar a diagnóstico/preparación. |
| Firmware/schema incompatible | Bloquear envío; ofrecer actualización explícita. |
| Archivo importado malformado o de versión desconocida | No alterar biblioteca; indicar el problema. |
| Colisión de nombre al importar | Conservar ambos proyectos y pedir/proponer un nuevo nombre. |
| Configuración inválida | Mantener el borrador local y señalar errores corregibles. |
| Envío rechazado o escritura fallida | Conservar proyecto local, mostrar código/detalle útil y no afirmar sincronización. |
| Hash distinto o no disponible | Mostrar no sincronizado/no verificable; nunca afirmar que la placa tiene la última versión. |
| Desconexión durante ejecución | Marcar telemetría no disponible; la automatización activa del ESP32 continúa. |
| Flasheo requiere BOOT o falla | Mostrar instrucciones y permitir reintento controlado; conservar proyectos locales. |

## 8. Criterios de aceptación

1. Un alumno puede crear un proyecto vacío, nombrarlo y encontrarlo luego en la biblioteca local.
2. Los cambios se guardan automáticamente aunque el borrador todavía sea inválido o incompleto.
3. La PWA se puede usar offline después de instalar/cargar sus recursos; incluye los recursos del simulador y firmware acordados.
4. El asistente crea un circuito de botón y LED, recomienda GPIO0 para el botón y GPIO2 para el LED integrado en placas compatibles, y permite cambiar pines con validación segura y advertencia de pines de arranque.
5. El alumno puede probar botón y LED por separado antes de crear la automatización.
6. El formulario crea la regla botón presionado → `toggle_led`; el LED inicia apagado y una pulsación estable genera una sola alternancia.
7. El simulador reproduce el comportamiento del `Config` del MVP y supera los mismos casos de conformidad que el ESP32.
8. Las variantes simulador/ESP32 no cambian el proyecto ni crean configuraciones divergentes.
9. Antes de enviar al hardware, la PWA detecta firmware incompatible, bloquea el envío y permite abrir el paso explícito de flasheo.
10. El flasheo usa el binario incluido, presenta progreso y guía BOOT si hace falta; no borra LittleFS sin advertir y confirmar.
11. Tras flashear, la PWA verifica firmware y no envía ni inicia automáticamente la configuración.
12. El envío exige validación y confirmación; guarda la configuración, informa su hash y deja la automatización pausada.
13. Iniciar/Pausar son acciones distintas; la automatización activa continúa en la placa al desconectar USB y se reanuda tras reiniciar.
14. Un hash coincidente indica configuración sincronizada; ante hash distinto o no verificable, la UI nunca afirma sincronización.
15. La exportación e importación conservan proyectos y borradores; un nombre repetido no reemplaza datos existentes.
16. Un alumno puede completar y probar el flujo sin terminal tanto en simulador como en un ESP32 compatible, guardar/exportar el proyecto y comprender el estado de sincronización.

## 9. Decisiones para etapas posteriores

- Incorporar editor de bloques y después editor de código, manteniendo el mismo `Config`.
- Priorizar los demás periféricos del esquema con actividades educativas validadas.
- Decidir si se incorpora lectura completa de `/config.json` desde el dispositivo.
- Definir cuentas/sincronización solo si aparece una necesidad que justifique un backend.
