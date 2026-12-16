# AulaBot — Especificación funcional del MVP

**Estado:** MVP implementado; falta validación HIL del flasheo y la transferencia en una placa física.  
**Audiencia:** producto y desarrollo.  
**Producto:** PWA educativa en español para alumnos de 8–14 años; el docente facilita, sin cuenta ni rol especial en el MVP.

Esta especificación concreta el primer recorrido implementable de AulaBot. La visión ampliada y su evolución están resumidas en [README.md](../../../README.md); los límites entre PWA, esquema y ESP32 están en [architecture.md](../../architecture.md). El contrato fuente para los mensajes y `Config` está en [protocol-and-schema.md](../../protocol-and-schema.md).

## 1. Objetivo

Permitir que un alumno cree un proyecto local, arme un circuito sencillo de botón y LED, observe su estado con una ESP32 compatible y, opcionalmente, cree una automatización con formulario, bloques o JSON para guardar e iniciar la configuración sin usar una terminal.

El proyecto local es la fuente de verdad editable. El ESP32 recibe una copia de `Config` en `/config.json` y ejecuta de forma autónoma la última configuración válida habilitada.

## 2. Estado actual y alcance

| Capacidad | Estado |
|---|---|
| Conexión Web Serial | Implementada; hardware real requiere prueba HIL |
| Biblioteca local, borradores e importación/exportación | Implementados |
| Tablero visual de circuito y editor de automatización | Implementados |
| Edición por regla en formulario, Blockly y JSON | Implementada; los tres modos validan el mismo `Config` |
| Estado de componentes por serie | Implementado en la pantalla Circuito cuando la placa está conectada y sincronizada |
| `toggle_led`, `set_config` y `get_config_hash` | Implementados para el caso MVP |
| Flasheo PWA con artefactos offline y guía BOOT | Implementado; falta verificar en placa |
| Persistencia, hash, inicio/pausa y ejecución autónoma | Implementados; build y pruebas nativas |

### Incluido en el MVP

- Biblioteca local con varios proyectos, guardado automático incluso de borradores incompletos, importación/exportación y operaciones básicas.
- Tablero para agregar y arrastrar botón + LED, conectar terminales de señal a GPIO y guardar la distribución local.
- Pines iniciales seguros (GPIO26 para botón, GPIO25 para LED), validación de seguridad y guía de cableado.
- Estado automático del botón y LED en la pantalla Circuito cuando la placa está conectada y sincronizada.
- Una guía contextual no bloqueante para el próximo paso del proyecto.
- Una receta opcional **al presionar el botón, alternar el LED**, creada solo tras una acción explícita, y un editor para configurar varias reglas, condiciones y acciones.
- Tres modos por automatización: formulario, Blockly para las construcciones del esquema actual y JSON con CodeMirror 6. El modo seleccionado se conserva en `authoringMode`.
- Borradores JSON locales separados del proyecto. Mientras el borrador sea inválido, se conserva la última regla válida y no se permite sincronizar; tampoco se puede cambiar a Blockly si el contenido no se representa sin pérdida.
- Envío explícito de `Config`, indicador de sincronización y un control Iniciar/Pausar basado en el estado informado por el ESP32.
- Instalación/actualización de firmware desde la PWA con un binario precompilado incluido y disponible offline.
- Uso local sin cuentas, backend ni sincronización en la nube.

### Fuera del MVP

- Periféricos distintos de botón y LED en la experiencia de autoría.
- Priorización de la incorporación de servo, ultrasonido, DHT, buzzer y pantalla I2C.
- Lectura/importación de la configuración completa desde el ESP32.
- Cuentas, roles diferenciados, nube o colaboración entre dispositivos.
- Flasheo automático al detectar incompatibilidad; el flasheo siempre requiere una acción explícita.
- Simulador funcional botón/LED y conexión de placa virtual como opciones para el usuario. `VirtualSerialTransport` se conserva únicamente para pruebas automatizadas.

## 3. Actor, principios y límites de UX

### Alumno

El alumno puede crear proyectos, seguir el asistente, conectar componentes a una ESP32 compatible, construir una automatización y ejecutar el circuito. La interfaz usa español sencillo, pasos visibles y errores accionables. No debe requerir terminal.

### Docente

