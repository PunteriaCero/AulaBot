# AulaBot

Proyecto de plataforma educativa de robótica con ESP32 para alumnos de 8–14 años. La experiencia objetivo guía el cableado de periféricos, permite probarlos y controlarlos en vivo, y crea automatizaciones (formulario / bloques / código) en un `config.json` interpretado por un firmware único. Busca ser una alternativa de bajo costo a LEGO Education.

- Especificación del MVP: [docs/specs/aulabot-mvp/spec.md](docs/specs/aulabot-mvp/spec.md).
- Arquitectura: [docs/architecture.md](docs/architecture.md).
- Contrato de datos y protocolo: [docs/protocol-and-schema.md](docs/protocol-and-schema.md). Cómo probar: [docs/testing-esp32.md](docs/testing-esp32.md).

## Comportamiento esperado de la web

La PWA está pensada para que un alumno pueda pasar de una idea a un circuito que funciona, sin tener que configurar el ESP32 desde una consola. La interfaz debe explicar qué hacer en cada paso, mostrar el estado de la placa y traducir errores técnicos en instrucciones claras.

> **Estado actual:** la PWA y el firmware admiten múltiples botones, LED, zumbadores pasivos, servos SG90, HC-SR04, potenciómetros, fotoresistencias y DHT11. El diagrama guía el cableado, asocia los accesorios pasivos al componente y muestra lecturas periódicas y pruebas breves por USB o Wi-Fi local. Automatizaciones ofrece una receta opcional botón → alternar LED y un editor para configurar varias reglas, condiciones y acciones. Las pruebas E2E usan un transporte virtual; la operación física y el flasheo deben probarse en hardware.

### Recorrido del MVP

1. **Biblioteca local por perfil.** AulaBot inicia con un perfil anónimo; se pueden crear otros escribiendo solo un nombre, cambiar entre perfiles en este navegador y editar nombre e imagen. Cada perfil organiza su propia biblioteca de proyectos; no hay inicio de sesión ni privacidad protegida entre personas que usan el mismo navegador. Crear, abrir, importar y exportar proyectos; cada tarjeta ofrece renombrar y eliminar con confirmación. Los proyectos conectados adoptan el perfil de placa reportado por el ESP32; sin conexión usan el último perfil elegido localmente.
2. **Circuito.** Elegir el modelo de placa para cada proyecto, ver su pinout, agregar una o varias instancias de los componentes compatibles, moverlas y conectar cada terminal a GPIO. La validación aplica las restricciones del perfil de placa y reserva ADC1 para sensores analógicos.
3. **Estado y sincronización.** La barra del proyecto muestra conexión/sincronización. Al iniciar, las lecturas periódicas muestran distancia, temperatura/humedad y valores ADC crudos.
4. **Automatización (opcional).** El alumno puede elegir la receta “al presionar el botón, alternar el LED” o configurar reglas con condiciones y acciones ordenadas. La receta no se agrega automáticamente.
5. **Probar actuadores.** Con proyecto sincronizado y pausado se puede enviar un tono breve al zumbador o mover brevemente el servo; pausar detiene el streaming y reinicia salidas.
6. **Preparar firmware.** La conexión Wi-Fi se configura primero por USB desde la pantalla Wi-Fi; desde entonces se puede controlar la placa por Wi-Fi local usando su IP y código de emparejamiento. La PWA no escanea la red y el código se guarda en el perfil del navegador. La pantalla Firmware permite elegir el modelo exacto y revisar su pinout, guardar el perfil en el ESP32, actualizar explícitamente por USB y comprobar o inicializar el almacenamiento con confirmación. La pantalla Circuito también permite elegir el perfil de cada proyecto; sin conexión, esa selección queda como predeterminada para nuevos proyectos. Al sincronizar, el perfil del proyecto debe coincidir con el guardado en la placa y sus pines deben ser válidos. El flasheo preserva LittleFS cuando está disponible.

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
    J --> T["DeviceTransport"]
    T --> P["JSON por USB serie o HTTP local"]
    P --> E["Firmware ESP32"]
    E --> L["/config.json en LittleFS"]
