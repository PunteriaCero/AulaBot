# Herramientas visuales libres para arrastrar componentes y conectarlos a pines de ESP32

Informe investigativo (fecha de consulta: 2026-12-14). Ubicación: `docs/`, donde ya viven los documentos del proyecto (`architecture.md`, `protocol-and-schema.md`, `testing-esp32.md`). No se modificó código.

Leyenda: **[V]** verificado en la fuente citada; **[NV]** no verificado (no se pudo confirmar en fuentes primarias).

## 1. Distinción clave

| Categoría | Qué hace | Ejemplos |
|---|---|---|
| **Editor/simulador de circuitos** | Simula el MCU y/o la electrónica *virtualmente*. El "ESP32" es software. No habla con la placa real. | Wokwi, Tinkercad, CircuitJS, SimulIDE, Velxio |
| **Editor de diagramas/documentación** | Dibuja el cableado (breadboard/esquema/PCB); no conecta con la placa. | Fritzing |
| **Widget de interfaz conectado a hardware** | Componentes visuales (LED, etc.) cuyo estado lo escribe *tu* código a partir de telemetría real. | `@wokwi/elements`, o componentes propios |

Este proyecto (PWA + Web Serial, placa real, componentes que reflejan estado en vivo) necesita la tercera categoría. Para las dos primeras no encontré un camino documentado para leer una placa real por Web Serial.

## 2. Comparación