Ayuda a preparar la placa y el circuito y acompaña al alumno. El MVP no tiene autenticación, permisos diferenciados ni un panel docente.

### Principios

- Separar “puerto abierto”, “firmware compatible”, “configuración sincronizada” y “automatización en ejecución”; no resumirlos como un solo estado “Conectado”.
- No escanear ni forzar pines. Mostrar recomendaciones editables y validar cada selección con `checkPin` y el contrato de pines.
- Guardar trabajo local aunque esté incompleto; bloquear solo las acciones que requieren un `Config` válido.
- La prueba funcional requiere una ESP32 compatible; la aplicación no ofrece un simulador ni una opción de placa virtual.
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
    G --> H{"¿Agregar automatización?"}
    H -->|Opcional| I["Crear regla con formulario"]
    H -->|No| M["Conectar y verificar ESP32"]
    I --> M
    M -->|Incompatible| N["Actualizar desde Firmware"]
    N --> O["Verificar firmware y almacenamiento"]
    O --> M
    M -->|Compatible| P["Comparar configHash"]
    P -->|Pendiente| Q["Confirmar y sincronizar Config"]
    Q --> R["Observar componentes en Circuito"]
    P -->|Sincronizada| R
    R --> S["Iniciar/Pausar si hay regla habilitada"]