```

La PWA conserva perfiles, imágenes de perfil y proyectos en el almacenamiento local del navegador; no hay sincronización entre dispositivos. Los archivos JSON transfieren proyectos, no perfiles ni imágenes, y al importarlos se asignan al perfil activo. Borrar los datos del navegador puede perderlos. Las pruebas de hardware deben realizarse con una placa ESP32 compatible. `VirtualSerialTransport` se usa solo en pruebas automatizadas. El flasher empaqueta firmware para ESP32, S2, S3, C3 y C6 sin borrar LittleFS, cargar proyectos ni iniciar automatizaciones automáticamente. Wi-Fi local usa HTTP sin cifrado: el código de emparejamiento no se transmite, pero comandos y respuestas sí son visibles en la red local. Consultá el [contrato de conexión y protocolo](docs/protocol-and-schema.md) y las notas de alimentación y adaptación de señal antes de conectar módulos.

## Estructura

```
apps/pwa/               PWA (Vite + TS): biblioteca, flujo guiado, USB/Web Serial, Wi-Fi local y flasher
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
| `pnpm lint` | ESLint: toda promesa debe esperarse o marcarse explícitamente |
| `pnpm test:unit` | Vitest (schema + PWA), incluye contrato y pruebas con fallos aleatorios |
| `pnpm test:coverage` | Vitest con umbral de cobertura para la capa de comunicación con la placa |
| `pnpm test:e2e` | Playwright (build + preview + Chromium) |
| `pnpm test:fw:native` | Tests C++ de la lógica del firmware y del contrato compartido en el PC |
| `pnpm fw:build` / `pnpm fw:upload` | Compilar / flashear ESP32 |
| `pnpm fw:bundle` | Compilar y empaquetar el firmware offline para la PWA |
| `pnpm hw:ports` | Listar puertos serie |
| `pnpm hw:test -- --port COM5` | Pruebas contra un ESP32 real (reporte JSON) |
| `pnpm hw:test:mock` | Mismo runner contra un transporte mock (solo tests) |
| `pnpm sim:test` | Simulación de firmware con Wokwi (prueba de desarrollo; requiere `WOKWI_CLI_TOKEN`) |

## Monitoreo de la PWA

La PWA puede enviar visitas, rendimiento de carga y errores técnicos a un recurso existente de Azure Application Insights. Para habilitarlo en GitHub Pages, crea una variable de repositorio en **Settings → Secrets and variables → Actions → Variables**:

- Nombre: `VITE_APPLICATIONINSIGHTS_CONNECTION_STRING`
- Valor: connection string del recurso de Application Insights

La connection string se incluye en el JavaScript público del navegador; no es un secreto y no debe contener credenciales. El SDK no captura solicitudes de red ni usa cookies, y los errores se envían sin mensajes ni datos del proyecto. Si la variable no está definida, el sitio se publica con la telemetría desactivada. El recurso de Azure debe crearse por separado; el workflow solo construye y publica en GitHub Pages.

Microsoft Clarity es una analítica opcional y separada de Application Insights. Para habilitarla, crea otra variable de repositorio en GitHub Actions:

- Nombre: `VITE_CLARITY_PROJECT_ID`
- Valor: ID del proyecto de Clarity

El ID se incluye en el JavaScript público y no es un secreto. Sin esta variable, Clarity no se carga. La PWA se dirige a alumnos de 8–14 años y la [guía de Microsoft](https://learn.microsoft.com/clarity/setup-and-installation/clarity-api) desaconseja usar Clarity en aplicaciones dirigidas a menores de 18; por decisión del proyecto, la integración solo se habilita tras una confirmación explícita de una persona adulta responsable. La app no verifica su edad ni identidad.

## Autofix de issues

El workflow [`autofix-issue.yml`](.github/workflows/autofix-issue.yml) intenta corregir automáticamente cada issue abierto con el botón «Reportar error» de la PWA (título `Error en AulaBot…`) y publica la corrección directamente en `main`:

1. **prepare**: verifica el título, agrega la etiqueta `bug` y aplica un límite de 5 ejecuciones cada 24 h.
2. **fix**: ejecuta Copilot CLI con el modelo `gpt-6-luna` y las reglas de [`.github/autofix/prompt.md`](.github/autofix/prompt.md), con permisos de solo lectura y sin credenciales de git. Exige un test que reproduzca el error y luego corre `typecheck`, `lint`, `test:unit` y `test:fw:native`.
3. **publish**: en un runner limpio aplica el parche, rechaza cambios fuera de `apps/pwa/{src,e2e}`, `packages/*/{src,contract}`, `firmware/esp32-base/{src,lib,test}` y `docs/`, hace commit y push a `main`, lanza `deploy-pages.yml`, comenta y cierra el issue con `autofix-done`. Si algo falla, comenta el motivo y deja el issue abierto con `autofix-failed`.

Se procesa un issue a la vez; al terminar, el workflow lanza el siguiente pendiente. Para reintentar un issue, quita su etiqueta `autofix-failed` y ejecuta el workflow a mano (**Actions → Autofix… → Run workflow**) con su número.

Requiere el secret de repositorio `COPILOT_GITHUB_TOKEN`: un PAT *fine-grained* con el permiso **Copilot Requests** de una cuenta con Copilot. Se configura con `gh secret set COPILOT_GITHUB_TOKEN -R PunteriaCero/AulaBot`.

> ⚠️ El repositorio es público: cualquiera puede abrir un issue con ese título y el agente lee su contenido. Las defensas (permisos separados por job, rutas permitidas, tests obligatorios y límite diario) reducen el riesgo, pero los cambios llegan a producción sin revisión humana.

> Si PowerShell no encuentra `pio`/`python` tras instalarlos, reabrir la terminal.