| Herramienta | Tipo | ESP32 | Licencia (código) | Embebible/automatizable en una PWA propia | Fuente |
|---|---|---|---|---|---|
| **@wokwi/elements** | Widgets Web Components (solo presentación) | N/A (no simula; dibuja partes) [V] | MIT [V] | **Sí**: `npm i @wokwi/elements` o bundle CDN; propiedades como `value`, `brightness`, `color` en LED [V] | [README](https://raw.githubusercontent.com/wokwi/wokwi-elements/master/README.md), [LICENSE](https://raw.githubusercontent.com/wokwi/wokwi-elements/master/LICENSE), [led-element.ts](https://raw.githubusercontent.com/wokwi/wokwi-elements/master/src/led-element.ts), [npm](https://registry.npmjs.org/@wokwi/elements/latest), [catálogo](https://elements.wokwi.com) |
| **Wokwi (simulador web/VS Code/CI)** | Simulador de circuito + firmware | Sí: ESP32, S2, S3, C3, C6, etc. [V] | Servicio con planes: Community €0 (proyectos públicos), Hobby €5.6/mes, Hobby+ €8.1, Pro €20/asiento (facturación anual), licencia Classroom aparte [V]. Licencia del simulador como código fuente: [NV] | Formato documentado `diagram.json` [V]; CLI MIT [V] y escenarios YAML (alpha) para CI con `set-control`, `expect-pin`, `wait-serial` [V]; simulación en la nube para CI [V]. Embeber el simulador en una PWA propia: [NV] (sin doc oficial hallada). Es simulación: no usa la placa real | [Guía ESP32](https://docs.wokwi.com/guides/esp32), [Precios](https://wokwi.com/pricing), [diagram.json](https://docs.wokwi.com/diagram-format), [CI](https://docs.wokwi.com/wokwi-ci/getting-started), [Escenarios](https://docs.wokwi.com/wokwi-ci/automation-scenarios), [wokwi-cli (API GitHub)](https://api.github.com/repos/wokwi/wokwi-cli) |
| **Tinkercad Circuits** | Simulador web (Autodesk) | [NV] | Servicio gratuito; licencia de código: [NV] | API/embed/automatización: [NV] | [Tinkercad](https://www.tinkercad.com/circuits) (SPA sin texto útil) |
| **Fritzing** | Editor breadboard/esquema/PCB (escritorio) | Diagramación, no simulación [NV soporte específico] | App GPL v3; documentación y diseños de partes CC BY-SA 3.0 [V] | App de escritorio; no embebible en PWA [inferido]. Partes reutilizables bajo CC BY-SA (compartir igual) [V] | [README](https://raw.githubusercontent.com/fritzing/fritzing-app/develop/README.md), [repo](https://github.com/fritzing/fritzing-app) |
| **CircuitJS1 (Falstad)** | Simulador analógico/digital en navegador (GWT) | MCU ESP32 no documentado [NV] | GPL-2.0 [V] | Corre en navegador, código abierto [V]; GPL-2.0 es copyleft fuerte. Orientado a circuitos, no a firmware ESP32 [inferido] | [README](https://raw.githubusercontent.com/sharpie7/circuitjs1/master/README.md), [API pfalstad/circuitjs1](https://api.github.com/repos/pfalstad/circuitjs1) |
| **SimulIDE** | Simulador de escritorio | Su sitio dice "PIC, AVR, Arduino y otros MCUs"; ESP32 [NV] | AGPLv3 según su sitio [V]; GitHub lista GPL-3.0 en `SimulIDE/SimulIDE` (discrepancia) | Escritorio, tiene "Serial Port Connection" [V], no embebible en PWA [inferido] | [simulide.com](https://simulide.com/p/), [repo](https://github.com/SimulIDE/SimulIDE) |
| **Velxio** | Emulador web de placas | Sí según su descripción (ESP32, C3…) [auto-declarado] | NOASSERTION en GitHub → [NV] | API/embed no evaluados [NV] | [repo](https://github.com/davidmonterocrespo24/velxio) |
| **Blockly** (complementario) | Editor de bloques | N/A | Apache-2.0 [V] | Embebible; encaja con "bloques → mismo `config.json`" | [API GitHub](https://api.github.com/repos/google/blockly) |
| **React Flow / xyflow** (para tablero propio) | Librería de grafos nodo/arista | N/A | MIT [V] | Embebible; arrastrar nodos y conectar "handles" a pines | [API GitHub](https://api.github.com/repos/xyflow/xyflow) |

Nota: licencias de GitHub consultadas vía API pública (`api.github.com/repos/...`, campo SPDX). Web Serial API requiere contexto seguro (HTTPS) y no es Baseline (disponibilidad limitada) [V]: [MDN](https://developer.mozilla.org/en-US/docs/Web/API/Web_Serial_API).

## 3. Recomendación para este proyecto

1. **No integrar un simulador completo** (Wokwi, Tinkercad, SimulIDE, Velxio). Simulan un ESP32 virtual; el requisito es reflejar la placa **real** vía Web Serial, y `AGENTS.md` fija que toda E/S pasa por `SerialTransport` y que la fuente de verdad es `config.json`/`packages/schema`. Un simulador duplicaría firmware y estado.
2. **Construir un tablero propio** (drag & drop, cables a pines) usando **`@wokwi/elements`** (MIT) como biblioteca visual de partes, con la lógica en código propio: estado vivo desde `SerialTransport` → propiedades de los elementos (`value`, `brightness`…). Sus autores aclaran que solo dan presentación, sin simulación [V]. Opcional: **React Flow** (MIT) o SVG propio para arrastre y cableado.
3. **Validación de pines**: el tablero debe usar `checkPin` (6–11 prohibidos, 34–39 solo entrada) y compilar al **mismo `config.json`** que formulario/bloques.
4. **Wokwi como complemento externo, no dependencia**: `diagram.json` y escenarios CI sirven para probar firmware sin placa (alineado con `docs/testing-esp32.md`) o como formato de importación opcional. Revisar precios/licencia Classroom y términos antes de depender (no pude leer sus términos).
5. **Evitar GPL/AGPL embebido** (CircuitJS GPL-2.0, SimulIDE AGPL/GPL, Fritzing GPL v3) salvo que se acepte copyleft. Fritzing sirve para documentar cableado fuera de la PWA (partes CC BY-SA).

Pendientes: confirmar que `@wokwi/elements` cubre las partes necesarias (catálogo), tamaño del bundle, accesibilidad (táctil/teclado) y soporte Web Serial de los navegadores objetivo (spike).

## 4. Límites de la investigación

- Tinkercad: sin confirmación de ESP32, licencia, API o embed.
- Wokwi: sin doc oficial de embed del simulador, licencia de código del simulador ni términos de uso (URLs probadas dieron 404).
- SimulIDE: soporte ESP32 no verificado; Velxio: licencia no verificada.
- Precios: solo los de la página oficial de Wokwi en la fecha de consulta.