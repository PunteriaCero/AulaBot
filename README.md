# AulaBot

Proyecto de plataforma educativa de robótica con ESP32 para alumnos de 8–14 años. La experiencia objetivo guía el cableado de periféricos, permite probarlos y controlarlos en vivo, y crea automatizaciones (formulario / bloques / código) en un `config.json` interpretado por un firmware único. Busca ser una alternativa de bajo costo a LEGO Education.

- Especificación del MVP: [docs/specs/aulabot-mvp/spec.md](docs/specs/aulabot-mvp/spec.md).
- Arquitectura: [docs/architecture.md](docs/architecture.md).
- Contrato de datos y protocolo: [docs/protocol-and-schema.md](docs/protocol-and-schema.md). Cómo probar: [docs/testing-esp32.md](docs/testing-esp32.md).

## Comportamiento esperado de la web

La PWA está pensada para que un alumno pueda pasar de una idea a un circuito que funciona, sin tener que configurar el ESP32 desde una consola. La interfaz debe explicar qué hacer en cada paso, mostrar el estado de la placa y traducir errores técnicos en instrucciones claras.

> **Estado actual:** el flujo MVP está implementado: biblioteca local con menú por proyecto, circuito visual de botón/LED con estado en vivo, automatizaciones opcionales, sincronización y control por serie, y flasher web empaquetado para uso offline. Las pruebas E2E usan un transporte virtual interno; la operación física y el flasheo deben probarse en una placa compatible. El firmware del MVP soporta un botón, un LED y una regla `toggle_led`; los otros periféricos del esquema quedan para etapas posteriores.

### Recorrido del MVP

1. **Biblioteca local.** Crear, abrir, importar y exportar proyectos; cada tarjeta ofrece renombrar y eliminar con confirmación. Los borradores, incluso incompletos, se guardan automáticamente.
2. **Circuito.** Es la pantalla principal del proyecto. Agregar botón y LED, arrastrarlos por el tablero y conectar su terminal de señal a pines GPIO. La guía usa GPIO26 para el botón y GPIO25 para el LED, permite cambiar conexiones y advierte sobre pines especiales.
3. **Estado y sincronización.** La barra del proyecto muestra el estado de conexión/sincronización. Al estar conectado y sincronizado, el circuito refleja automáticamente el estado reportado para cada componente.
4. **Automatizaciones (opcional).** Crear con formulario la regla “al presionar el botón, alternar el LED”. El MVP admite una regla en la UI; bloques y código son etapas posteriores sobre el mismo `Config`.
5. **Iniciar y observar.** La barra del proyecto permite iniciar o pausar cuando hay una automatización habilitada y la configuración está conectada y sincronizada. La placa ejecuta de forma autónoma aunque se desconecte.
6. **Preparar firmware.** La pantalla Firmware permite actualizar explícitamente, comprobar el almacenamiento e inicializarlo con confirmación si no puede montarse. El flasheo preserva LittleFS cuando está disponible.

```mermaid
flowchart TD
    A["Biblioteca local"] --> B["Abrir o crear proyecto"]
    B --> C["Circuito principal: agregar botón + LED"]
    C --> D{"¿Agregar automatización?"}
    D -- "Opcional" --> E["Crear regla con formulario"]
    D -- "No" --> F["Conectar y comprobar ESP32"]
    E --> F
    F -- "Incompatible" --> G["Firmware: actualizar y verificar"]
    G --> F
    F -- "Compatible" --> H["Comparar configHash"]
    H -- "Pendiente" --> I["Confirmar y sincronizar Config"]
    H -- "Sincronizada" --> J["Ver estado en Circuito"]
    I --> J
    J --> K["Iniciar/Pausar automatizaciones"]
```

### Un solo modelo para los tres editores

El MVP comienza con el formulario; bloques y código se incorporan después. Los tres modos son distintas formas de editar el mismo `Config`. La PWA valida y serializa ese modelo; el ESP32 recibe la configuración completa y la guarda. El modo de autoría se conserva para volver a abrir una regla en el editor correspondiente.

```mermaid
flowchart LR
    F["Editor de formulario"] --> M["Modelo Config compartido"]
    B["Editor de bloques"] --> M
    C["Editor de código"] --> M
    M --> V["Validación de esquema y seguridad"]
    V --> J["Serialización JSON"]
    J --> T["SerialTransport"]
    T --> P["Protocolo línea-JSON"]
    P --> E["Firmware ESP32"]
    E --> L["/config.json en LittleFS"]
```

La PWA conserva los proyectos en el almacenamiento local del navegador y permite importarlos/exportarlos como JSON. Las pruebas de la actividad se realizan con una ESP32; `VirtualSerialTransport` se usa únicamente en las pruebas automatizadas, no como opción de la aplicación. El flasher compila y empaqueta cuatro imágenes ESP32 durante el build; no borra LittleFS, no carga proyectos ni inicia automatizaciones automáticamente. El detalle de responsabilidades, protocolo y sincronización está en [docs/architecture.md](docs/architecture.md) y [docs/protocol-and-schema.md](docs/protocol-and-schema.md). Los requisitos y criterios de aceptación están en [docs/specs/aulabot-mvp/spec.md](docs/specs/aulabot-mvp/spec.md); las tareas acotadas al MVP, en [docs/specs/aulabot-mvp/tasks.md](docs/specs/aulabot-mvp/tasks.md).

## Estructura

```
apps/pwa/               PWA (Vite + TS): biblioteca, flujo guiado, Web Serial y flasher
packages/schema/        Esquema config.json (zod) + reglas de pines, compartido
firmware/esp32-base/    Firmware PlatformIO (lib/core = lógica pura testeable en PC)
scripts/                Runner de hardware por serie (hw-serial-test.mjs)
scenarios/              Escenarios Wokwi (simulación)
docs/                   Contrato, arquitectura y especificaciones SDD
```

## Requisitos (Windows)

Node ≥ 20, pnpm, Python 3.12 (`pip install platformio esptool`), MinGW-w64 g++ (`winget install BrechtSanders.WinLibs.POSIX.UCRT`), `wokwi-cli` (opcional). Luego:

```
pnpm install
pnpm --filter @aulabot/pwa exec playwright install chromium
```

## Comandos

| Comando | Qué hace |
|---|---|
| `pnpm dev` | PWA en modo desarrollo |
| `pnpm typecheck` | TypeScript en todos los paquetes |
| `pnpm test:unit` | Vitest (schema + PWA) |
| `pnpm test:e2e` | Playwright (build + preview + Chromium) |
| `pnpm test:fw:native` | Tests C++ de la lógica del firmware en el PC |
| `pnpm fw:build` / `pnpm fw:upload` | Compilar / flashear ESP32 |
| `pnpm fw:bundle` | Compilar y empaquetar el firmware offline para la PWA |
| `pnpm hw:ports` | Listar puertos serie |
| `pnpm hw:test -- --port COM5` | Pruebas contra un ESP32 real (reporte JSON) |
| `pnpm hw:test:mock` | Mismo runner contra un transporte mock (solo tests) |
| `pnpm sim:test` | Simulación de firmware con Wokwi (prueba de desarrollo; requiere `WOKWI_CLI_TOKEN`) |

> Si PowerShell no encuentra `pio`/`python` tras instalarlos, reabrir la terminal.