```

## 5. Comportamiento por pantalla

### 5.1 Biblioteca de proyectos

- Muestra los proyectos locales por nombre y permite **crear**, **abrir** e **importar**.
- Cada tarjeta tiene un menú de tres puntos con **renombrar proyecto**, **exportar JSON** y **eliminar**.
- Un proyecto nuevo tiene nombre y comienza vacío; el nombre del proyecto se copia inicialmente a `config.device.name`, pero después son campos independientes.
- Los cambios se guardan automáticamente en el almacenamiento persistente del navegador, también cuando el borrador aún no pasa la validación del esquema.
- Eliminar un proyecto requiere confirmación. Solo elimina la copia local; no borra ni modifica la configuración de una placa.
- El nombre del dispositivo se edita dentro del proyecto porque forma parte de `config.json`; cambiarlo deja la configuración pendiente de sincronización.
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
- El tablero recomienda GPIO26 para la señal del botón y GPIO25 para el LED, y permite reconectarlos a pines compatibles. Los pines de arranque se identifican con una advertencia; los GPIO prohibidos o incompatibles no se pueden seleccionar.
- Cableado esperado: LED con resistencia en serie y botón entre GPIO y GND usando pull-up interno. El botón es activo en bajo.
- El tablero actualiza los cables cuando cambian las conexiones y muestra el estado reportado por la placa cuando está conectada y sincronizada.
- Si el pin es inválido, está ocupado o es incompatible con la dirección, se explica la corrección y no se permite validar/enviar.
- En pantallas estrechas, la selección por terminal y GPIO ofrece una alternativa al diagrama; utiliza la misma validación de pines y no escanea ni fuerza GPIO.
- Nunca se escanean pines ni se seleccionan por fuerza. Se aplican las reglas de [protocol-and-schema.md](../../protocol-and-schema.md).

### 5.4 Estado en vivo del circuito

- Circuito es la pantalla principal del proyecto; no hay un paso obligatorio de prueba.
- Una guía contextual recomienda el próximo paso, pero no bloquea la edición ni exige conectar una placa para diseñar.
- El resumen visual conserva separados los estados de conexión, compatibilidad, sincronización y ejecución.
- Con la placa conectada y el hash de configuración sincronizado, el tablero muestra automáticamente si el botón está presionado y si el LED está encendido.
- Sin conexión o sincronización vigente, el diagrama y las conexiones siguen disponibles, pero no se presenta telemetría como estado actual.

### 5.5 Formulario de automatización

- La sección **Automatizaciones** es opcional y accesible desde la navegación del proyecto; no bloquea el uso del circuito.
- La receta no está creada de antemano. Si el proyecto tiene un botón y un LED, el alumno puede elegir crearla explícitamente:
  - **Cuando:** se presiona el botón.
  - **Hacer:** alternar el estado del LED.
- La receta se presenta resumida; sus opciones avanzadas y el editor completo siguen disponibles. El editor permite varias reglas, condiciones y acciones filtradas por los periféricos del proyecto.
- Cada pulsación estable produce como máximo una alternancia. El LED comienza apagado después de cargar/iniciar un proyecto nuevo.
- El formulario produce la acción aditiva `toggle_led` con un destino LED válido.
- Formulario, Blockly y JSON editan la misma automatización del `Config`; ningún modo crea un formato de configuración alternativo.
- Blockly permite crear y editar cada tipo de trigger, condición y acción admitido por el esquema actual.
- El editor JSON opera sobre una sola automatización. Un JSON inválido o con campos no admitidos permanece como borrador local, no modifica el último `Config` válido y bloquea la sincronización.
- Cambiar de modo conserva la selección. No se permite pasar a bloques si la automatización no puede representarse sin perder contenido.

### 5.10 Recursos docentes

- La pantalla docente ofrece un enlace directo a la planificación anual.
- El resumen curricular y la advertencia sobre requisitos jurisdiccionales permanecen visibles; el desarrollo y las fuentes oficiales se pueden desplegar sin perderse.

### 5.6 Conexión y compatibilidad del ESP32

- La conexión física usa Web Serial en un navegador compatible (Chrome/Edge de escritorio), mediante una acción explícita del usuario.
- Tras abrir el puerto, la PWA verifica `ping` y consulta `get_status`. Un puerto abierto no prueba que el firmware sea AulaBot.
- Si Web Serial no está disponible, se explica que se requiere un navegador compatible para conectar la placa.
- Si la placa no responde, se informa un error de conexión. Si informa firmware o esquema incompatible, se bloquea el envío del proyecto. Cuando la versión de firmware o esquema no coincide con lo requerido y la familia detectada coincide con el perfil seleccionado, se muestra un aviso no bloqueante con acceso a la pantalla de Firmware; el aviso puede cerrarse hasta la próxima conexión. No se muestra por un perfil reportado incompatible ni por un error de conexión.
- `get_config_hash` compara la configuración activa sin transferir su contenido y sigue siendo el mecanismo para mostrar sincronización.
- En la biblioteca, si hay un ESP32 compatible conectado, se resaltan con borde e insignia **En ESP32** los proyectos guardados cuya configuración coincide con el hash instalado. Si varios proyectos tienen la misma configuración, se resaltan todos; el dispositivo no conserva un ID o nombre de proyecto. Sin conexión compatible o sin coincidencia, no se marca ningún proyecto.
- Si el ESP32 compatible tiene una configuración cargada cuyo hash no coincide con ningún proyecto guardado, **Mis proyectos** ofrece descargarla explícitamente en una tarjeta del mismo tamaño que las tarjetas de proyecto, con contenido visual diferenciado; se ofrece incluso si la biblioteca está vacía. La PWA lee y valida `get_config`, crea un proyecto nuevo con el nombre de dispositivo (añade un sufijo si ya existe), no sobrescribe proyectos y permanece en la biblioteca, donde el nuevo proyecto queda resaltado. La descarga no modifica el ESP32.
- El diálogo de información del dispositivo usa `get_config` para leer la configuración instalada cuando `configLoaded` es verdadero; la lectura no modifica la placa.

### 5.7 Flasheo desde la PWA

- La PWA empaqueta una imagen de firmware precompilada, versionada y disponible offline.
- La pantalla Firmware es accesible desde el encabezado. Con una placa conectada y un perfil compatible, el control de flasheo está disponible aunque el firmware ya coincida con la versión requerida, para permitir el reflasheo manual. El aviso de actualización se muestra cuando el firmware o el esquema no coinciden con lo requerido y el chip/perfil son válidos; no se muestra por un perfil incompatible o un error de conexión. Flashear requiere confirmación y no forma parte de **Enviar proyecto**.
- La actualización reutiliza el puerto serie ya conectado y autorizado; no vuelve a solicitar selección de dispositivo. La pantalla guía el uso del botón BOOT cuando haga falta, el progreso y la verificación posterior.
- Si la conexión no entra en modo de arranque, la PWA explica cómo mantener BOOT y permite un reintento manual; no reintenta en bucle.
- Al conectar y después de flashear se verifica `storageReady`. Si LittleFS no está disponible, la pantalla Firmware ofrece inicializarlo con advertencia y confirmación; no se formatea cuando ya está montado. El proyecto local permanece disponible para recargar.
- Al terminar se reconecta y verifica firmware y almacenamiento. La PWA no envía ni inicia automáticamente la configuración del proyecto.

### 5.8 Enviar, iniciar y observar

- La PWA valida estructura, pines, duplicados, límites y referencias antes de ofrecer el envío.
- Antes de reemplazar la configuración activa muestra proyecto, placa y estado de compatibilidad; exige confirmación.
- `set_config` persiste `/config.json` atómicamente y deja la ejecución pausada. Responde con `configHash`.
- La PWA consulta `get_config_hash` para mostrar **sincronizada**, **pendiente de envío** o **no verificable**. Una huella no equivale a leer/editar la configuración de la placa.
- La barra de estado del proyecto muestra conexión/sincronización y permite sincronizar cuando hay diferencias y la configuración es válida. Sin conexión, la acción queda deshabilitada y remite al botón global de conexión.
- El control alterna entre **Iniciar** y **Pausar** usando `safeMode` consultado al conectar y tras cada comando. Solo se habilita con conexión compatible, configuración sincronizada y al menos una automatización habilitada.
- Al reiniciar, el firmware reanuda la última configuración válida con automatizaciones habilitadas; la pantalla refleja el estado informado por la placa.
- Si se desconecta el USB durante la ejecución, la placa continúa y la PWA marca que ya no recibe monitoreo.

### 5.9 Estado, información del dispositivo e historial serie

- El encabezado mantiene un indicador sin texto y el botón global Conectar/Desconectar. Dentro de un proyecto, un enlace persistente **Biblioteca** permite volver sin depender del botón Atrás del navegador.
- La pantalla Firmware es accesible desde el encabezado para mantenimiento y recuperación del almacenamiento; no se duplica el botón global de conexión.
- El encabezado muestra un indicador sin texto; su tooltip y nombre accesible describen el estado. Desconectado es gris, conectando azul, compatible conectado verde, e incompatibilidad de firmware/esquema o error de conexión ámbar.
- El botón de conexión alterna entre **Conectar** y **Desconectar**. La información del dispositivo solo se ofrece con el puerto conectado e incluye versiones, almacenamiento, configuración cargada, estado de ejecución, tiempo encendido y configuración leída con `get_config`.
- La configuración se muestra completa, incluidos los valores Wi-Fi. El usuario debe tener la placa bajo su control al consultar y mostrar esos datos.
- El historial está disponible conectado o desconectado durante la sesión actual. Registra líneas serie enviadas/recibidas y progreso textual del flasheo, con fecha/hora y dirección; no registra el payload binario del firmware.
- El historial redacta `device.wifi.password` tanto en pantalla como en la exportación JSON; permite limpiar y exportar y no se conserva al recargar la PWA.

## 6. Modelo de datos y protocolo del MVP

- Una biblioteca local guarda varios proyectos. Cada proyecto contiene metadatos y un `Config`.
- Formulario, Blockly y JSON editan el mismo `Config`, validado con `packages/schema`.
- La configuración enviada al firmware sigue teniendo `schemaVersion: "1.0"`.
- `toggle_led` amplía de forma aditiva las acciones existentes; solo admite un periférico LED con rol actuador.
- El trigger `reading_changed` admite lecturas numéricas y booleanas; los botones producen un evento booleano estable tras el antirrebote.
- `get_config_hash` expone una huella SHA-256 de los bytes compactos persistidos, sin devolver el contenido de `/config.json`.
- `set_config` valida y persiste atómicamente; no inicia por sí solo. `safe_mode` pausa/reanuda.
- Estos cambios aditivos de contrato están implementados y cubiertos por pruebas TypeScript/C++; la prueba de hardware no se ejecutó durante esta implementación.

## 7. Validaciones, errores y estados

| Situación | Comportamiento esperado |
|---|---|
| ESP32 desconectado, conectando o conectado compatible | El indicador del encabezado usa gris, azul o verde respectivamente y explica su estado mediante tooltip. |
| Firmware/schema incompatible o error de conexión | El indicador usa ámbar; ante incompatibilidad se bloquea el envío y se ofrece la pantalla dedicada de actualización. |
| Historial de comunicación con credenciales Wi-Fi | Se redacta `device.wifi.password` en pantalla y exportación; el historial no persiste tras recargar. |
| Proyecto incompleto | Se guarda localmente; se indican pasos pendientes y se bloquean validación/envío. |
| Pin prohibido, ocupado o incompatible | Se marca el componente/pin y se ofrece corregirlo; no se escanea ni fuerza otra opción. |
| Navegador sin Web Serial o permiso denegado | Explicar que para probar el proyecto se requiere Web Serial y una ESP32 compatible. |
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
3. La PWA se puede usar offline después de instalar/cargar sus recursos; conserva la biblioteca local y los recursos de firmware acordados.
4. El tablero permite agregar y mover un botón y un LED, conecta SIG a GPIO26 y GPIO25 por defecto, y permite cambiar conexiones con validación segura y advertencias de pines de arranque.
5. La pantalla Circuito refleja automáticamente el estado reportado del botón y LED cuando la placa está conectada y sincronizada; sin ello no presenta valores en vivo como actuales.
6. La sección de Automatizaciones es opcional. Si se agrega la regla botón presionado → `toggle_led`, el LED inicia apagado y una pulsación estable genera una sola alternancia.
7. La prueba funcional requiere una ESP32 compatible; la PWA no muestra un modo simulador ni una opción de placa virtual. El transporte virtual existe solo en las pruebas automatizadas.
8. El proyecto local es el mismo `Config` que se valida y envía al ESP32, sin crear una variante de simulación.
9. Antes de enviar al hardware, la PWA detecta firmware incompatible, bloquea el envío y permite abrir la pantalla dedicada de actualización.
10. La pantalla dedicada de actualización usa el binario incluido, guía el puerto y BOOT, presenta progreso y verificación; no borra LittleFS sin advertir y confirmar.
11. Tras flashear, la PWA verifica firmware y no envía ni inicia automáticamente la configuración.
12. El envío exige validación y confirmación; guarda la configuración, informa su hash y deja la automatización pausada.
13. El único control Iniciar/Pausar refleja `safeMode` autoritativo y solo se habilita conectado, sincronizado y con una automatización habilitada; la ejecución continúa en la placa al desconectar USB y puede reanudarse tras reiniciar.
14. Un hash coincidente indica configuración sincronizada; ante hash distinto o no verificable, la UI nunca afirma sincronización.
15. La exportación e importación conservan proyectos y borradores; un nombre repetido no reemplaza datos existentes.
16. Un alumno puede completar el flujo sin terminal con una ESP32 compatible, guardar/exportar el proyecto y comprender el estado de sincronización.
17. El detalle del dispositivo lee y muestra la configuración instalada; el historial permite revisar, limpiar y exportar la comunicación de la sesión con contraseñas Wi-Fi redactadas.
18. La guía del proyecto recomienda un próximo paso contextual sin fusionar estados de placa ni bloquear el trabajo offline.
19. La receta botón → LED solo se crea por elección explícita y no elimina el editor avanzado.
20. En móvil, los controles de tamaño del diagrama y el selector de terminal/GPIO mantienen la validación del perfil de placa; GPIO6–11 no se ofrecen.
21. La pantalla docente permite saltar al formulario y desplegar el marco completo y sus fuentes.
22. Cada automatización ofrece formulario, Blockly y JSON; las tres vistas producen una regla validada en el `Config` común.
23. Un borrador JSON inválido permanece al cambiar de pantalla o recargar, pero no cambia la configuración válida ni permite sincronizar hasta corregirlo.
18. El flasheo se ofrece ante firmware/schema incompatible y reutiliza el puerto conectado; la pantalla Firmware también permite recuperar almacenamiento no disponible con confirmación, sin formatear LittleFS montado.

## 9. Decisiones para etapas posteriores

- Migrar gradualmente las vistas existentes de la PWA a componentes React; la integración actual mantiene una capa de compatibilidad mientras se completa ese trabajo.
- Priorizar los demás periféricos del esquema con actividades educativas validadas.
- Decidir si se incorpora lectura completa de `/config.json` desde el dispositivo.
- Definir cuentas/sincronización solo si aparece una necesidad que justifique un backend.
