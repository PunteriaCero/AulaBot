# AulaBot

Proyecto de plataforma educativa de robótica con ESP32 para alumnos de 8–14 años. La experiencia objetivo guía el cableado de periféricos, permite probarlos y controlarlos en vivo, y crea automatizaciones (formulario / bloques / código) en un `config.json` interpretado por un firmware único. Busca ser una alternativa de bajo costo a LEGO Education.

- Especificación del MVP: [docs/specs/aulabot-mvp/spec.md](docs/specs/aulabot-mvp/spec.md).
- Arquitectura: [docs/architecture.md](docs/architecture.md).
- Contrato de datos y protocolo: [docs/protocol-and-schema.md](docs/protocol-and-schema.md). Cómo probar: [docs/testing-esp32.md](docs/testing-esp32.md).

## Comportamiento esperado de la web

La PWA está pensada para que un alumno pueda pasar de una idea a un circuito que funciona, sin tener que configurar el ESP32 desde una consola. La interfaz debe explicar qué hacer en cada paso, mostrar el estado de la placa y traducir errores técnicos en instrucciones claras.

> **Estado actual:** la web es todavía un scaffold técnico. Permite abrir una conexión USB o simulada y enviar `ping`; aún no implementa el flujo educativo descripto abajo. El firmware responde actualmente a `ping` y `get_status`; los comandos de configuración y periféricos están definidos en el contrato, pero aún no implementados.

### Recorrido del MVP

1. **Biblioteca local.** Crear, continuar, renombrar, eliminar, importar y exportar proyectos; los borradores, incluso incompletos, se guardan automáticamente.
2. **Asistente de circuito.** Empezar con un proyecto vacío y agregar botón y LED. La guía recomienda GPIO26 y GPIO25, permite cambiarlos con validación y explica el cableado.
3. **Prueba individual.** Ver el botón presionado y controlar el LED por separado, en el simulador o con hardware real.
4. **Automatización.** Crear con formulario la regla “al presionar el botón, alternar el LED”. El MVP admite una regla en la UI; bloques y código son etapas posteriores sobre el mismo `Config`.
5. **Probar y transferir.** Cambiar entre simulador funcional y ESP32 sin alterar el proyecto. La PWA valida firmware y configuración, compara `configHash`, muestra un resumen y pide confirmación antes de reemplazar la configuración de la placa.
6. **Iniciar y observar.** Enviar e iniciar son acciones separadas. La placa ejecuta de forma autónoma aunque se desconecte USB.
7. **Preparar firmware.** Ante firmware incompatible, el MVP ofrece un paso explícito de flasheo con imagen incluida para uso offline, guía BOOT y protección de LittleFS.

```mermaid
flowchart TD
    A["Biblioteca local"] --> B["Crear proyecto vacío y agregar botón + LED"]
    B --> C["Elegir pines y seguir la guía de cableado"]
    C --> D["Probar botón y LED por separado"]
    D --> E["Crear regla con formulario"]
    E --> F["Validar Config"]
    F --> G{"¿Válido?"}
    G -- "No" --> E
    G -- "Sí" --> H{"Simulador o ESP32"}
    H -- "Simulador" --> I["Probar comportamiento funcional"]
    H -- "ESP32" --> J["Conectar y comprobar firmware"]
    J -- "Incompatible" --> K["Flasheo explícito desde PWA"]
    K --> J
    J -- "Compatible" --> L["Comparar configHash"]
    L --> M["Confirmar y enviar Config"]
    M --> N["Iniciar explícitamente"]
    I --> O["Observar y pausar"]
    N --> O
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

La demo simulada actual solo responde a comandos básicos de conexión; la simulación funcional botón/LED descrita aquí es parte del MVP pendiente. El detalle de responsabilidades, protocolo y sincronización está en [docs/architecture.md](docs/architecture.md) y [docs/protocol-and-schema.md](docs/protocol-and-schema.md). Los requisitos y criterios de aceptación están en [docs/specs/aulabot-mvp/spec.md](docs/specs/aulabot-mvp/spec.md); las tareas acotadas al MVP, en [docs/specs/aulabot-mvp/tasks.md](docs/specs/aulabot-mvp/tasks.md).

## Estructura

```
apps/pwa/               PWA (Vite + TS): UI y transportes mínimos; flujo educativo y flasher pendientes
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
| `pnpm hw:ports` | Listar puertos serie |
| `pnpm hw:test -- --port COM5` | Pruebas contra un ESP32 real (reporte JSON) |
| `pnpm hw:test:mock` | Mismo runner contra un dispositivo simulado |
| `pnpm sim:test` | Simulación Wokwi (requiere `WOKWI_CLI_TOKEN`) |

> Si PowerShell no encuentra `pio`/`python` tras instalarlos, reabrir la terminal.
